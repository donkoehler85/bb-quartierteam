import type { Pool } from 'pg';
import { randomToken, sha256Bytes } from '../crypto.ts';
import { truncateIp } from '../ip.ts';
import type { Actor, ExternalRole, PropertyGrant, Role } from '../policies.ts';

export const SESSION_MAX_DAYS = 7;
export const SESSION_IDLE_HOURS = 12;

export interface AuthContext {
  actor: Actor;
  sessionId: string;
  userPublicId: string;
  displayName: string;
  mfaEnabled: boolean;
  mfaPassed: boolean;
}

function userAgentClass(ua: string | undefined): string {
  return /Mobile|Android|iPhone|iPad/i.test(ua ?? '') ? 'mobile' : 'desktop';
}

/** Legt eine neue Sitzung an. Das Token geht nur ins Cookie, in der Datenbank liegt nur der Hash. */
export async function createSession(
  pool: Pool,
  userId: number,
  mfaPassed: boolean,
  ip: string | undefined,
  userAgent: string | undefined,
): Promise<string> {
  const token = randomToken(32);
  await pool.query(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at, mfa_passed, ip_truncated, user_agent_class)
     VALUES ($1, $2, now() + make_interval(days => $3), $4, $5, $6)`,
    [userId, sha256Bytes(token), SESSION_MAX_DAYS, mfaPassed, truncateIp(ip), userAgentClass(userAgent)],
  );
  return token;
}

export async function deleteSession(pool: Pool, sessionId: string): Promise<void> {
  await pool.query('DELETE FROM user_sessions WHERE id = $1', [sessionId]);
}

export async function deleteAllSessionsOfUser(pool: Pool, userId: number): Promise<void> {
  await pool.query('DELETE FROM user_sessions WHERE user_id = $1', [userId]);
}

/** Lädt Sitzung, Nutzer und aktive Objektrechte. Abgelaufene oder inaktive Sitzungen liefern null. */
export async function loadSession(pool: Pool, token: string): Promise<AuthContext | null> {
  const s = await pool.query(
    `SELECT s.id AS session_id, s.mfa_passed, s.last_seen_at,
            u.id AS user_id, u.public_id, u.display_name, u.system_role, u.sees_all_properties, u.mfa_enabled
       FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.expires_at > now()
        AND s.last_seen_at > now() - make_interval(hours => $2)
        AND u.is_active`,
    [sha256Bytes(token), SESSION_IDLE_HOURS],
  );
  const row = s.rows[0];
  if (!row) return null;

  // Aktivität höchstens einmal pro Minute schreiben (spart Schreibzugriffe)
  if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
    await pool.query('UPDATE user_sessions SET last_seen_at = now() WHERE id = $1', [row.session_id]);
  }

  const role = row.system_role as Role;
  const staffProperties = new Set<number>();
  const grants = new Map<number, PropertyGrant>();

  if (role === 'staff') {
    const a = await pool.query('SELECT property_id FROM staff_property_assignments WHERE user_id = $1', [row.user_id]);
    for (const r of a.rows) staffProperties.add(r.property_id as number);
  }
  if (role === 'external') {
    const g = await pool.query(
      `SELECT property_id, role, can_see_photos, can_see_times
         FROM user_property_roles
        WHERE user_id = $1 AND revoked_at IS NULL AND (valid_until IS NULL OR valid_until >= current_date)`,
      [row.user_id],
    );
    for (const r of g.rows) {
      grants.set(r.property_id as number, {
        role: r.role as ExternalRole,
        canSeePhotos: r.can_see_photos as boolean,
        canSeeTimes: r.can_see_times as boolean,
      });
    }
  }

  return {
    actor: {
      userId: row.user_id as number,
      role,
      staffAllProperties: role === 'staff' && (row.sees_all_properties as boolean),
      staffProperties,
      grants,
    },
    sessionId: row.session_id as string,
    userPublicId: (row.public_id as string).trim(),
    displayName: row.display_name as string,
    mfaEnabled: row.mfa_enabled as boolean,
    mfaPassed: row.mfa_passed as boolean,
  };
}
