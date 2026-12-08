import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.ts';
import { authorize, requireAuth } from '../auth/guard.ts';
import { decryptField } from '../crypto.ts';
import type { Deps } from '../deps.ts';
import { withActor } from '../db.ts';
import { AppError, businessRule, forbidden, notFound } from '../errors.ts';
import { ulid } from '../ids.ts';
import { can } from '../policies.ts';
import { TICKET_STATUSES } from '../transitions.ts';

const PID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const pidParam = (v: string) => (PID.test(v) ? v : (() => { throw notFound(); })());

const Category = z.string().regex(/^[a-z][a-z_]{1,39}$/); // gültige Schlüssel stehen in ticket_categories (Admin-Bereich); die Datenbank prüft per Fremdschlüssel
const Priority = z.enum(['niedrig', 'normal', 'hoch', 'dringend']);

const ListQuery = z
  .object({
    property: z.string().regex(PID).optional(),
    status: z.enum(TICKET_STATUSES).optional(),
    category: Category.optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    q: z.string().trim().max(100).optional(),
    cursor: z.string().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(25),
  })
  .strict();

const CreateBody = z
  .object({
    propertyId: z.string().regex(PID),
    category: Category,
    priority: Priority.default('normal'),
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().min(5).max(4000),
    areaLabel: z.string().trim().max(80).optional(),
  })
  .strict();

