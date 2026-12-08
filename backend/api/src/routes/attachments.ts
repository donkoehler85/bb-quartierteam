import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.ts';
import { authorize, requireAuth } from '../auth/guard.ts';
import type { Deps } from '../deps.ts';
import { withActor } from '../db.ts';
import { AppError, notFound } from '../errors.ts';
import { ulid } from '../ids.ts';
import { ImageError, MAX_UPLOAD_BYTES, processImage } from '../images.ts';
import { localStorageDir, newKey } from '../storage.ts';

const PID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const MAX_PER_PARENT = 10;
const Upload = z.object({ parent: z.enum(['ticket', 'task', 'service_log']), id: z.string().regex(PID) }).strict();
const Review = z.object({ state: z.enum(['internal', 'review', 'released', 'blocked']), containsPersons: z.boolean().optional() }).strict();
const PARENT_TABLE = { ticket: ['tickets', 'ticket_id'], task: ['tasks', 'task_id'], service_log: ['service_logs', 'service_log_id'] } as const;

export async function attachmentRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config } = deps;
  const storage = localStorageDir(config.STORAGE_DIR);
  app.addHook('preHandler', requireAuth);

  // Rohe Bilddaten statt multipart: keine Zusatzabhängigkeit, Größe wird hart begrenzt.
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES }, (_req, body, done) => done(null, body));

  // ---------------------------------------------------------------- Upload
  app.post('/attachments', { bodyLimit: MAX_UPLOAD_BYTES }, async (req, reply) => {
    const a = req.auth!;
    const q = Upload.parse(req.query);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new AppError(400, 'validation_failed', 'Kein Bild übermittelt');

    let img;
    try {
      img = await processImage(req.body);
    } catch (e) {
      if (e instanceof ImageError) throw new AppError(e.code === 'too_large' ? 413 : 422, e.code, e.message);
      throw e;
    }

    const [table, col] = PARENT_TABLE[q.parent];
    const fullKey = newKey('full');
    const thumbKey = newKey('thumb');
    const pub = ulid();
    let stored = false;
    try {
      const out = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
        const p = await c.query(`SELECT id, property_id FROM ${table} WHERE public_id = $1`, [q.id]);
        if (p.rowCount === 0) throw notFound(); // RLS: Unsichtbares gibt es nicht
        const { id: parentId, property_id: propertyId } = p.rows[0];
        authorize(a, 'attachment:upload', { propertyId });
        const n = await c.query(`SELECT count(*)::int AS n FROM attachments WHERE ${col} = $1 AND property_id = $2 AND deleted_at IS NULL`, [parentId, propertyId]);
        if (n.rows[0].n >= MAX_PER_PARENT) throw new AppError(422, 'limit_reached', `Höchstens ${MAX_PER_PARENT} Fotos je Eintrag.`);

        await storage.put(fullKey, img.full);
        await storage.put(thumbKey, img.thumb);
        stored = true;
        const r = await c.query(
          `INSERT INTO attachments (public_id, property_id, ${col}, storage_key, thumb_key, mime_type, size_bytes, sha256, processing_state, width_px, height_px, uploaded_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ready',$9,$10,$11) RETURNING id`,
          [pub, propertyId, parentId, fullKey, thumbKey, img.mime, img.full.length, img.sha256, img.width, img.height, a.actor.userId],
        );
        await audit(c, { actorUserId: a.actor.userId, action: 'attachment.upload', entityType: 'attachment', entityId: r.rows[0].id, propertyId, ip: req.ip });
        return { id: pub, width: img.width, height: img.height, sizeBytes: img.full.length };
      });
      reply.code(201);
      return out;
    } catch (e) {
      if (stored) await Promise.allSettled([storage.remove(fullKey), storage.remove(thumbKey)]); // keine verwaisten Dateien
      throw e;
    }
  });

  // ---------------------------------------------------------------- Datei ausliefern (immer mit Rechteprüfung)
  app.get<{ Params: { id: string }; Querystring: { variant?: string } }>('/attachments/:id/file', async (req, reply) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const variant = req.query.variant === 'full' ? 'full' : 'thumb';
    const r = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) =>
      c.query('SELECT property_id, storage_key, thumb_key, release_state FROM attachments WHERE public_id = $1 AND processing_state = $2', [req.params.id, 'ready']),
    );
    if (r.rowCount === 0) throw notFound();
    const row = r.rows[0];
    authorize(a, 'attachment:read', { propertyId: row.property_id, releaseState: row.release_state });
    const data = await storage.get(variant === 'full' ? row.storage_key : row.thumb_key);
    return reply
      .header('Content-Type', 'image/webp')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store') // freigegebene Bilder dürfen nicht im gemeinsamen Cache landen
      .header('Content-Disposition', 'inline')
      .send(data);
  });

  // ---------------------------------------------------------------- Freigabe (Freigeben nur Admin)
  app.post<{ Params: { id: string } }>('/attachments/:id/review', async (req) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    const b = Review.parse(req.body);
    return withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const cur = await c.query('SELECT id, property_id, release_state FROM attachments WHERE public_id = $1 FOR UPDATE', [req.params.id]);
      if (cur.rowCount === 0) throw notFound();
      const att = cur.rows[0];
      authorize(a, b.state === 'released' ? 'attachment:release' : 'attachment:upload', { propertyId: att.property_id });
      if (a.actor.role !== 'admin' && att.release_state === 'released') throw new AppError(403, 'forbidden', 'Freigegebene Fotos ändert nur die Administration.');
      const rel = b.state === 'released';
      await c.query(
        `UPDATE attachments SET release_state = $2, contains_persons_flag = COALESCE($3, contains_persons_flag),
                released_by = $4, released_at = CASE WHEN $5 THEN now() END WHERE id = $1`,
        [att.id, b.state, b.containsPersons ?? null, rel ? a.actor.userId : null, rel],
      );
      await audit(c, { actorUserId: a.actor.userId, action: 'attachment.review', entityType: 'attachment', entityId: att.id, propertyId: att.property_id, details: { from: att.release_state, to: b.state }, ip: req.ip });
      return { state: b.state };
    });
  });

  // ---------------------------------------------------------------- Löschen (weich; Datei räumt der Aufbewahrungsjob)
  app.delete<{ Params: { id: string } }>('/attachments/:id', async (req, reply) => {
    const a = req.auth!;
    if (!PID.test(req.params.id)) throw notFound();
    await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, async (c) => {
      const cur = await c.query('SELECT id, property_id, uploaded_by, release_state FROM attachments WHERE public_id = $1 FOR UPDATE', [req.params.id]);
      if (cur.rowCount === 0) throw notFound();
      const att = cur.rows[0];
      authorize(a, 'attachment:upload', { propertyId: att.property_id });
      const own = Number(att.uploaded_by) === Number(a.actor.userId);
      if (a.actor.role !== 'admin' && (!own || att.release_state === 'released')) throw new AppError(403, 'forbidden', 'Nicht erlaubt');
      await c.query('UPDATE attachments SET deleted_at = now() WHERE id = $1', [att.id]);
      await audit(c, { actorUserId: a.actor.userId, action: 'attachment.delete', entityType: 'attachment', entityId: att.id, propertyId: att.property_id, ip: req.ip });
    });
    return reply.code(204).send();
  });
}
