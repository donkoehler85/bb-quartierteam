// Statusablauf V3: bewusst auf das Nötigste reduziert. Gilt für Aufgabe und zugehörige Meldung (Ticket folgt der Aufgabe per Datenbank-Trigger).
//
//   offen ──(Erledigt, mit Foto-Leistung)──▶ erledigt
//   offen ──(Nicht möglich, Kommentar Pflicht)──▶ nicht_moeglich
//   erledigt / nicht_moeglich ──(Wiedereröffnen, Grund Pflicht)──▶ offen
//
// Reine Logik ohne Abhängigkeiten, daher direkt testbar.

export const STATUSES = ['offen', 'erledigt', 'nicht_moeglich'] as const;
export type Status = (typeof STATUSES)[number];

/** Alte Namen aus V1/V2 bleiben als Aliase für ältere Clients lesbar. */
export const TASK_STATUSES = STATUSES;
export type TaskStatus = Status;
export const TICKET_STATUSES = STATUSES;
export type TicketStatus = Status;

export type TransitionResult =
  | { ok: true }
  | { ok: false; code: 'invalid_transition' | 'business_rule'; message: string };

const ALLOWED: Record<Status, readonly Status[]> = {
  offen: ['erledigt', 'nicht_moeglich'],
  erledigt: ['offen'],
  nicht_moeglich: ['offen'],
};

export function allowedNext(from: Status): readonly Status[] {
  return ALLOWED[from];
}

/** Ein Kommentar ist Pflicht bei "Nicht möglich" und bei jedem Wiedereröffnen. Bei "Erledigt" ist er freiwillig. */
export function commentRequired(from: Status, to: Status): boolean {
  return to === 'nicht_moeglich' || (from !== 'offen' && to === 'offen');
}

export function checkTransition(from: Status, to: Status, comment?: string | null): TransitionResult {
  if (!ALLOWED[from].includes(to)) {
    return { ok: false, code: 'invalid_transition', message: `Statuswechsel von „${from}“ nach „${to}“ ist nicht erlaubt.` };
  }
  if (commentRequired(from, to) && (comment ?? '').trim().length < 3) {
    return { ok: false, code: 'business_rule', message: 'Bitte kurz begründen (mindestens 3 Zeichen).' };
  }
  return { ok: true };
}

export const checkTaskTransition = checkTransition;
