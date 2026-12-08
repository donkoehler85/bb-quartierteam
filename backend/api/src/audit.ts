import type { Queryable } from './db.ts';
import { truncateIp } from './ip.ts';

export interface AuditEntry {
  actorUserId: number | null;
  action: string; // z. B. auth.login, ticket.contact.read, ticket.release
  entityType: string;
  entityId?: number | null;
  propertyId?: number | null;
  organizationId?: number | null;
  /** Keine Ticketinhalte, keine Schlüssel, keine Kontaktdaten. */
  details?: Record<string, unknown>;
  ip?: string;
}

export async function audit(db: Queryable, e: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, property_id, organization_id, details, ip_truncated)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      e.actorUserId,
      e.action,
      e.entityType,
      e.entityId ?? null,
      e.propertyId ?? null,
      e.organizationId ?? null,
      e.details ? JSON.stringify(e.details) : null,
      truncateIp(e.ip),
    ],
  );
}
