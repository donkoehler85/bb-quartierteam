import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.ts';
import { authorize, requireAuth } from '../auth/guard.ts';
import type { Deps } from '../deps.ts';
import { withActor } from '../db.ts';
import { AppError, businessRule, notFound } from '../errors.ts';
import { ulid } from '../ids.ts';
import { STATUSES, checkTransition } from '../transitions.ts';
import type { Status } from '../transitions.ts';

const PID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const ListQuery = z
  .object({
    property: z.string().regex(PID).optional(),
    status: z.enum(STATUSES).optional(),
    mine: z.enum(['true', 'false']).optional(), // nur meine Aufgaben
    assignee: z.string().regex(PID).optional(),
    dueBefore: DATE.optional(),
    cursor: z.string().max(60).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(25),
  })
  .strict();

const Create = z
  .object({
    propertyId: z.string().regex(PID),
    ticketId: z.string().regex(PID).optional(),
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().max(4000).optional(),
    taskType: z.enum(['einmalig', 'routine']).default('einmalig'),
    assigneeId: z.string().regex(PID).optional(),
    dueDate: DATE.optional(),
  })
  .strict();

const Patch = z
  .object({
    title: z.string().trim().min(3).max(160).optional(),
    description: z.string().trim().max(4000).nullable().optional(),
    assigneeId: z.string().regex(PID).nullable().optional(),
    dueDate: DATE.nullable().optional(),
    externalVisible: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Mindestens ein Feld');

const Complete = z.object({ serviceLogId: z.string().regex(PID), comment: z.string().trim().max(500).optional() }).strict();
const NotPossible = z.object({ comment: z.string().trim().min(3).max(500) }).strict(); // Pflichtkommentar
const Reopen = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

export async function taskRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool } = deps;
  app.addHook('preHandler', requireAuth);

  const shape = (r: Record<string, any>, internal: boolean) => ({
    id: String(r.public_id).trim(),
    propertyId: String(r.property_pid).trim(),
    propertyName: r.property_name as string,
    title: r.title as string,
    status: r.status as string,
    dueDate: (r.due_date ?? null) as string | null,
    taskType: r.task_type as string,
    rowVersion: r.row_version as number,
    ...(internal
      ? { category: (r.category_label ?? null) as string | null, area: (r.area_label ?? null) as string | null, catalogItemKey: (r.catalog_key ?? null) as string | null, outcomeComment: (r.outcome_comment ?? null) as string | null, completedAt: (r.completed_at ?? null) as string | null, description: r.description as string | null, ticketId: r.ticket_pid ? String(r.ticket_pid).trim() : null, assignee: (r.assignee_name ?? null) as string | null, assigneeId: r.assignee_pid ? String(r.assignee_pid).trim() : null, externalVisible: r.external_visible as boolean }
      : {}),
  });

  const SELECT = `
    SELECT k.id, k.public_id, p.public_id AS property_pid, p.name AS property_name, k.title, k.description, k.status, k.due_date::text AS due_date,
           k.task_type, k.row_version, k.external_visible, k.property_id, t.public_id AS ticket_pid, u.display_name AS assignee_name,
           u.public_id AS assignee_pid, k.outcome_comment, k.completed_at, tc.label AS category_label, pa.label AS area_label, ci.key AS catalog_key
      FROM tasks k JOIN properties p ON p.id = k.property_id
      LEFT JOIN tickets t ON t.property_id = k.property_id AND t.id = k.ticket_id
      LEFT JOIN ticket_categories tc ON tc.key = t.category
      LEFT JOIN property_areas pa ON pa.id = t.area_id
      LEFT JOIN service_catalog_items ci ON ci.id = k.catalog_item_id
      LEFT JOIN users u ON u.id = k.assigned_to`;

  // ---------------------------------------------------------------- Liste
  app.get('/tasks', async (req, reply) => {
    const a = req.auth!;
    const q = ListQuery.parse(req.query);
    const internal = a.actor.role !== 'external';
    const rows = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const w = ['k.property_id IN (SELECT app_accessible_properties())'];
      const args: unknown[] = [];
      const add = (sql: string, v: unknown) => (args.push(v), w.push(sql.replace('?', `$${args.length}`)));
      if (q.property) add('p.public_id = ?', q.property);
      if (q.status) add('k.status = ?', q.status);
      if (q.assignee && internal) add('u.public_id = ?', q.assignee);
      if (q.mine === 'true' && internal) add('k.assigned_to = ?', a.actor.userId);
      if (q.dueBefore) add('k.due_date <= ?::date', q.dueBefore);
      if (q.cursor) {
        const [d, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
        if (!/^\d+$/.test(id ?? '')) throw new AppError(400, 'validation_failed', 'Ungültiger Cursor');
        args.push(d || '9999-12-31', Number(id));
        w.push(`(COALESCE(k.due_date, '9999-12-31'::date), k.id) > ($${args.length - 1}::date, $${args.length}::bigint)`);
      }
      args.push(q.limit + 1);
      return (
        await c.query(`${SELECT} WHERE ${w.join(' AND ')} ORDER BY COALESCE(k.due_date, '9999-12-31'::date), k.id LIMIT $${args.length}`, args)
      ).rows;
    });
    const more = rows.length > q.limit;
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    reply.header('Cache-Control', 'private, no-store');
    return { items: page.map((r) => shape(r, internal)), nextCursor: more ? Buffer.from(`${last.due_date ?? ''}|${last.id}`).toString('base64url') : null };
  });

  // ---------------------------------------------------------------- Detail
  app.get<{ Params: { id: string } }>('/tasks/:id', async (req, reply) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const internal = a.actor.role !== 'external';
    const r = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) => c.query(`${SELECT} WHERE k.public_id = $1`, [req.params.id]));
    if (r.rowCount === 0) throw notFound();
    authorize(a, 'task:read', { propertyId: r.rows[0].property_id, externalVisible: r.rows[0].external_visible });
    reply.header('ETag', `"${r.rows[0].row_version}"`).header('Cache-Control', 'private, no-store');
    return shape(r.rows[0], internal);
  });

  // ---------------------------------------------------------------- Anlegen (auch ohne Ticket)
  app.post('/tasks', async (req, reply) => {
    const a = req.auth!;
    const b = Create.parse(req.body);
    const id = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const p = await c.query('SELECT id FROM properties WHERE public_id = $1 AND is_active AND id IN (SELECT app_accessible_properties())', [b.propertyId]);
      if (p.rowCount === 0) throw notFound();
      const propertyId = p.rows[0].id as number;
      authorize(a, 'task:write', { propertyId });

      let ticketId: number | null = null;
      if (b.ticketId) {
        const t = await c.query('SELECT id FROM tickets WHERE public_id = $1 AND property_id = $2', [b.ticketId, propertyId]);
        if (t.rowCount === 0) throw notFound();
        ticketId = t.rows[0].id as number;
      }
      let assignee: number | null = null;
      if (b.assigneeId) {
        // Nur Mitarbeiter, die dieses Objekt sehen dürfen, lassen sich zuweisen
        const u = await c.query(
          `SELECT u.id FROM users u WHERE u.public_id = $1 AND u.is_active AND u.system_role IN ('staff','admin')
              AND (u.system_role = 'admin' OR u.sees_all_properties OR EXISTS (SELECT 1 FROM staff_property_assignments s WHERE s.user_id = u.id AND s.property_id = $2))`,
          [b.assigneeId, propertyId],
        );
        if (u.rowCount === 0) throw businessRule('Diese Person hat keinen Zugriff auf das Objekt.');
        assignee = u.rows[0].id as number;
      }
      const pub = ulid();
      const r = await c.query(
        `INSERT INTO tasks (public_id, property_id, ticket_id, title, description, task_type, assigned_to, due_date, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [pub, propertyId, ticketId, b.title, b.description ?? null, b.taskType, assignee, b.dueDate ?? null, a.actor.userId],
      );
      await audit(c, { actorUserId: a.actor.userId, action: 'task.create', entityType: 'task', entityId: r.rows[0].id, propertyId, ip: req.ip });
      return pub;
    });
    reply.code(201);
    return { id };
  });

  // ---------------------------------------------------------------- Ändern (If-Match)
  app.patch<{ Params: { id: string } }>('/tasks/:id', async (req, reply) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const b = Patch.parse(req.body);
    const ifMatch = String(req.headers['if-match'] ?? '').replace(/"/g, '');
    if (!/^\d+$/.test(ifMatch)) throw new AppError(428, 'precondition_required', 'Header If-Match fehlt');

    const v = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const cur = await c.query('SELECT id, property_id FROM tasks WHERE public_id = $1', [req.params.id]);
      if (cur.rowCount === 0) throw notFound();
      authorize(a, 'task:write', { propertyId: cur.rows[0].property_id });

      const sets: string[] = [];
      const args: unknown[] = [];
      const set = (col: string, val: unknown) => (args.push(val), sets.push(`${col} = $${args.length}`));
      if (b.title !== undefined) set('title', b.title);
      if (b.description !== undefined) set('description', b.description);
      if (b.dueDate !== undefined) set('due_date', b.dueDate);
      if (b.externalVisible !== undefined) set('external_visible', b.externalVisible);
      if (b.assigneeId !== undefined) {
        if (b.assigneeId === null) set('assigned_to', null);
        else {
          const u = await c.query(
            `SELECT u.id FROM users u WHERE u.public_id = $1 AND u.is_active AND u.system_role IN ('staff','admin')
               AND (u.system_role = 'admin' OR u.sees_all_properties OR EXISTS (SELECT 1 FROM staff_property_assignments s WHERE s.user_id = u.id AND s.property_id = $2))`,
            [b.assigneeId, cur.rows[0].property_id],
          );
          if (u.rowCount === 0) throw businessRule('Diese Person hat keinen Zugriff auf das Objekt.');
          set('assigned_to', u.rows[0].id);
        }
      }
      args.push(cur.rows[0].id, Number(ifMatch));
      const upd = await c.query(`UPDATE tasks SET ${sets.join(', ')}, row_version = row_version + 1, updated_at = now() WHERE id = $${args.length - 1} AND row_version = $${args.length} RETURNING row_version`, args);
      if (upd.rowCount === 0) throw new AppError(409, 'version_conflict', 'Die Aufgabe wurde zwischenzeitlich geändert. Bitte neu laden.');
      return upd.rows[0].row_version as number;
    });
    reply.header('ETag', `"${v}"`);
    return { ok: true, rowVersion: v };
  });

  // ---------------------------------------------------------------- Erledigt: braucht eine eigene, abgeschlossene Leistung mit Foto
  app.post<{ Params: { id: string } }>('/tasks/:id/complete', async (req) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const b = Complete.parse(req.body);
    return withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const cur = await c.query('SELECT id, property_id, status FROM tasks WHERE public_id = $1 FOR UPDATE', [req.params.id]);
      if (cur.rowCount === 0) throw notFound();
      const t = cur.rows[0];
      authorize(a, 'task:write', { propertyId: t.property_id });
      const chk = checkTransition(t.status as Status, 'erledigt', b.comment);
      if (!chk.ok) throw new AppError(409, chk.code, chk.message);
      const log = await c.query('SELECT id FROM service_logs WHERE public_id = $1 AND task_id = $2 AND property_id = $3 AND is_current', [b.serviceLogId, t.id, t.property_id]);
      if (log.rowCount === 0) throw notFound();
      try {
        await c.query('SELECT complete_service_log($1,$2)', [b.serviceLogId, a.actor.userId]); // prüft das Pflichtfoto
        await c.query(`UPDATE tasks SET status = 'erledigt', outcome_comment = $2, row_version = row_version + 1, updated_at = now() WHERE id = $1`, [t.id, b.comment ?? null]);
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === 'BB005') throw new AppError(422, 'photo_required', 'Bitte mindestens ein Foto hinzufügen, dann erneut „Erledigt“ wählen.');
        if (code === 'BB004') throw notFound();
        throw e;
      }
      await audit(c, { actorUserId: a.actor.userId, action: 'task.complete', entityType: 'task', entityId: t.id, propertyId: t.property_id, ip: req.ip });
      return { status: 'erledigt' };
    });
  });

  // ---------------------------------------------------------------- Nicht möglich: Kommentar ist Pflicht (zusätzlich per DB-Constraint abgesichert)
  app.post<{ Params: { id: string } }>('/tasks/:id/not-possible', async (req) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const b = NotPossible.parse(req.body);
    return withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const cur = await c.query('SELECT id, property_id, status FROM tasks WHERE public_id = $1 FOR UPDATE', [req.params.id]);
      if (cur.rowCount === 0) throw notFound();
      const t = cur.rows[0];
      authorize(a, 'task:write', { propertyId: t.property_id });
      const chk = checkTransition(t.status as Status, 'nicht_moeglich', b.comment);
      if (!chk.ok) throw new AppError(409, chk.code, chk.message);
      await c.query(`UPDATE tasks SET status = 'nicht_moeglich', outcome_comment = $2, row_version = row_version + 1, updated_at = now() WHERE id = $1`, [t.id, b.comment]);
      await audit(c, { actorUserId: a.actor.userId, action: 'task.not_possible', entityType: 'task', entityId: t.id, propertyId: t.property_id, ip: req.ip });
      return { status: 'nicht_moeglich' };
    });
  });

  // ---------------------------------------------------------------- Wiedereröffnen (Begründung Pflicht)
  app.post<{ Params: { id: string } }>('/tasks/:id/reopen', async (req) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const b = Reopen.parse(req.body);
    return withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const cur = await c.query('SELECT id, property_id, status FROM tasks WHERE public_id = $1 FOR UPDATE', [req.params.id]);
      if (cur.rowCount === 0) throw notFound();
      const t = cur.rows[0];
      authorize(a, 'task:write', { propertyId: t.property_id });
      const chk = checkTransition(t.status as Status, 'offen', b.reason);
      if (!chk.ok) throw new AppError(409, chk.code, chk.message);
      await c.query(`UPDATE tasks SET status = 'offen', row_version = row_version + 1, updated_at = now() WHERE id = $1`, [t.id]);
      await audit(c, { actorUserId: a.actor.userId, action: 'task.reopen', entityType: 'task', entityId: t.id, propertyId: t.property_id, ip: req.ip });
      return { status: 'offen' };
    });
  });
}
