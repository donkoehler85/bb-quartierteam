import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.ts';
import { hashPassword } from '../auth/passwords.ts';
import { requireAdmin } from '../auth/guard.ts';
import { randomToken, sha256Hex } from '../crypto.ts';
import type { Deps } from '../deps.ts';
import { withActor } from '../db.ts';
import { AppError, notFound } from '../errors.ts';
import { ulid } from '../ids.ts';

const PID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const KEY = /^[a-z][a-z0-9_]{1,59}$/;
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const UserCreate = z
  .object({
    email: z.string().trim().email().max(190),
    displayName: z.string().trim().min(2).max(120),
    role: z.enum(['staff', 'verwalter', 'eigentuemer', 'beirat']), // Administratoren legt der Betreiber an (MFA-Pflicht)
    organizationId: z.string().regex(PID).optional(), // Pflicht bei Externen
    propertyIds: z.array(z.string().regex(PID)).max(200).default([]),
    canSeePhotos: z.boolean().default(false),
    canSeeTimes: z.boolean().default(false),
    seesAllProperties: z.boolean().default(false),
    monthlyTargetMin: z.number().int().min(0).max(13200).optional(), // Sollarbeitszeit, nur Mitarbeiter
    validFrom: DATE.optional(),
  })
  .strict();

const UserPatch = z
  .object({ displayName: z.string().trim().min(2).max(120).optional(), isActive: z.boolean().optional(), seesAllProperties: z.boolean().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Mindestens ein Feld');

const Assignments = z.object({ propertyIds: z.array(z.string().regex(PID)).max(200), canSeePhotos: z.boolean().optional(), canSeeTimes: z.boolean().optional() }).strict();
const Target = z.object({ monthlyTargetMin: z.number().int().min(0).max(13200), validFrom: DATE }).strict();
const PropertyBody = z.object({ name: z.string().trim().min(2).max(120), street: z.string().trim().max(120).optional(), postalCode: z.string().trim().max(10).optional(), city: z.string().trim().max(80).optional(), organizationId: z.string().regex(PID) }).strict();
const Category = z.object({ key: z.string().regex(KEY), label: z.string().trim().min(2).max(80), hint: z.string().trim().max(200).nullable().optional(), needsExpertCheck: z.boolean().default(false), publicListed: z.boolean().default(true), sortOrder: z.number().int().min(0).max(1000).default(100), isActive: z.boolean().default(true) }).strict();
const CatalogItem = z.object({ key: z.string().regex(KEY), label: z.string().trim().min(2).max(120), defaultMinutes: z.number().int().min(1).max(720), isRoutine: z.boolean().default(false), sortOrder: z.number().int().min(0).max(1000).default(100), isActive: z.boolean().default(true) }).strict();
const Routine = z.object({ propertyId: z.string().regex(PID), catalogItemKey: z.string().regex(KEY), weekday: z.number().int().min(1).max(7), assigneeId: z.string().regex(PID).nullable().optional(), isActive: z.boolean().default(true) }).strict();
const SettingBody = z.object({ value: z.union([z.number().min(0).max(100000), z.boolean()]) }).strict();
const SETTING_KEYS = new Set(['account_cap_plus_min', 'account_cap_minus_min', 'account_warn_ratio', 'account_balance_months', 'account_deadline_warn_days', 'absence_credits_target', 'staff_backdate_days', 'staff_correction_days']);

/** Konfiguration und Nutzerverwaltung. Alles hier ist nur für die Administration; die Datenbank erzwingt es zusätzlich per RLS. */
export async function adminRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool } = deps;
  app.addHook('preHandler', requireAdmin);
  const run = <T>(req: { auth?: { actor: { userId: number; role: string } } }, fn: Parameters<typeof withActor<T>>[2]) => withActor<T>(pool, { userId: req.auth!.actor.userId, role: req.auth!.actor.role }, fn);

  // ---------------------------------------------------------------- Nutzer
  app.get('/admin/users', async (req) => {
    const r = await run(req, (c) =>
      c.query(
        `SELECT u.public_id, u.email, u.display_name, u.system_role, u.is_active, u.sees_all_properties, o.name AS org,
                (SELECT jsonb_agg(p.public_id ORDER BY p.name) FROM staff_property_assignments s JOIN properties p ON p.id = s.property_id WHERE s.user_id = u.id) AS staff_props,
                (SELECT jsonb_agg(jsonb_build_object('property', p.public_id, 'role', r.role, 'photos', r.can_see_photos, 'times', r.can_see_times))
                   FROM user_property_roles r JOIN properties p ON p.id = r.property_id WHERE r.user_id = u.id AND r.revoked_at IS NULL) AS grants,
                (SELECT monthly_target_min FROM employment_terms e WHERE e.user_id = u.id AND e.valid_from <= current_date ORDER BY e.valid_from DESC LIMIT 1) AS target
           FROM users u LEFT JOIN organizations o ON o.id = u.organization_id ORDER BY u.system_role, u.display_name`,
      ),
    );
    return { items: r.rows.map((u) => ({ id: u.public_id.trim(), email: u.email, name: u.display_name, role: u.system_role, isActive: u.is_active, seesAllProperties: u.sees_all_properties, organization: u.org, staffProperties: (u.staff_props ?? []).map((x: string) => x.trim()), grants: u.grants ?? [], monthlyTargetMin: u.target })) };
  });

  app.post('/admin/users', async (req, reply) => {
    const b = UserCreate.parse(req.body);
    if (b.role !== 'staff' && !b.organizationId) throw new AppError(422, 'validation_failed', 'Für Verwaltung, Eigentümer und Beirat ist die Hausverwaltung (Mandant) anzugeben.');
    const temp = randomToken(9); // Startpasswort, wird einmalig angezeigt; Wechsel beim ersten Login erzwungen
    const hash = await hashPassword(temp);
    const id = ulid();
    try {
      await run(req, async (c) => {
        let org: number | null = null;
        if (b.organizationId) {
          const o = await c.query('SELECT id FROM organizations WHERE public_id = $1', [b.organizationId]);
          if (o.rowCount === 0) throw notFound();
          org = o.rows[0].id as number;
        }
        const u = await c.query(
          `INSERT INTO users (public_id, email, display_name, password_hash, system_role, sees_all_properties, organization_id, password_must_change)
           VALUES ($1,$2,$3,$4,$5,$6,$7,true) RETURNING id`,
          [id, b.email, b.displayName, hash, b.role === 'staff' ? 'staff' : 'external', b.role === 'staff' && b.seesAllProperties, org],
        );
        const uid = u.rows[0].id as number;
        const props = b.propertyIds.length ? await c.query('SELECT id FROM properties WHERE public_id = ANY($1)', [b.propertyIds]) : { rows: [] as { id: number }[] };
        if (props.rows.length !== b.propertyIds.length) throw new AppError(422, 'validation_failed', 'Ein Objekt wurde nicht gefunden.');
        for (const p of props.rows) {
          if (b.role === 'staff') await c.query('INSERT INTO staff_property_assignments (user_id, property_id) VALUES ($1,$2)', [uid, p.id]);
          else await c.query('INSERT INTO user_property_roles (user_id, property_id, role, can_see_photos, can_see_times, granted_by) VALUES ($1,$2,$3,$4,$5,$6)', [uid, p.id, b.role, b.canSeePhotos, b.canSeeTimes, req.auth!.actor.userId]);
        }
        if (b.role === 'staff' && b.monthlyTargetMin !== undefined) {
          await c.query('INSERT INTO employment_terms (user_id, valid_from, monthly_target_min, created_by) VALUES ($1,$2,$3,$4)', [uid, b.validFrom ?? new Date().toLocaleDateString('sv-SE'), b.monthlyTargetMin, req.auth!.actor.userId]);
        }
        await audit(c, { actorUserId: req.auth!.actor.userId, action: 'user.create', entityType: 'user', entityId: uid, details: { role: b.role }, ip: req.ip });
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new AppError(409, 'conflict', 'Diese E-Mail-Adresse ist bereits vergeben.');
      throw e;
    }
    reply.code(201).header('Cache-Control', 'no-store');
    return { id, temporaryPassword: temp, note: 'Das Startpasswort wird nur jetzt angezeigt. Beim ersten Login ist ein neues Passwort zu vergeben.' };
  });

  app.patch<{ Params: { id: string } }>('/admin/users/:id', async (req) => {
    if (!PID.test(req.params.id)) throw notFound();
    const b = UserPatch.parse(req.body);
    await run(req, async (c) => {
      const sets: string[] = [];
      const args: unknown[] = [];
      const set = (col: string, v: unknown) => (args.push(v), sets.push(`${col} = $${args.length}`));
      if (b.displayName !== undefined) set('display_name', b.displayName);
      if (b.isActive !== undefined) set('is_active', b.isActive);
      if (b.seesAllProperties !== undefined) set('sees_all_properties', b.seesAllProperties);
      args.push(req.params.id);
      const r = await c.query(`UPDATE users SET ${sets.join(', ')}, updated_at = now(), row_version = row_version + 1 WHERE public_id = $${args.length} RETURNING id`, args);
      if (r.rowCount === 0) throw notFound();
      if (b.isActive === false) await c.query('DELETE FROM user_sessions WHERE user_id = $1', [r.rows[0].id]); // sofort abmelden
      await audit(c, { actorUserId: req.auth!.actor.userId, action: 'user.update', entityType: 'user', entityId: r.rows[0].id, details: { fields: Object.keys(b) }, ip: req.ip });
    });
    return { ok: true };
  });

  // Objektzuordnung ersetzen (Mitarbeiter) bzw. Rechte am Objekt setzen (Externe)
  app.put<{ Params: { id: string } }>('/admin/users/:id/properties', async (req) => {
    if (!PID.test(req.params.id)) throw notFound();
    const b = Assignments.parse(req.body);
    await run(req, async (c) => {
      const u = await c.query('SELECT id, system_role FROM users WHERE public_id = $1', [req.params.id]);
      if (u.rowCount === 0) throw notFound();
      const props = b.propertyIds.length ? await c.query('SELECT id FROM properties WHERE public_id = ANY($1)', [b.propertyIds]) : { rows: [] as { id: number }[] };
      if (props.rows.length !== b.propertyIds.length) throw new AppError(422, 'validation_failed', 'Ein Objekt wurde nicht gefunden.');
      const uid = u.rows[0].id as number;
      if (u.rows[0].system_role === 'staff') {
        await c.query('DELETE FROM staff_property_assignments WHERE user_id = $1', [uid]);
        for (const p of props.rows) await c.query('INSERT INTO staff_property_assignments (user_id, property_id) VALUES ($1,$2)', [uid, p.id]);
      } else {
        await c.query(`UPDATE user_property_roles SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND NOT (property_id = ANY($2::bigint[]))`, [uid, props.rows.map((p) => p.id)]);
        if (b.canSeePhotos !== undefined || b.canSeeTimes !== undefined) {
          await c.query('UPDATE user_property_roles SET can_see_photos = COALESCE($2, can_see_photos), can_see_times = COALESCE($3, can_see_times) WHERE user_id = $1 AND revoked_at IS NULL', [uid, b.canSeePhotos ?? null, b.canSeeTimes ?? null]);
        }
      }
      await audit(c, { actorUserId: req.auth!.actor.userId, action: 'user.properties', entityType: 'user', entityId: uid, details: { count: props.rows.length }, ip: req.ip });
    });
    return { ok: true };
  });

  // Individuelle monatliche Sollarbeitszeit (gilt ab Datum)
  app.put<{ Params: { id: string } }>('/admin/users/:id/target', async (req) => {
    if (!PID.test(req.params.id)) throw notFound();
    const b = Target.parse(req.body);
    await run(req, async (c) => {
      const u = await c.query(`SELECT id FROM users WHERE public_id = $1 AND system_role = 'staff'`, [req.params.id]);
      if (u.rowCount === 0) throw notFound();
      await c.query(
        `INSERT INTO employment_terms (user_id, valid_from, monthly_target_min, created_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (user_id, valid_from) DO UPDATE SET monthly_target_min = EXCLUDED.monthly_target_min, created_by = EXCLUDED.created_by`,
        [u.rows[0].id, b.validFrom, b.monthlyTargetMin, req.auth!.actor.userId],
      );
      await audit(c, { actorUserId: req.auth!.actor.userId, action: 'user.target', entityType: 'user', entityId: u.rows[0].id, details: { monthlyTargetMin: b.monthlyTargetMin, validFrom: b.validFrom }, ip: req.ip });
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Objekte und QR-Codes
  app.get('/admin/properties', async (req) => {
    const r = await run(req, (c) => c.query(`SELECT p.public_id, p.name, p.street, p.postal_code, p.city, p.is_active, o.name AS org, o.public_id AS org_pid FROM properties p JOIN organizations o ON o.id = p.organization_id ORDER BY o.name, p.name`));
    return { items: r.rows.map((p) => ({ id: p.public_id.trim(), name: p.name, street: p.street, postalCode: p.postal_code, city: p.city, isActive: p.is_active, organization: p.org, organizationId: p.org_pid.trim() })) };
  });
  app.post('/admin/properties', async (req, reply) => {
    const b = PropertyBody.parse(req.body);
    const id = ulid();
    await run(req, async (c) => {
      const o = await c.query('SELECT id FROM organizations WHERE public_id = $1', [b.organizationId]);
      if (o.rowCount === 0) throw notFound();
      await c.query('INSERT INTO properties (public_id, organization_id, name, street, postal_code, city) VALUES ($1,$2,$3,$4,$5,$6)', [id, o.rows[0].id, b.name, b.street ?? null, b.postalCode ?? null, b.city ?? null]);
      await audit(c, { actorUserId: req.auth!.actor.userId, action: 'property.create', entityType: 'property', ip: req.ip });
    });
    return reply.code(201).send({ id });
  });
  // QR-Code erzeugen oder erneuern. Der Klartext-Token wird einmalig ausgegeben, gespeichert wird nur der Hash. Alte Codes werden ungültig.
  app.post<{ Params: { id: string } }>('/admin/properties/:id/qr', async (req, reply) => {
    if (!PID.test(req.params.id)) throw notFound();
    const token = randomToken(24);
    await run(req, async (c) => {
      const p = await c.query('SELECT id FROM properties WHERE public_id = $1', [req.params.id]);
      if (p.rowCount === 0) throw notFound();
      await c.query(`UPDATE property_qr_codes SET is_active = false, revoked_at = now() WHERE property_id = $1 AND is_active`, [p.rows[0].id]);
      await c.query('INSERT INTO property_qr_codes (property_id, token_hash) VALUES ($1,$2)', [p.rows[0].id, sha256Hex(token)]);
      await audit(c, { actorUserId: req.auth!.actor.userId, action: 'property.qr.rotate', entityType: 'property', entityId: p.rows[0].id, propertyId: p.rows[0].id, ip: req.ip });
    });
    reply.code(201).header('Cache-Control', 'no-store');
    return { url: `${deps.config.PUBLIC_ORIGIN}/m/${token}`, note: 'Diese Adresse wird nur jetzt angezeigt. Der bisherige QR-Code ist ungültig.' };
  });

  // ---------------------------------------------------------------- Kategorien, Leistungskatalog, Routinen, Einstellungen
  app.get('/admin/categories', async (req) => ({ items: (await run(req, (c) => c.query('SELECT * FROM ticket_categories ORDER BY sort_order, label'))).rows.map((x) => ({ key: x.key, label: x.label, hint: x.hint, needsExpertCheck: x.needs_expert_check, publicListed: x.public_listed, sortOrder: x.sort_order, isActive: x.is_active })) }));
  app.put('/admin/categories', async (req) => {
    const b = Category.parse(req.body);
    await run(req, async (c) => {
      await c.query(
        `INSERT INTO ticket_categories (key,label,hint,needs_expert_check,public_listed,sort_order,is_active) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (key) DO UPDATE SET label=EXCLUDED.label, hint=EXCLUDED.hint, needs_expert_check=EXCLUDED.needs_expert_check, public_listed=EXCLUDED.public_listed, sort_order=EXCLUDED.sort_order, is_active=EXCLUDED.is_active`,
        [b.key, b.label, b.hint ?? null, b.needsExpertCheck, b.publicListed, b.sortOrder, b.isActive],
      );
      await audit(c, { actorUserId: req.auth!.actor.userId, action: 'config.category', entityType: 'category', details: { key: b.key }, ip: req.ip });
    });
    return { ok: true };
  });

  app.get('/admin/catalog', async (req) => ({ items: (await run(req, (c) => c.query('SELECT * FROM service_catalog_items ORDER BY sort_order, label'))).rows.map((x) => ({ key: x.key, label: x.label, defaultMinutes: x.default_minutes, isRoutine: x.is_routine, sortOrder: x.sort_order, isActive: x.is_active })) }));
  app.put('/admin/catalog', async (req) => {
    const b = CatalogItem.parse(req.body);
    await run(req, async (c) => {
      await c.query(
        `INSERT INTO service_catalog_items (key,label,default_minutes,is_routine,sort_order,is_active) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (key) DO UPDATE SET label=EXCLUDED.label, default_minutes=EXCLUDED.default_minutes, is_routine=EXCLUDED.is_routine, sort_order=EXCLUDED.sort_order, is_active=EXCLUDED.is_active`,
        [b.key, b.label, b.defaultMinutes, b.isRoutine, b.sortOrder, b.isActive],
      );
      await audit(c, { actorUserId: req.auth!.actor.userId, action: 'config.catalog', entityType: 'catalog', details: { key: b.key, defaultMinutes: b.defaultMinutes }, ip: req.ip });
    });
    return { ok: true };
  });

  app.get('/admin/routines', async (req) => {
    const r = await run(req, (c) => c.query(`SELECT r.id, p.public_id AS property_pid, p.name AS property, ci.key, ci.label, r.weekday, r.is_active, u.display_name AS assignee, u.public_id AS assignee_pid FROM routine_templates r JOIN properties p ON p.id = r.property_id JOIN service_catalog_items ci ON ci.id = r.catalog_item_id LEFT JOIN users u ON u.id = r.assigned_to ORDER BY p.name, r.weekday`));
    return { items: r.rows.map((x) => ({ id: x.id, propertyId: x.property_pid.trim(), property: x.property, catalogItemKey: x.key, label: x.label, weekday: x.weekday, isActive: x.is_active, assignee: x.assignee, assigneeId: x.assignee_pid?.trim() ?? null })) };
  });
  app.post('/admin/routines', async (req, reply) => {
    const b = Routine.parse(req.body);
    await run(req, async (c) => {
      const p = await c.query('SELECT id FROM properties WHERE public_id = $1', [b.propertyId]);
      const ci = await c.query('SELECT id FROM service_catalog_items WHERE key = $1', [b.catalogItemKey]);
      if (p.rowCount === 0 || ci.rowCount === 0) throw notFound();
      let uid: number | null = null;
      if (b.assigneeId) {
        const u = await c.query(`SELECT id FROM users WHERE public_id = $1 AND system_role = 'staff' AND is_active`, [b.assigneeId]);
        if (u.rowCount === 0) throw notFound();
        uid = u.rows[0].id as number;
      }
      await c.query('INSERT INTO routine_templates (property_id, catalog_item_id, weekday, assigned_to, is_active) VALUES ($1,$2,$3,$4,$5)', [p.rows[0].id, ci.rows[0].id, b.weekday, uid, b.isActive]);
      await audit(c, { actorUserId: req.auth!.actor.userId, action: 'config.routine', entityType: 'routine', propertyId: p.rows[0].id, ip: req.ip });
    });
    return reply.code(201).send({ ok: true });
  });

  app.get('/admin/settings', async (req) => ({ items: (await run(req, (c) => c.query('SELECT key, value, note FROM app_settings ORDER BY key'))).rows }));
  app.put<{ Params: { key: string } }>('/admin/settings/:key', async (req) => {
    if (!SETTING_KEYS.has(req.params.key)) throw notFound();
    const b = SettingBody.parse(req.body);
    await run(req, async (c) => {
      await c.query('UPDATE app_settings SET value = $2::jsonb, updated_by = $3, updated_at = now() WHERE key = $1', [req.params.key, JSON.stringify(b.value), req.auth!.actor.userId]);
      await audit(c, { actorUserId: req.auth!.actor.userId, action: 'config.setting', entityType: 'setting', details: { key: req.params.key, value: b.value }, ip: req.ip });
    });
    return { ok: true };
  });
}