const PatchBody = z
  .object({
    priority: Priority.optional(),
    publicSummary: z.string().trim().max(500).nullable().optional(),
    externalVisible: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Mindestens ein Feld');

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

function encodeCursor(createdAt: Date, id: number): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`).toString('base64url');
}
function decodeCursor(c: string): { at: string; id: number } {
  try {
    const [at, id] = Buffer.from(c, 'base64url').toString().split('|');
    const n = Number(id);
    if (!at || Number.isNaN(Date.parse(at)) || !Number.isInteger(n)) throw new Error();
    return { at, id: n };
  } catch {
    throw new AppError(400, 'validation_failed', 'Ungültiger Cursor');
  }
}

/** pg meldet verletzte CHECK-Regeln mit 23514, z. B. Freigabe ohne öffentliche Zusammenfassung. */
function mapDbError(e: unknown): never {
  if ((e as { code?: string }).code === '23514') {
    throw businessRule('Für die externe Freigabe ist eine öffentliche Zusammenfassung erforderlich.');
  }
  throw e;
}

export async function ticketRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool } = deps;
  app.addHook('preHandler', requireAuth);

  // ---------------------------------------------------------------- Liste
  app.get('/tickets', async (req, reply) => {
    const auth = req.auth!;
    const q = ListQuery.parse(req.query);
    const internal = auth.actor.role !== 'external';

    const rows = await withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const where: string[] = ['t.property_id IN (SELECT app_accessible_properties())'];
      const args: unknown[] = [];
      const add = (sql: string, v: unknown) => (args.push(v), where.push(sql.replace('?', `$${args.length}`)));

      if (q.property) add('p.public_id = ?', q.property);
      if (q.status) add('t.status = ?', q.status);
      if (q.category) add('t.category = ?', q.category);
      if (q.from) add('t.created_at >= ?::date', q.from);
      if (q.to) add("t.created_at < (?::date + 1)", q.to);
      // Volltextsuche nur intern: externe Rollen dürfen den Rohtext nicht einmal indirekt durchsuchen
      if (q.q && internal) {
        args.push(`%${likeEscape(q.q)}%`);
        where.push(`(t.title ILIKE $${args.length} ESCAPE '\\' OR t.description ILIKE $${args.length} ESCAPE '\\')`);
      }
      if (q.cursor) {
        const cur = decodeCursor(q.cursor);
        args.push(cur.at, cur.id);
        where.push(`(t.created_at, t.id) < ($${args.length - 1}::timestamptz, $${args.length}::bigint)`);
      }
      args.push(q.limit + 1);

      // Externe Spalten: nur freigegebene Zusammenfassung. Rohtext und Titel werden gar nicht erst gelesen.
      const cols = internal
        ? 't.title, t.description, t.external_visible, t.priority'
        : 't.status'; // extern: keine zusätzlichen Spalten (Rohtext und Titel werden nie gelesen)
      const res = await c.query(
        `SELECT t.id, t.public_id, p.public_id AS property_id, p.name AS property_name,
                t.category, t.status, t.public_summary, t.row_version, t.created_at, t.updated_at, ${cols}
           FROM tickets t JOIN properties p ON p.id = t.property_id
          WHERE ${where.join(' AND ')}
          ORDER BY t.created_at DESC, t.id DESC
          LIMIT $${args.length}`,
        args,
      );
      return res.rows;
    });

    const hasMore = rows.length > q.limit;
    const page = rows.slice(0, q.limit);
    reply.header('Cache-Control', 'private, no-store');
    return {
      items: page.map((r) => shape(r, internal)),
      nextCursor: hasMore ? encodeCursor(page[page.length - 1].created_at, page[page.length - 1].id) : null,
    };
  });

  // ---------------------------------------------------------------- Detail
  app.get<{ Params: { id: string } }>('/tickets/:id', async (req, reply) => {
    const auth = req.auth!;
    const pid = pidParam(req.params.id);
    const row = await loadTicket(deps, auth, pid);
    // Die RLS hat nur Sichtbares geliefert. Die Policy prüft zusätzlich Objekt und Freigabe.
    authorize(auth, 'ticket:read', { propertyId: row.property_db_id, externalVisible: row.external_visible });
    const internal = can(auth.actor, 'ticket:read-raw', { propertyId: row.property_db_id });
    reply.header('ETag', `"${row.row_version}"`).header('Cache-Control', 'private, no-store');
    return shape(row, internal);
  });

  // ---------------------------------------------------------------- Anlegen (Anruf, Begehung)
  app.post('/tickets', async (req, reply) => {
    const auth = req.auth!;
    const b = CreateBody.parse(req.body);
    const key = req.headers['idempotency-key'];
    const clientRequestId = typeof key === 'string' && z.string().uuid().safeParse(key).success ? key : null;
    if (!clientRequestId) throw new AppError(400, 'validation_failed', 'Header Idempotency-Key (UUID) fehlt');

    const result = await withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const p = await c.query(
        `SELECT id, organization_id FROM properties WHERE public_id = $1 AND is_active AND id IN (SELECT app_accessible_properties())`,
        [b.propertyId],
      );
      if (p.rowCount === 0) throw notFound();
      const prop = p.rows[0] as { id: number; organization_id: number };
      authorize(auth, 'ticket:create', { propertyId: prop.id });

      const dup = await c.query('SELECT public_id FROM tickets WHERE property_id = $1 AND client_request_id = $2', [prop.id, clientRequestId]);
      if (dup.rowCount) return { publicId: (dup.rows[0].public_id as string).trim(), duplicate: true };

      let area: number | null = null;
      if (b.areaLabel) {
        const a = await c.query('SELECT id FROM property_areas WHERE property_id = $1 AND label = $2', [prop.id, b.areaLabel]);
        area = a.rows[0]?.id ?? null;
      }
      const publicId = ulid();
      const ins = await c.query(
        `INSERT INTO tickets (public_id, organization_id, property_id, area_id, source, category, priority, title, description, client_request_id)
         VALUES ($1,$2,$3,$4,'staff',$5,$6,$7,$8,$9)
         ON CONFLICT (property_id, client_request_id) DO NOTHING RETURNING id`,
        [publicId, prop.organization_id, prop.id, area, b.category, b.priority, b.title, b.description, clientRequestId],
      );
      if (ins.rowCount === 0) {
        const again = await c.query('SELECT public_id FROM tickets WHERE property_id = $1 AND client_request_id = $2', [prop.id, clientRequestId]);
        return { publicId: (again.rows[0].public_id as string).trim(), duplicate: true };
      }
      await c.query(
        `INSERT INTO ticket_status_history (ticket_id, property_id, from_status, to_status, changed_by) VALUES ($1,$2,NULL,'offen',$3)`,
        [ins.rows[0].id, prop.id, auth.actor.userId],
      );
      // V3: Jede Meldung ist sofort eine Aufgabe (es gibt keine eigene Meldungsansicht mehr)
      await c.query(
        `INSERT INTO tasks (public_id, property_id, ticket_id, title, description, created_by, created_via)
         VALUES ($1,$2,$3,left($4,160),$5,$6,'staff')`,
        [ulid(), prop.id, ins.rows[0].id, b.title, b.description, auth.actor.userId],
      );
      await audit(c, { actorUserId: auth.actor.userId, action: 'ticket.create', entityType: 'ticket', entityId: ins.rows[0].id, propertyId: prop.id, ip: req.ip });
      return { publicId, duplicate: false };
    });

    reply.code(result.duplicate ? 200 : 201);
    return { id: result.publicId };
  });

  // ---------------------------------------------------------------- Ändern (If-Match)
  app.patch<{ Params: { id: string } }>('/tickets/:id', async (req, reply) => {
    const auth = req.auth!;
    const pid = pidParam(req.params.id);
    const b = PatchBody.parse(req.body);
    const ifMatch = String(req.headers['if-match'] ?? '').replace(/"/g, '');
    if (!/^\d+$/.test(ifMatch)) throw new AppError(428, 'precondition_required', 'Header If-Match fehlt');

    const out = await withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const cur = await loadTicketIn(c, pid);
      authorize(auth, 'ticket:update', { propertyId: cur.property_db_id });

      const sets: string[] = [];
      const args: unknown[] = [];
      const set = (col: string, v: unknown) => (args.push(v), sets.push(`${col} = $${args.length}`));
      if (b.priority !== undefined) set('priority', b.priority);
      if (b.publicSummary !== undefined) set('public_summary', b.publicSummary === '' ? null : b.publicSummary);
      if (b.externalVisible !== undefined) set('external_visible', b.externalVisible);

      args.push(cur.id, Number(ifMatch));
      let upd;
      try {
        upd = await c.query(
          `UPDATE tickets SET ${sets.join(', ')}, row_version = row_version + 1, updated_at = now()
            WHERE id = $${args.length - 1} AND row_version = $${args.length} RETURNING row_version`,
          args,
        );
      } catch (e) {
        mapDbError(e);
      }
      if (upd.rowCount === 0) throw new AppError(409, 'version_conflict', 'Das Ticket wurde zwischenzeitlich geändert. Bitte neu laden.');

      if (b.externalVisible !== undefined && b.externalVisible !== cur.external_visible) {
        await audit(c, {
          actorUserId: auth.actor.userId,
          action: b.externalVisible ? 'ticket.release' : 'ticket.unrelease',
          entityType: 'ticket',
          entityId: cur.id,
          propertyId: cur.property_db_id,
          ip: req.ip,
        });
      }
      return upd.rows[0].row_version as number;
    });
    reply.header('ETag', `"${out}"`);
    return { ok: true, rowVersion: out };
  });

  // V3: Statuswechsel laufen ausschließlich über die Aufgabe (POST /tasks/:id/complete | not-possible | reopen). Das Ticket folgt per Datenbank-Trigger.

  app.get<{ Params: { id: string } }>('/tickets/:id/history', async (req) => {
    const auth = req.auth!;
    const pid = pidParam(req.params.id);
    const internal = auth.actor.role !== 'external';
    return withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const cur = await loadTicketIn(c, pid);
      authorize(auth, 'ticket:read', { propertyId: cur.property_db_id, externalVisible: cur.external_visible });
      // Extern nur Statusverlauf, ohne Begründungen und ohne Bearbeiternamen
      const h = await c.query(
        `SELECT from_status, to_status, changed_at${internal ? ', reason' : ''} FROM ticket_status_history WHERE ticket_id = $1 ORDER BY changed_at, id`,
        [cur.id],
      );
      return { items: h.rows.map((r) => ({ from: r.from_status, to: r.to_status, at: r.changed_at, ...(internal ? { reason: r.reason } : {}) })) };
    });
  });

  // ---------------------------------------------------------------- Bewohnerkontakt (protokolliert)
  app.get<{ Params: { id: string } }>('/tickets/:id/contact', async (req, reply) => {
    const auth = req.auth!;
    const pid = pidParam(req.params.id);
    const out = await withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const cur = await loadTicketIn(c, pid);
      authorize(auth, 'ticket:read-contact', { propertyId: cur.property_db_id });
      const r = await c.query(
        `SELECT rc.name_enc, rc.email_enc, rc.phone_enc, rc.unit_hint_enc
           FROM tickets t JOIN reporter_contacts rc ON rc.id = t.reporter_contact_id WHERE t.id = $1`,
        [cur.id],
      );
      // Jeder Abruf wird protokolliert, auch wenn kein Kontakt hinterlegt ist
      await audit(c, { actorUserId: auth.actor.userId, action: 'ticket.contact.read', entityType: 'ticket', entityId: cur.id, propertyId: cur.property_db_id, ip: req.ip });
      if (r.rowCount === 0) return null;
      const dec = (b: Buffer | null) => (b ? decryptField(deps.fieldKeys, b) : null);
      const x = r.rows[0];
      return { name: dec(x.name_enc), email: dec(x.email_enc), phone: dec(x.phone_enc), unit: dec(x.unit_hint_enc) };
    });
    reply.header('Cache-Control', 'no-store');
    if (!out) throw new AppError(404, 'not_found', 'Kein Kontakt hinterlegt');
    return out;
  });
}

// ------------------------------------------------------------------ Hilfen
interface TicketRow {
  id: number;
  public_id: string;
  property_db_id: number;
  property_id: string;
  property_name: string;
  category: string;
  priority: string;
  status: string;
  title?: string;
  description?: string;
  public_summary: string | null;
  external_visible: boolean;
  row_version: number;
  created_at: Date;
  updated_at: Date;
}

async function loadTicketIn(c: { query: (sql: string, args?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> }, pid: string, forUpdate = false): Promise<TicketRow> {
  const r = await c.query(
    `SELECT t.id, t.public_id, t.property_id AS property_db_id, p.public_id AS property_id, p.name AS property_name,
            t.category, t.priority, t.status, t.title, t.description, t.public_summary,
            t.external_visible, t.row_version, t.created_at, t.updated_at
       FROM tickets t JOIN properties p ON p.id = t.property_id
      WHERE t.public_id = $1 ${forUpdate ? 'FOR UPDATE OF t' : ''}`,
    [pid],
  );
  if (r.rowCount === 0) throw notFound(); // nicht vorhanden oder durch RLS verborgen: gleiche Antwort
  return r.rows[0] as TicketRow;
}

async function loadTicket(deps: Deps, auth: NonNullable<import('fastify').FastifyRequest['auth']>, pid: string): Promise<TicketRow> {
  return withActor(deps.pool, { userId: auth.actor.userId, role: auth.actor.role }, (c) => loadTicketIn(c, pid));
}

/** Ausgabeform. Extern: nur Zusammenfassung, nie Titel, Rohtext, Priorität oder interne Flags. */
function shape(r: Record<string, any>, internal: boolean) {
  const base = {
    id: String(r.public_id).trim(),
    propertyId: String(r.property_id).trim(),
    propertyName: r.property_name as string,
    category: r.category as string,
    status: r.status as string,
    summary: (r.public_summary ?? null) as string | null,
    rowVersion: r.row_version as number,
    createdAt: r.created_at as Date,
    updatedAt: r.updated_at as Date,
  };
  if (!internal) return base;
  return { ...base, title: r.title as string, description: r.description as string, priority: r.priority as string, externalVisible: r.external_visible as boolean };
}
