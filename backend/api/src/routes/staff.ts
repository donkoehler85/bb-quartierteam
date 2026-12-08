import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.ts';
import { requireAdmin, requireAuth } from '../auth/guard.ts';
import type { Deps } from '../deps.ts';
import { withActor } from '../db.ts';
import { AppError, forbidden, notFound } from '../errors.ts';
import { ulid } from '../ids.ts';
import { loadSettings } from '../settings.ts';
import { computeAccount } from '../timeAccount.ts';
import type { MonthRaw } from '../timeAccount.ts';

const PID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const today = () => new Date().toLocaleDateString('sv-SE');

const AbsenceBody = z
  .object({
    kind: z.enum(['urlaub', 'krank']),
    from: DATE,
    to: DATE,
    note: z.string().trim().max(200).optional(), // nur bei Urlaub; bei Krankheit wird nichts gespeichert (Gesundheitsdaten)
    userId: z.string().regex(PID).optional(), // nur Admin darf für andere eintragen
  })
  .strict();

const Adjustment = z
  .object({ month: z.string().regex(/^\d{4}-\d{2}$/), minutes: z.number().int().min(-6000).max(6000).refine((n) => n !== 0), reason: z.string().trim().min(5).max(300) })
  .strict();

/** Mitarbeiter-Funktionen: Abwesenheit, erledigte Aufgaben, Arbeitszeitkonto. */
export async function staffRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool } = deps;
  app.addHook('preHandler', requireAuth);
  const internalOnly = (role: string) => {
    if (role !== 'staff' && role !== 'admin') throw forbidden();
  };

  async function accountFor(c: Parameters<typeof loadSettings>[0], userDbId: number, from: string | undefined) {
    const t = today();
    const start = from ?? `${t.slice(0, 4)}-01-01`;
    const rows = await c.query('SELECT * FROM time_account_months($1,$2::date,$3::date)', [userDbId, start, t]);
    const months: MonthRaw[] = rows.rows.map((r: Record<string, unknown>) => ({
      month: String(r.month instanceof Date ? r.month.toLocaleDateString('sv-SE') : r.month).slice(0, 10),
      workedMin: Number(r.worked_min),
      absenceWeekdays: Number(r.absence_weekdays),
      weekdaysInMonth: Number(r.weekdays_in_month),
      targetMin: Number(r.target_min),
      adjustmentMin: Number(r.adjustment_min),
    }));
    const settings = await loadSettings(c);
    return { account: computeAccount(months, settings, t), settings: { capPlusMin: settings.capPlusMin, capMinusMin: settings.capMinusMin, balanceMonths: settings.balanceMonths } };
  }

  // ---------------------------------------------------------------- Abwesenheit
  app.get('/absences', async (req, reply) => {
    const a = req.auth!;
    internalOnly(a.actor.role);
    const rows = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) =>
      c.query(
        `SELECT x.public_id, x.kind, x.from_date::text, x.to_date::text, x.note, u.display_name, u.public_id AS user_pid
           FROM absences x JOIN users u ON u.id = x.user_id
          WHERE x.status = 'eingetragen' AND x.to_date >= current_date - 30 ORDER BY x.from_date`,
      ),
    );
    reply.header('Cache-Control', 'private, no-store');
    // RLS liefert Mitarbeitern nur die eigenen Zeilen, der Administration alle
    return { items: rows.rows.map((r) => ({ id: r.public_id.trim(), kind: r.kind, from: r.from_date, to: r.to_date, note: r.note, person: r.display_name, userId: r.user_pid.trim() })) };
  });

  app.post('/absences', async (req, reply) => {
    const a = req.auth!;
    internalOnly(a.actor.role);
    const b = AbsenceBody.parse(req.body);
    if (b.kind === 'krank' && b.note) throw new AppError(422, 'validation_failed', 'Bei Krankheit bitte keinen Text eintragen (Gesundheitsdaten).');
    if (b.to < b.from) throw new AppError(422, 'validation_failed', 'Das Enddatum liegt vor dem Beginn.');
    if (b.userId && a.actor.role !== 'admin') throw forbidden();

    const id = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      let target = a.actor.userId;
      if (b.userId) {
        const u = await c.query(`SELECT id FROM users WHERE public_id = $1 AND is_active AND system_role = 'staff'`, [b.userId]);
        if (u.rowCount === 0) throw notFound();
        target = u.rows[0].id as number;
      }
      const pub = ulid();
      try {
        await c.query('INSERT INTO absences (public_id, user_id, kind, from_date, to_date, note) VALUES ($1,$2,$3,$4,$5,$6)', [pub, target, b.kind, b.from, b.to, b.kind === 'urlaub' ? b.note ?? null : null]);
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === '23P01') throw new AppError(409, 'conflict', 'In diesem Zeitraum ist bereits eine Abwesenheit eingetragen.');
        if (code === '23514') throw new AppError(422, 'validation_failed', 'Zeitraum ungültig (höchstens 61 Tage je Eintrag).');
        throw e;
      }
      await audit(c, { actorUserId: a.actor.userId, action: 'absence.create', entityType: 'absence', details: { kind: b.kind, from: b.from, to: b.to }, ip: req.ip });
      return pub;
    });
    // TODO Benachrichtigung der Einsatzleitung: Eintrag in notification_outbox (E-Mail/Web-Push), siehe Dokumentation Abschnitt Benachrichtigungen.
    reply.code(201);
    return { id, note: 'Die Einsatzleitung sieht die Abwesenheit und kann Aufgaben neu verteilen.' };
  });

  app.delete<{ Params: { id: string } }>('/absences/:id', async (req, reply) => {
    const a = req.auth!;
    internalOnly(a.actor.role);
    if (!PID.test(req.params.id)) throw notFound();
    const n = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const r = await c.query(`UPDATE absences SET status = 'storniert' WHERE public_id = $1 AND status = 'eingetragen'`, [req.params.id]);
      if (r.rowCount) await audit(c, { actorUserId: a.actor.userId, action: 'absence.cancel', entityType: 'absence', ip: req.ip });
      return r.rowCount ?? 0;
    });
    if (n === 0) throw notFound(); // RLS: fremde Abwesenheiten sind unsichtbar
    return reply.code(204).send();
  });

  // Einsatzleitung: Aufgaben, die in eine Abwesenheit fallen
  app.get('/admin/cover-needs', { preHandler: requireAdmin }, async (req) => {
    const a = req.auth!;
    const q = z.object({ from: DATE.default(today()), to: DATE.optional() }).strict().parse(req.query);
    const to = q.to ?? new Date(Date.now() + 28 * 864e5).toLocaleDateString('sv-SE');
    const r = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) =>
      c.query(
        `SELECT n.task_public_id, n.title, n.due_date::text, n.absence_kind, p.name AS property_name, u.display_name
           FROM tasks_needing_cover($1::date, $2::date) n JOIN properties p ON p.id = n.property_id JOIN users u ON u.id = n.absent_user_id`,
        [q.from, to],
      ),
    );
    return { items: r.rows.map((x) => ({ taskId: x.task_public_id.trim(), title: x.title, dueDate: x.due_date, property: x.property_name, absentPerson: x.display_name, kind: x.absence_kind })) };
  });

  // ---------------------------------------------------------------- Erledigte Aufgaben (Dashboard)
  app.get('/me/completed-tasks', async (req, reply) => {
    const a = req.auth!;
    internalOnly(a.actor.role);
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).strict().parse(req.query);
    const r = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) =>
      c.query(
        `SELECT k.public_id, k.title, k.completed_at, p.name AS property_name, k.outcome_comment, k.status
           FROM tasks k JOIN properties p ON p.id = k.property_id
          WHERE k.completed_by = $1 AND k.completed_at >= now() - ($2 || ' days')::interval ORDER BY k.completed_at DESC LIMIT 200`,
        [a.actor.userId, String(q.days)],
      ),
    );
    reply.header('Cache-Control', 'private, no-store');
    return { items: r.rows.map((x) => ({ id: x.public_id.trim(), title: x.title, property: x.property_name, status: x.status, completedAt: x.completed_at, comment: x.outcome_comment })) };
  });

  // ---------------------------------------------------------------- Arbeitszeitkonto
  app.get('/me/time-account', async (req, reply) => {
    const a = req.auth!;
    if (a.actor.role !== 'staff') throw forbidden(); // Admins haben kein eigenes Konto in dieser Auswertung
    const q = z.object({ from: DATE.optional() }).strict().parse(req.query);
    const out = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) => accountFor(c, a.actor.userId, q.from));
    reply.header('Cache-Control', 'private, no-store');
    return out;
  });

  app.get('/admin/time-accounts', { preHandler: requireAdmin }, async (req, reply) => {
    const a = req.auth!;
    const out = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const users = await c.query(`SELECT id, public_id, display_name FROM users WHERE is_active AND system_role = 'staff' ORDER BY display_name`);
      const items = [];
      for (const u of users.rows) {
        const { account } = await accountFor(c, u.id as number, undefined);
        items.push({ userId: String(u.public_id).trim(), name: u.display_name, balanceMin: account.balanceMin, light: account.light, overBy: account.overBy, deadline: account.deadline, message: account.message });
      }
      return items;
    });
    reply.header('Cache-Control', 'private, no-store');
    return { items: out };
  });

  app.get<{ Params: { id: string } }>('/admin/users/:id/time-account', { preHandler: requireAdmin }, async (req) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    return withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const u = await c.query(`SELECT id FROM users WHERE public_id = $1 AND system_role = 'staff'`, [req.params.id]);
      if (u.rowCount === 0) throw notFound();
      return accountFor(c, u.rows[0].id as number, undefined);
    });
  });

  // Manuelle Buchung (Auszahlung, Freizeitausgleich, Korrektur). Nur Administration, immer mit Begründung, im Protokoll sichtbar.
  app.post<{ Params: { id: string } }>('/admin/users/:id/time-adjustments', { preHandler: requireAdmin }, async (req, reply) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const b = Adjustment.parse(req.body);
    await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const u = await c.query(`SELECT id FROM users WHERE public_id = $1 AND system_role = 'staff'`, [req.params.id]);
      if (u.rowCount === 0) throw notFound();
      await c.query('INSERT INTO time_account_adjustments (user_id, month, minutes, reason, created_by) VALUES ($1,$2::date,$3,$4,$5)', [u.rows[0].id, `${b.month}-01`, b.minutes, b.reason, a.actor.userId]);
      await audit(c, { actorUserId: a.actor.userId, action: 'timeaccount.adjust', entityType: 'user', entityId: u.rows[0].id, details: { month: b.month, minutes: b.minutes }, ip: req.ip });
    });
    return reply.code(201).send({ ok: true });
  });
}
