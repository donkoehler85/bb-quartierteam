import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { cookieNames } from './config.ts';
import type { Deps } from './deps.ts';
import { AppError, toProblem } from './errors.ts';
import { safeEqual } from './crypto.ts';
import { loadSession } from './auth/sessions.ts';
import { authRoutes } from './routes/auth.ts';
import { publicRoutes } from './routes/public.ts';
import { ticketRoutes } from './routes/tickets.ts';
import { dashboardRoutes } from './routes/dashboard.ts';
import { serviceLogRoutes } from './routes/service-logs.ts';
import { taskRoutes } from './routes/tasks.ts';
import { attachmentRoutes } from './routes/attachments.ts';
import { catalogRoutes } from './routes/catalog.ts';
import { staffRoutes } from './routes/staff.ts';
import { adminRoutes } from './routes/admin.ts';
import { whatsappRoutes } from './routes/whatsapp.ts';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function buildApp(deps: Deps): Promise<FastifyInstance> {
  const { config, pool } = deps;
  const names = cookieNames(config);

  const app = Fastify({
    // Keine Request-Bodys, keine Query-Werte in Logs (Datensparsamkeit, V2-Dokument D.7)
    logger: {
      level: config.NODE_ENV === 'test' ? 'silent' : 'info',
      serializers: {
        req: (r) => ({ method: r.method, path: String(r.url ?? '').split('?')[0], id: r.id }),
        res: (r) => ({ statusCode: r.statusCode }),
      },
    },
    bodyLimit: 64 * 1024, // JSON-Bodys klein halten. Foto-Uploads laufen über einen eigenen Multipart-Pfad.
    trustProxy: true, // hinter Caddy. In Produktion auf die Proxy-Adresse einschränken.
  });

  await app.register(helmet, {
    // Reine API: keine Skripte, keine Einbettung
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    hsts: { maxAge: 31_536_000, includeSubDomains: false },
  });
  await app.register(cookie);

  app.decorateRequest('auth', null);

  // Sitzung laden
  app.addHook('onRequest', async (req) => {
    req.auth = null;
    const token = req.cookies?.[names.session];
    if (token) req.auth = await loadSession(pool, token);
  });

  // CSRF: Origin muss passen, bei angemeldeten Schreibzugriffen zusätzlich Double-Submit-Token
  app.addHook('preValidation', async (req) => {
    if (!UNSAFE.has(req.method)) return;
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== config.PUBLIC_ORIGIN) {
      throw new AppError(403, 'forbidden', 'Herkunft nicht erlaubt');
    }
    const path = req.url.split('?')[0];
    if (req.auth && path !== '/api/v1/auth/login') {
      const header = req.headers['x-csrf-token'];
      const cookieVal = req.cookies?.[names.csrf];
      if (typeof header !== 'string' || !cookieVal || !safeEqual(header, cookieVal)) {
        throw new AppError(403, 'forbidden', 'CSRF-Prüfung fehlgeschlagen');
      }
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.status).type('application/problem+json').send(toProblem(err));
    }
    if (err instanceof ZodError) {
      const e = new AppError(400, 'validation_failed', 'Eingabe ungültig', {
        errors: err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
      return reply.code(400).type('application/problem+json').send(toProblem(e));
    }
    const fe = err as { statusCode?: number; code?: string };
    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      const e = new AppError(fe.statusCode, 'validation_failed', 'Ungültige Anfrage');
      return reply.code(fe.statusCode).type('application/problem+json').send(toProblem(e));
    }
    req.log.error({ err: { name: (err as Error).name, code: fe.code } }, 'unhandled'); // ohne Nachricht: kann Daten enthalten
    return reply.code(500).type('application/problem+json').send(toProblem(new AppError(500, 'internal_error', 'Interner Fehler')));
  });

  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).type('application/problem+json').send(toProblem(new AppError(404, 'not_found', 'Nicht gefunden'))),
  );

  app.get('/health', async () => ({ ok: true })); // für den externen Uptime-Check, ohne Daten

  await app.register(
    async (v1) => {
      // Jedes Modul in eigenem Kontext: sein requireAuth-Hook darf nicht auf andere Module durchschlagen.
      await v1.register((i) => authRoutes(i, deps));
      await v1.register((i) => publicRoutes(i, deps));
      await v1.register((i) => ticketRoutes(i, deps));
      await v1.register((i) => taskRoutes(i, deps));
      await v1.register((i) => serviceLogRoutes(i, deps));
      await v1.register((i) => dashboardRoutes(i, deps));
      await v1.register((i) => attachmentRoutes(i, deps));
      await v1.register((i) => catalogRoutes(i, deps));
      await v1.register((i) => staffRoutes(i, deps));
      await v1.register((i) => adminRoutes(i, deps));
      await v1.register((i) => whatsappRoutes(i, deps));
      // Folgt: öffentlicher Foto-Upload, Benachrichtigungen, WhatsApp-Worker
    },
    { prefix: '/api/v1' },
  );

  return app;
}
