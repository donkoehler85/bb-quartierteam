import type { FastifyInstance } from 'fastify';
import type { Deps } from '../deps.ts';
import { requireAuth } from '../auth/guard.ts';
import { withActor } from '../db.ts';
import { forbidden } from '../errors.ts';

/** Lesezugriff für die App: Kategorien (alle) und Leistungskatalog mit Vorgabezeiten (nur intern). Gepflegt wird beides unter /admin. */
export async function catalogRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool } = deps;
  app.addHook('preHandler', requireAuth);

  app.get('/ticket-categories', async (req, reply) => {
    const a = req.auth!;
    const r = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) =>
      c.query('SELECT key, label, hint, needs_expert_check, public_listed FROM ticket_categories WHERE is_active ORDER BY sort_order, label'),
    );
    reply.header('Cache-Control', 'private, max-age=60');
    return { items: r.rows.map((x) => ({ key: x.key, label: x.label, hint: x.hint, needsExpertCheck: x.needs_expert_check, publicListed: x.public_listed })) };
  });

  app.get('/service-catalog', async (req, reply) => {
    const a = req.auth!;
    if (a.actor.role === 'external') throw forbidden();
    const r = await withActor(pool, { userId: a.actor.userId, role: a.actor.role }, (c) =>
      c.query('SELECT key, label, default_minutes, is_routine FROM service_catalog_items WHERE is_active ORDER BY sort_order, label'),
    );
    reply.header('Cache-Control', 'private, max-age=60');
    return { items: r.rows.map((x) => ({ key: x.key, label: x.label, defaultMinutes: x.default_minutes, isRoutine: x.is_routine })) };
  });
}
