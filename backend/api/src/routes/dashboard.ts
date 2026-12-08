import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth/guard.ts';
import type { Deps } from '../deps.ts';
import { withActor } from '../db.ts';
import { AppError } from '../errors.ts';
import { listQuery, propertiesQuery, summaryQuery } from '../queries/dashboard.ts';
import { STATUSES } from '../transitions.ts';

const PID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const Query = z
  .object({
    property: z.string().regex(PID).optional(),
    from: z.string().regex(DATE).optional(),
    to: z.string().regex(DATE).optional(),
    status: z.enum(STATUSES).optional(),
    cursor: z.string().max(60).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

function decodeCursor(c: string): { date: string; id: number } {
  const [date, id] = Buffer.from(c, 'base64url').toString().split('|');
  const n = Number(id);
  if (!date || !DATE.test(date) || !Number.isInteger(n)) throw new AppError(400, 'validation_failed', 'Ungültiger Cursor');
  return { date, id: n };
}
const encodeCursor = (date: string, id: number) => Buffer.from(`${date}|${id}`).toString('base64url');

const fileUrl = (pid: string, variant: 'thumb' | 'full') => `/api/v1/attachments/${pid.trim()}/file?variant=${variant}`;

export async function dashboardRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool } = deps;
  app.addHook('preHandler', requireAuth);

  app.get('/dashboard/properties', async (req, reply) => {
    const a = req.auth!;
    const rows = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) => c.query(propertiesQuery));
    reply.header('Cache-Control', 'private, no-store');
    return rows.rows.map((r) => ({ id: String(r.public_id).trim(), name: r.name as string }));
  });

  app.get('/dashboard/service-logs', async (req, reply) => {
    const a = req.auth!;
    const q = Query.parse(req.query);
    const internal = a.actor.role !== 'external';
    const built = listQuery(q, internal, q.cursor ? decodeCursor(q.cursor) : null, q.limit);
    const res = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) => c.query(built.sql, built.args));

    const hasMore = res.rows.length > q.limit;
    const rows = res.rows.slice(0, q.limit);
    reply.header('Cache-Control', 'private, no-store');
    return {
      items: rows.map((r) => ({
        id: String(r.public_id).trim(),
        performedOn: r.performed_on as string,
        propertyId: String(r.property_pid).trim(),
        propertyName: r.property_name as string,
        activity: r.activity as string,
        status: r.status as string,
        // null = Zeiten für diese Rolle nicht sichtbar (z. B. Beirat ohne can_see_times)
        durationMin: (r.minutes ?? null) as number | null,
        photos: (r.photos as string[]).map((pid, i) => ({
          id: pid.trim(),
          thumbUrl: fileUrl(pid, 'thumb'),
          fullUrl: fileUrl(pid, 'full'),
          alt: `Foto ${i + 1} zu: ${r.activity as string}`,
        })),
        // Nur interne Antworten enthalten diese Felder. Extern fehlen sie komplett.
        ...(internal ? { billingStatus: (r.billing_state ?? 'nicht_bewertet') as string, workerName: (r.worker_names ?? null) as string | null } : {}),
      })),
      nextCursor: hasMore ? encodeCursor(rows[rows.length - 1].performed_on, rows[rows.length - 1].id) : null,
    };
  });

  app.get('/dashboard/summary', async (req, reply) => {
    const a = req.auth!;
    const q = Query.omit({ cursor: true, limit: true }).parse(req.query);
    const internal = a.actor.role !== 'external';
    const built = summaryQuery(q, internal);
    const res = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) => c.query(built.sql, built.args));
    const r = res.rows[0];
    reply.header('Cache-Control', 'private, no-store');
    return { count: r.cnt as number, recordedMinutes: r.recorded as number, ...(internal ? { billableMinutes: r.billable as number } : {}) };
  });
}
