import type { FastifyRequest } from 'fastify';
import { AppError, forbidden, notFound, unauthenticated } from '../errors.ts';
import { can, canAccessProperty } from '../policies.ts';
import type { Action, Resource } from '../policies.ts';
import type { AuthContext } from './sessions.ts';

/** Nur Sitzung nötig (z. B. MFA-Bestätigung, /me). */
export async function requireSession(req: FastifyRequest): Promise<void> {
  if (!req.auth) throw unauthenticated();
}

/**
 * Standard für alle geschützten Routen: Sitzung vorhanden UND zweiter Faktor erfüllt.
 * Admins müssen immer MFA haben (in der Datenbank per Constraint erzwungen).
 */
export async function requireAuth(req: FastifyRequest): Promise<void> {
  await requireSession(req);
  const a = req.auth as AuthContext;
  if ((a.mfaEnabled || a.actor.role === 'admin') && !a.mfaPassed) {
    throw new AppError(401, 'mfa_required', 'Zweiter Faktor erforderlich');
  }
}

/**
 * Prüft eine Aktion auf einem Objekt.
 * - Objekt außerhalb des Zugriffsbereichs: 404 (verrät nicht, dass es existiert)
 * - Objekt sichtbar, Aktion nicht erlaubt: 403
 */
export function authorize(auth: AuthContext, action: Action, resource: Resource): void {
  if (!canAccessProperty(auth.actor, resource.propertyId)) throw notFound();
  if (!can(auth.actor, action, resource)) throw forbidden();
}

/** Nur Administration (Konfiguration, Nutzerverwaltung, Arbeitszeitkonten aller). Zusätzlich sichert die Datenbank per RLS ab. */
export async function requireAdmin(req: FastifyRequest): Promise<void> {
  await requireAuth(req);
  if ((req.auth as AuthContext).actor.role !== 'admin') throw forbidden();
}
