import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.ts';
import { authorize, requireAuth } from '../auth/guard.ts';
import type { Deps } from '../deps.ts';
import { withActor } from '../db.ts';
import { AppError, businessRule, forbidden, notFound } from '../errors.ts';
import { ulid } from '../ids.ts';
import { can } from '../policies.ts';
import { loadSettings } from '../settings.ts';

const PID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const UUID = z.string().uuid();
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// Fristen für Rückdatieren und Korrektur stehen in app_settings (Admin-Bereich), nicht im Code.
const DAY_TOTAL_WARN_MIN = 16 * 60;

const Create = z
  .object({
    propertyId: z.string().regex(PID),
    taskId: z.string().regex(PID).optional(),
    performedOn: DATE,
    activity: z.string().trim().min(3).max(255),
    internalNote: z.string().trim().max(2000).optional(),
    durationMin: z.number().int().min(1).max(1440),
  })
  .strict();

// V3: Leistung aus dem Katalog. Objekt ergibt sich aus der Aufgabe oder der Zuordnung; Dauer ist optional (Vorgabezeit aus dem Katalog).
const CreateFromCatalog = z
  .object({
    propertyId: z.string().regex(PID),
    taskId: z.string().regex(PID).optional(),
    catalogItemKey: z.string().regex(/^[a-z0-9_]{2,60}$/),
    performedOn: DATE.optional(),
    durationMin: z.number().int().min(1).max(720).optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();

const Correct = z
  .object({
    activity: z.string().trim().min(3).max(255).optional(),
    performedOn: DATE.optional(),
    internalNote: z.string().trim().max(2000).optional(),
    durationMin: z.number().int().min(1).max(1440).optional(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict()
  .refine((v) => v.activity || v.performedOn || v.internalNote !== undefined || v.durationMin, 'Mindestens eine Änderung angeben');

const Release = z.object({ state: z.enum(['internal', 'proposed', 'released']) }).strict();
const AddTime = z.object({ durationMin: z.number().int().min(1).max(1440) }).strict();
const TimeCorrect = z.object({ durationMin: z.number().int().min(1).max(1440), reason: z.string().trim().min(3).max(500) }).strict();
const Billing = z.object({ billingStatus: z.enum(['nicht_bewertet', 'abrechenbar', 'nicht_abrechenbar', 'pauschal']) }).strict();

const daysAgo = (iso: string) => Math.floor((Date.now() - Date.parse(iso + 'T00:00:00Z')) / 86_400_000);

/** Datenbankfehler der Funktionen aus migrations/003+004 in API-Fehler übersetzen. */
function mapFn(e: unknown): never {
  const code = (e as { code?: string }).code;
  if (code === 'BB001') throw new AppError(409, 'version_conflict', 'Nur die aktuelle Fassung lässt sich ändern. Bitte neu laden.');
  if (code === 'BB002') throw businessRule('Mehrere Zeiteinträge: bitte die Dauer je Zeiteintrag korrigieren.');
  if (code === 'BB003') throw businessRule('Das Ausführungsdatum darf nicht in der Zukunft liegen.');
  if (code === 'BB004') throw notFound();
  if (code === '42501') throw forbidden(); // insufficient_privilege (RLS WITH CHECK)
  if (code === '23514') throw businessRule('Eingabe verletzt eine Regel (z. B. Dauer außerhalb 1 bis 1440 Minuten).');
  throw e;
}

export async function serviceLogRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool } = deps;
  app.addHook('preHandler', requireAuth);

  // ---------------------------------------------------------------- Erfassen
  app.post('/service-logs', async (req, reply) => {
    const auth = req.auth!;
    const b = Create.parse(req.body);
    const key = req.headers['idempotency-key'];
    const client = typeof key === 'string' && UUID.safeParse(key).success ? key : null;
    if (!client) throw new AppError(400, 'validation_failed', 'Header Idempotency-Key (UUID) fehlt');

    const out = await withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const st = await loadSettings(c);
      if (auth.actor.role === 'staff' && daysAgo(b.performedOn) > st.staffBackdateDays) {
        throw businessRule(`Rückwirkend nur bis ${st.staffBackdateDays} Tage erfassbar. Bitte die Leitung fragen.`);
      }
      const p = await c.query('SELECT id FROM properties WHERE public_id = $1 AND is_active AND id IN (SELECT app_accessible_properties())', [b.propertyId]);
      if (p.rowCount === 0) throw notFound();
      const propertyId = p.rows[0].id as number;
      authorize(auth, 'servicelog:create', { propertyId });

      let taskId: number | null = null;
      if (b.taskId) {
        const t = await c.query('SELECT id FROM tasks WHERE public_id = $1 AND property_id = $2', [b.taskId, propertyId]);
        if (t.rowCount === 0) throw notFound(); // Aufgabe eines anderen Objekts ist unsichtbar
        taskId = t.rows[0].id as number;
      }
      let row;
      try {
        row = (
          await c.query('SELECT * FROM create_service_log($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
            ulid(), propertyId, taskId, b.performedOn, b.activity, b.internalNote ?? null, auth.actor.userId, b.durationMin, client,
          ])
        ).rows[0];
      } catch (e) {
        mapFn(e);
      }
      if (!row.out_duplicate) {
        await audit(c, { actorUserId: auth.actor.userId, action: 'servicelog.create', entityType: 'service_log', propertyId, ip: req.ip });
      }
      return row as { out_public_id: string; out_duplicate: boolean; out_day_total: number };
    });

    reply.code(out.out_duplicate ? 200 : 201);
    return {
      id: out.out_public_id.trim(),
      duplicate: out.out_duplicate,
      // Warnung, keine Sperre: lange Tage kommen vor, aber ein Tippfehler (z. B. 900 statt 90 Minuten) fällt auf
      warnings: out.out_day_total > DAY_TOTAL_WARN_MIN ? ['daily_total_over_16h'] : [],
    };
  });

  // ---------------------------------------------------------------- V3: Leistung aus dem Katalog (Entwurf, zählt erst nach Abschluss mit Foto)
  app.post('/service-logs/from-catalog', async (req, reply) => {
    const auth = req.auth!;
    const b = CreateFromCatalog.parse(req.body);
    const key = req.headers['idempotency-key'];
    const client = typeof key === 'string' && UUID.safeParse(key).success ? key : null;
    if (!client) throw new AppError(400, 'validation_failed', 'Header Idempotency-Key (UUID) fehlt');
    const performedOn = b.performedOn ?? new Date().toLocaleDateString('sv-SE');

    const out = await withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const st = await loadSettings(c);
      if (auth.actor.role === 'staff' && daysAgo(performedOn) > st.staffBackdateDays) {
        throw businessRule(`Rückwirkend nur bis ${st.staffBackdateDays} Tage erfassbar. Bitte die Leitung fragen.`);
      }
      const p = await c.query('SELECT id FROM properties WHERE public_id = $1 AND is_active AND id IN (SELECT app_accessible_properties())', [b.propertyId]);
      if (p.rowCount === 0) throw notFound();
      const propertyId = p.rows[0].id as number;
      authorize(auth, 'servicelog:create', { propertyId });
      let taskId: number | null = null;
      if (b.taskId) {
        const t = await c.query('SELECT id FROM tasks WHERE public_id = $1 AND property_id = $2', [b.taskId, propertyId]);
        if (t.rowCount === 0) throw notFound();
        taskId = t.rows[0].id as number;
      }
      const item = await c.query('SELECT id FROM service_catalog_items WHERE key = $1 AND is_active', [b.catalogItemKey]);
      if (item.rowCount === 0) throw new AppError(422, 'validation_failed', 'Diese Leistung gibt es im Katalog nicht (mehr).');
      let row;
      try {
        row = (await c.query('SELECT * FROM create_catalog_service_log($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
          ulid(), propertyId, taskId, performedOn, item.rows[0].id, b.note ?? null, auth.actor.userId, b.durationMin ?? null, client,
        ])).rows[0];
      } catch (e) {
        mapFn(e);
      }
      if (!row.out_duplicate) await audit(c, { actorUserId: auth.actor.userId, action: 'servicelog.create', entityType: 'service_log', propertyId, ip: req.ip });
      return row as { out_public_id: string; out_duplicate: boolean; out_minutes: number };
    });
    reply.code(out.out_duplicate ? 200 : 201);
    return { id: out.out_public_id.trim(), duplicate: out.out_duplicate, minutes: out.out_minutes, state: 'entwurf', next: 'Mindestens ein Foto hochladen, dann POST /service-logs/{id}/complete' };
  });

  // Abschließen: erst jetzt zählt die Leistung. Ohne Foto antwortet die API mit 422 photo_required.
  app.post<{ Params: { id: string } }>('/service-logs/:id/complete', async (req) => {
    const auth = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    return withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      try {
        const changed = (await c.query('SELECT complete_service_log($1,$2) AS ok', [req.params.id, auth.actor.userId])).rows[0].ok as boolean;
        if (changed) await audit(c, { actorUserId: auth.actor.userId, action: 'servicelog.complete', entityType: 'service_log', ip: req.ip });
        return { state: 'abgeschlossen', changed };
      } catch (e) {
        if ((e as { code?: string }).code === 'BB005') throw new AppError(422, 'photo_required', 'Bitte mindestens ein Foto hinzufügen.');
        mapFn(e);
      }
    });
  });

  // ---------------------------------------------------------------- Detail inkl. Fassungen (nur intern)
  app.get<{ Params: { id: string } }>('/service-logs/:id', async (req, reply) => {
    const auth = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const out = await withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const l = await c.query(
        `SELECT s.id, s.public_id, s.property_id, p.public_id AS property_pid, s.performed_on::text, s.activity, s.internal_note,
                s.release_state, s.is_current, s.correction_reason, s.recorded_at, s.recorded_by, s.supersedes_id, s.row_version
           FROM service_logs s JOIN properties p ON p.id = s.property_id WHERE s.public_id = $1`,
        [req.params.id],
      );
      if (l.rowCount === 0) throw notFound();
      const s = l.rows[0];
      authorize(auth, 'servicelog:read', { propertyId: s.property_id, releaseState: s.release_state });
      if (!can(auth.actor, 'ticket:read-raw', { propertyId: s.property_id })) throw forbidden(); // Detail: nur intern
      const times = await c.query(
        `SELECT te.public_id, te.duration_min, te.billing_status, te.is_current, te.correction_reason,
                CASE WHEN app_role() = 'admin' OR te.worker_id = app_user_id() THEN u.display_name END AS worker
           FROM time_entries te JOIN users u ON u.id = te.worker_id
          WHERE te.service_log_id = $1 ORDER BY te.id`,
        [s.id],
      );
      // Korrekturkette: alle Fassungen, neueste zuerst
      const chain = await c.query(
        `WITH RECURSIVE ch AS (
           SELECT id, public_id, supersedes_id, activity, performed_on::text, correction_reason, recorded_at, is_current FROM service_logs WHERE id = $1
           UNION ALL
           SELECT o.id, o.public_id, o.supersedes_id, o.activity, o.performed_on::text, o.correction_reason, o.recorded_at, o.is_current
             FROM service_logs o JOIN ch ON ch.supersedes_id = o.id)
         SELECT * FROM ch ORDER BY recorded_at DESC`,
        [s.id],
      );
      return { s, times: times.rows, chain: chain.rows };
    });
    reply.header('Cache-Control', 'private, no-store');
    return {
      id: out.s.public_id.trim(),
      propertyId: out.s.property_pid.trim(),
      performedOn: out.s.performed_on,
      activity: out.s.activity,
      internalNote: out.s.internal_note,
      releaseState: out.s.release_state,
      isCurrent: out.s.is_current,
      recordedAt: out.s.recorded_at,
      rowVersion: out.s.row_version,
      timeEntries: out.times.map((t) => ({
        id: t.public_id, durationMin: t.duration_min, billingStatus: t.billing_status, isCurrent: t.is_current,
        correctionReason: t.correction_reason, worker: t.worker ?? null,
      })),
      versions: out.chain.map((v) => ({ id: v.public_id.trim(), activity: v.activity, performedOn: v.performed_on, reason: v.correction_reason, at: v.recorded_at, current: v.is_current })),
    };
  });

  // ---------------------------------------------------------------- Korrigieren (neue Fassung, alte bleibt)
  app.post<{ Params: { id: string } }>('/service-logs/:id/corrections', async (req) => {
    const auth = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const b = Correct.parse(req.body);

    return withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const l = await c.query('SELECT property_id, recorded_by, recorded_at, release_state FROM service_logs WHERE public_id = $1', [req.params.id]);
      if (l.rowCount === 0) throw notFound();
      const s = l.rows[0];
      const own = s.recorded_by === auth.actor.userId;
      authorize(auth, 'servicelog:correct', { propertyId: s.property_id, ownRecord: own });
      if (auth.actor.role === 'staff') {
        const st = await loadSettings(c);
        if (s.release_state === 'released') throw businessRule('Freigegebene Leistungen kann nur die Leitung korrigieren.');
        if (daysAgo(new Date(s.recorded_at).toISOString().slice(0, 10)) > st.staffCorrectionDays) {
          throw businessRule(`Eigene Erfassungen lassen sich nur bis ${st.staffCorrectionDays} Tage danach korrigieren. Bitte die Leitung fragen.`);
        }
      }
      let newId: string;
      try {
        const r = await c.query('SELECT correct_service_log($1,$2,$3,$4,$5,$6,$7,$8) AS id', [
          req.params.id, ulid(), auth.actor.userId, b.activity ?? null, b.performedOn ?? null, b.internalNote ?? null, b.durationMin ?? null, b.reason,
        ]);
        newId = (r.rows[0].id as string).trim();
      } catch (e) {
        mapFn(e);
      }
      // Begründungstext steht in der Fachtabelle, nicht im Audit-Log (kann Personenbezug enthalten)
      await audit(c, { actorUserId: auth.actor.userId, action: 'servicelog.correct', entityType: 'service_log', propertyId: s.property_id, details: { changed: Object.keys(b).filter((k) => k !== 'reason') }, ip: req.ip });
      return { id: newId, note: 'Die korrigierte Fassung ist wieder intern und muss neu freigegeben werden.' };
    });
  });

  // ---------------------------------------------------------------- Freigabe (Admin) / Vorschlag (Mitarbeiter)
  app.post<{ Params: { id: string } }>('/service-logs/:id/release', async (req) => {
    const auth = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const b = Release.parse(req.body);

    return withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const l = await c.query('SELECT id, property_id, release_state, is_current FROM service_logs WHERE public_id = $1 FOR UPDATE', [req.params.id]);
      if (l.rowCount === 0) throw notFound();
      const s = l.rows[0];
      if (!s.is_current) throw new AppError(409, 'version_conflict', 'Nur die aktuelle Fassung lässt sich freigeben.');
      // Alles, was extern sichtbar wird oder wieder verschwindet, entscheidet ausschließlich die Leitung
      const touchesExternal = b.state === 'released' || s.release_state === 'released';
      authorize(auth, touchesExternal ? 'servicelog:release' : 'servicelog:propose-release', { propertyId: s.property_id });

      await c.query(
        `UPDATE service_logs SET release_state = $2, row_version = row_version + 1,
                released_by = CASE WHEN $2 = 'released' THEN $3::bigint END,
                released_at = CASE WHEN $2 = 'released' THEN now() END
          WHERE id = $1`,
        [s.id, b.state, auth.actor.userId],
      );
      await audit(c, { actorUserId: auth.actor.userId, action: `servicelog.release.${b.state}`, entityType: 'service_log', entityId: s.id, propertyId: s.property_id, ip: req.ip });
      return { releaseState: b.state };
    });
  });

  // ---------------------------------------------------------------- Weiterer Zeiteintrag
  app.post<{ Params: { id: string } }>('/service-logs/:id/time-entries', async (req, reply) => {
    const auth = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const b = AddTime.parse(req.body);
    const out = await withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const l = await c.query('SELECT id, property_id, is_current, release_state FROM service_logs WHERE public_id = $1', [req.params.id]);
      if (l.rowCount === 0) throw notFound();
      const s = l.rows[0];
      authorize(auth, 'servicelog:create', { propertyId: s.property_id });
      if (!s.is_current) throw new AppError(409, 'version_conflict', 'Nur die aktuelle Fassung lässt sich ergänzen.');
      if (s.release_state === 'released' && auth.actor.role !== 'admin') throw businessRule('Freigegebene Leistungen kann nur die Leitung ergänzen.');
      try {
        const r = await c.query('INSERT INTO time_entries (property_id, service_log_id, worker_id, duration_min) VALUES ($1,$2,$3,$4) RETURNING public_id', [s.property_id, s.id, auth.actor.userId, b.durationMin]);
        return r.rows[0].public_id as string;
      } catch (e) {
        return mapFn(e);
      }
    });
    reply.code(201);
    return { id: out };
  });

  // ---------------------------------------------------------------- Zeiteintrag korrigieren
  app.post<{ Params: { id: string } }>('/time-entries/:id/corrections', async (req) => {
    const auth = req.auth!;
    if (!UUID.safeParse(req.params.id).success) throw notFound();
    const b = TimeCorrect.parse(req.body);
    return withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const t = await c.query('SELECT property_id, worker_id FROM time_entries WHERE public_id = $1', [req.params.id]);
      if (t.rowCount === 0) throw notFound();
      authorize(auth, 'servicelog:correct', { propertyId: t.rows[0].property_id, ownRecord: t.rows[0].worker_id === auth.actor.userId });
      try {
        const r = await c.query('SELECT correct_time_entry($1,$2,$3,$4) AS id', [req.params.id, auth.actor.userId, b.durationMin, b.reason]);
        await audit(c, { actorUserId: auth.actor.userId, action: 'timeentry.correct', entityType: 'time_entry', propertyId: t.rows[0].property_id, ip: req.ip });
        return { id: r.rows[0].id as string };
      } catch (e) {
        return mapFn(e);
      }
    });
  });

  // ---------------------------------------------------------------- Abrechnungsstatus (nur Admin)
  app.patch<{ Params: { id: string } }>('/time-entries/:id/billing', async (req) => {
    const auth = req.auth!;
    if (!UUID.safeParse(req.params.id).success) throw notFound();
    const b = Billing.parse(req.body);
    return withActor(pool, { userId: auth.actor.userId, role: auth.actor.role }, async (c) => {
      const t = await c.query('SELECT id, property_id FROM time_entries WHERE public_id = $1 AND is_current', [req.params.id]);
      if (t.rowCount === 0) throw notFound();
      authorize(auth, 'billing:set', { propertyId: t.rows[0].property_id });
      await c.query('UPDATE time_entries SET billing_status = $2, billing_set_by = $3, billing_set_at = now() WHERE id = $1', [t.rows[0].id, b.billingStatus, auth.actor.userId]);
      await audit(c, { actorUserId: auth.actor.userId, action: 'billing.set', entityType: 'time_entry', entityId: t.rows[0].id, propertyId: t.rows[0].property_id, details: { to: b.billingStatus }, ip: req.ip });
      return { billingStatus: b.billingStatus };
    });
  });
}
