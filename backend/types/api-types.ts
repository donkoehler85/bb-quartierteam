// TypeScript-Typen der API (Stand V3). Spiegel von openapi/openapi.yaml, für das Frontend (React) und Tests.
// Alle Kennungen sind 26-stellige öffentliche IDs, nie fortlaufende Nummern.

export type Id = string;
export type IsoDate = string; // YYYY-MM-DD
export type IsoDateTime = string;

/** Vereinfachter Ablauf: Eine Meldung erzeugt automatisch eine Aufgabe. Zwei Ausgänge. */
export type WorkStatus = 'offen' | 'erledigt' | 'nicht_moeglich';

export type Role = 'admin' | 'staff' | 'verwalter' | 'eigentuemer' | 'beirat';
export type ProblemCode =
  | 'validation_failed' | 'unauthorized' | 'forbidden' | 'not_found' | 'version_conflict' | 'invalid_transition'
  | 'reason_required' | 'photo_required' | 'business_rule' | 'rate_limited' | 'precondition_required'
  | 'too_large' | 'unsupported_type' | 'corrupt' | 'limit_reached' | 'internal_error';

export interface Problem { status: number; code: ProblemCode; title: string; errors?: { field: string; message: string }[] }

// ---------------------------------------------------------------- Bewohner (öffentlich, QR-Code)
export interface Category { key: string; label: string; hint: string | null; needsExpertCheck: boolean }
export interface QrInfo { propertyName: string; areas: string[]; categories: Category[] }

/** Bewusst ohne Freitext des Meldenden, ohne Namen, ohne Uhrzeit. */
export interface PublicIssue {
  category: string; area: string | null; status: WorkStatus; summary: string | null; reportedOn: IsoDate; closedOn: IsoDate | null;
}
export interface PublicIssueList { scope: 'open' | 'history'; items: PublicIssue[] }

export interface PublicTicketCreate {
  qrToken: string; category: string; title: string; description: string; areaLabel?: string;
  contact?: { name?: string; email?: string; phone?: string; unit?: string }; // freiwillig
  clientRequestId: string; consentVersion: string; website?: ''; // Honeypot
}
export interface PublicTicketCreated { ticketRef: string; statusKey: string; notice: string }
export interface PublicStatus { status: WorkStatus; summary: string | null; category: string; createdAt: IsoDateTime; updatedAt: IsoDateTime }

// ---------------------------------------------------------------- Quartiermeister
export interface Task {
  id: Id; propertyId: Id; propertyName: string; title: string; status: WorkStatus; dueDate: IsoDate | null;
  taskType: 'einmalig' | 'routine'; rowVersion: number;
  // nur intern:
  description?: string | null; ticketId?: Id | null; assignee?: string | null; externalVisible?: boolean; outcomeComment?: string | null;
}
export interface TaskPage { items: Task[]; nextCursor: string | null }
export interface TaskCreate { propertyId: Id; ticketId?: Id; title: string; description?: string; taskType?: 'einmalig' | 'routine'; assigneeId?: Id; dueDate?: IsoDate }
export interface TaskPatch { title?: string; description?: string | null; assigneeId?: Id | null; dueDate?: IsoDate | null; externalVisible?: boolean }
export interface TaskComplete { serviceLogId: Id; comment?: string }
export interface TaskNotPossible { comment: string } // Pflicht, mindestens 3 Zeichen

export interface CatalogItem { key: string; label: string; defaultMinutes: number; group: string | null }
export interface ServiceLogFromCatalog { propertyId: Id; taskId?: Id; catalogItemKey: string; performedOn?: IsoDate; durationMin?: number; note?: string }

export type ReleaseState = 'internal' | 'proposed' | 'released';
export type BillingStatus = 'nicht_bewertet' | 'abrechenbar' | 'nicht_abrechenbar' | 'pauschal';

export interface ServiceLogRow {
  id: Id; propertyId: Id; propertyName: string; performedOn: IsoDate; activity: string;
  durationMin: number | null; // null, wenn Zeiten für die Rolle nicht freigeschaltet sind
  photos: { id: Id; thumbUrl: string; fullUrl: string }[];
  // nur intern:
  releaseState?: ReleaseState; billingStatus?: BillingStatus; workerName?: string | null;
}

// ---------------------------------------------------------------- Abwesenheit und Arbeitszeitkonto
export type AbsenceKind = 'urlaub' | 'krank';
export interface AbsenceCreate { kind: AbsenceKind; from: IsoDate; to: IsoDate; note?: string /* nur Urlaub */; userId?: Id /* nur Administration */ }

export type Light = 'gruen' | 'gelb' | 'rot';
export type DeadlineState = 'keine' | 'ok' | 'bald' | 'ueberfaellig';
export interface MonthResult { month: string; targetMin: number; workedMin: number; absenceCreditMin: number; adjustmentMin: number; diffMin: number; closed: boolean }
export interface TimeAccount {
  months: MonthResult[];
  balanceMin: number; light: Light; overBy: number; message: string;
  oldestOpen: { month: string; minutes: number } | null;
  deadline: { date: IsoDate; daysLeft: number; state: DeadlineState } | null;
  provisionalCurrentMin: number | null;
}

// ---------------------------------------------------------------- Administration
export interface UserCreate {
  email: string; displayName: string; role: Exclude<Role, 'admin'>; organizationId?: Id; propertyIds?: Id[];
  canSeePhotos?: boolean; canSeeTimes?: boolean; seesAllProperties?: boolean; monthlyTargetMin?: number; validFrom?: IsoDate;
}
export interface AdminSettings {
  account_cap_plus_min: number; account_cap_minus_min: number; account_warn_ratio: number;
  account_balance_months: number; account_deadline_warn_days: number; absence_credits_target: boolean;
  staff_backdate_days: number; staff_correction_days: number;
}
