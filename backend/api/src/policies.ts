// Zentrale Rechteprüfung (V2-Dokument, Berechtigungsmatrix). Reine Logik ohne Abhängigkeiten.
// Läuft IMMER im Backend. Die Datenbank erzwingt zusätzlich Row-Level Security (siehe Migration).
// Rechte auf Objekte außerhalb des Zugriffsbereichs führen in den Routen zu 404, fehlende Aktionsrechte zu 403.

export type Role = 'admin' | 'staff' | 'external';
export type ExternalRole = 'verwalter' | 'eigentuemer' | 'beirat';
export type ReleaseState = 'internal' | 'review' | 'released' | 'blocked';

export interface PropertyGrant {
  role: ExternalRole;
  canSeePhotos: boolean;
  canSeeTimes: boolean;
}

export interface Actor {
  userId: number;
  role: Role;
  staffAllProperties: boolean;
  staffProperties: ReadonlySet<number>;
  /** Nur aktive Rechte (nicht widerrufen, nicht abgelaufen). Das stellt der Lader sicher. */
  grants: ReadonlyMap<number, PropertyGrant>;
}

export type Action =
  | 'ticket:read'
  | 'ticket:read-raw' // Rohtext, Titel, interne Notizen
  | 'ticket:create'
  | 'ticket:update'
  | 'ticket:transition'
  | 'ticket:read-contact'
  | 'task:read'
  | 'task:write'
  | 'servicelog:read'
  | 'servicelog:create'
  | 'servicelog:correct'
  | 'servicelog:propose-release'
  | 'servicelog:release'
  | 'time:read'
  | 'time:read-worker-names'
  | 'billing:set'
  | 'attachment:read'
  | 'attachment:upload'
  | 'attachment:release'
  | 'export:property'
  | 'export:tenant'
  | 'admin:manage'
  | 'audit:read';

export interface Resource {
  propertyId?: number;
  externalVisible?: boolean;
  releaseState?: ReleaseState;
  /** Eintrag stammt vom Akteur selbst (Korrektur eigener Erfassung, eigener Name bei Zeiten). */
  ownRecord?: boolean;
}

export function canAccessProperty(actor: Actor, propertyId: number | undefined): boolean {
  if (propertyId === undefined) return false;
  switch (actor.role) {
    case 'admin':
      return true;
    case 'staff':
      return actor.staffAllProperties || actor.staffProperties.has(propertyId);
    case 'external':
      return actor.grants.has(propertyId);
    default:
      return false;
  }
}

const ADMIN_ONLY: ReadonlySet<Action> = new Set([
  'servicelog:release',
  'attachment:release',
  'billing:set',
  'export:tenant',
  'admin:manage',
  'audit:read',
]);

const STAFF_ACTIONS: ReadonlySet<Action> = new Set([
  'ticket:read',
  'ticket:read-raw',
  'ticket:create',
  'ticket:update',
  'ticket:transition',
  'ticket:read-contact',
  'task:read',
  'task:write',
  'servicelog:read',
  'servicelog:create',
  'servicelog:propose-release',
  'time:read',
  'attachment:read',
  'attachment:upload',
]);

export function can(actor: Actor, action: Action, resource: Resource = {}): boolean {
  if (ADMIN_ONLY.has(action)) return actor.role === 'admin';

  // Alle weiteren Aktionen sind objektbezogen.
  if (!canAccessProperty(actor, resource.propertyId)) return false;
  const grant = resource.propertyId !== undefined ? actor.grants.get(resource.propertyId) : undefined;

  if (actor.role === 'admin') return true;

  if (actor.role === 'staff') {
    if (STAFF_ACTIONS.has(action)) return true;
    // Eigene Erfassungen korrigieren, eigene Namen bei Zeiten sehen
    if (action === 'servicelog:correct' || action === 'time:read-worker-names') return resource.ownRecord === true;
    return false;
  }

  // Extern (Verwalter, Eigentümer, Beirat): nur freigegebene Informationen
  if (!grant) return false;
  switch (action) {
    case 'ticket:read':
    case 'task:read':
      return resource.externalVisible === true;
    case 'servicelog:read':
      return resource.releaseState === 'released';
    case 'time:read':
      return resource.releaseState === 'released' && grant.canSeeTimes;
    case 'attachment:read':
      return resource.releaseState === 'released' && grant.canSeePhotos;
    case 'export:property':
      return grant.role === 'verwalter'; // nur freigegebene Daten, wird in der Abfrage erzwungen
    default:
      return false; // Rohtext, Kontakte, Namen, Schreibrechte: nie extern
  }
}
