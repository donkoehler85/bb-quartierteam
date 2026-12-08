import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.ts';
import { cookieNames } from '../config.ts';
import { decryptField, randomToken } from '../crypto.ts';
import type { Deps } from '../deps.ts';
import { AppError, unauthenticated } from '../errors.ts';
import { createWindowLimiter } from '../limiter.ts';
import { verifyTotp } from '../totp.ts';
import { requireAuth, requireSession } from '../auth/guard.ts';
import { verifyPassword, verifyDummy } from '../auth/passwords.ts';
import { createSession, deleteSession, SESSION_MAX_DAYS } from '../auth/sessions.ts';

const Login = z.object({ email: z.string().email().max(190), password: z.string().min(1).max(200) }).strict();
const Mfa = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export async function authRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config } = deps;
  const names = cookieNames(config);
  const secure = config.NODE_ENV === 'production';
  const loginByIp = createWindowLimiter(10, 15 * 60_000);
  const mfaBySession = createWindowLimiter(5, 5 * 60_000);
  setInterval(() => (loginByIp.sweep(), mfaBySession.sweep()), 10 * 60_000).unref();

  const maxAge = SESSION_MAX_DAYS * 86_400;

  app.post('/auth/login', async (req, reply) => {
    if (!loginByIp.hit(req.ip)) {
      reply.header('Retry-After', '900');
      throw new AppError(429, 'rate_limited', 'Zu viele Versuche. Bitte später erneut versuchen.');
    }
    const body = Login.parse(req.body);
    const generic = () => new AppError(401, 'unauthenticated', 'E-Mail oder Passwort falsch');

    const r = await pool.query(
      `SELECT id, password_hash, mfa_enabled, is_active, failed_logins, locked_until
         FROM users WHERE lower(email) = lower($1)`,
      [body.email],
    );
    const u = r.rows[0];
    if (!u || !u.is_active) {
      await verifyDummy(body.password);
      throw generic();
    }
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      await verifyDummy(body.password);
      throw generic(); // gleiche Antwort wie bei falschem Passwort
    }

    const ok = await verifyPassword(u.password_hash as string, body.password);
    if (!ok) {
      const failed = (u.failed_logins as number) + 1;
      await pool.query(
        `UPDATE users SET failed_logins = $2, locked_until = CASE WHEN $2 >= $3 THEN now() + make_interval(mins => $4) ELSE locked_until END
          WHERE id = $1`,
        [u.id, failed, MAX_FAILED, LOCK_MINUTES],
      );
      await audit(pool, { actorUserId: u.id, action: 'auth.login.failed', entityType: 'user', entityId: u.id, ip: req.ip });
      throw generic();
    }

    await pool.query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [u.id]);
    const token = await createSession(pool, u.id as number, !u.mfa_enabled, req.ip, req.headers['user-agent']);
    await audit(pool, { actorUserId: u.id, action: 'auth.login', entityType: 'user', entityId: u.id, ip: req.ip });

    reply.setCookie(names.session, token, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge });
    reply.setCookie(names.csrf, randomToken(24), { httpOnly: false, secure, sameSite: 'lax', path: '/', maxAge });
    return { mfaRequired: Boolean(u.mfa_enabled) };
  });

  app.post('/auth/mfa/verify', { preHandler: requireSession }, async (req) => {
    const auth = req.auth!;
    if (!mfaBySession.hit(auth.sessionId)) throw new AppError(429, 'rate_limited', 'Zu viele Versuche');
    const body = Mfa.parse(req.body);

    const r = await pool.query('SELECT mfa_secret_enc FROM users WHERE id = $1 AND mfa_enabled', [auth.actor.userId]);
    const enc = r.rows[0]?.mfa_secret_enc as Buffer | undefined;
    if (!enc) throw new AppError(409, 'business_rule', 'MFA ist für dieses Konto nicht eingerichtet');

    const secret = decryptField(deps.fieldKeys, enc);
    if (!verifyTotp(secret, body.code)) {
      await audit(pool, { actorUserId: auth.actor.userId, action: 'auth.mfa.failed', entityType: 'user', entityId: auth.actor.userId, ip: req.ip });
      throw new AppError(401, 'unauthenticated', 'Code ungültig');
    }
    await pool.query('UPDATE user_sessions SET mfa_passed = true WHERE id = $1', [auth.sessionId]);
    return { ok: true };
  });

  app.post('/auth/logout', { preHandler: requireSession }, async (req, reply) => {
    await deleteSession(pool, req.auth!.sessionId);
    reply.clearCookie(names.session, { path: '/' });
    reply.clearCookie(names.csrf, { path: '/' });
    return { ok: true };
  });

  app.get('/me', { preHandler: requireAuth }, async (req) => {
    const a = req.auth;
    if (!a) throw unauthenticated();
    return {
      id: a.userPublicId,
      displayName: a.displayName,
      role: a.actor.role,
      mfaEnabled: a.mfaEnabled,
    };
  });
}
