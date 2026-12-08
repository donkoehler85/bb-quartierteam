// Arbeitszeitkonto: reine Fachlogik ohne Datenbank und ohne Seiteneffekte (vollständig getestet in tests/timeAccount.test.ts).
// Die Datenbankfunktion time_account_months() liefert die Monatsrohdaten, die Parameter kommen aus app_settings (im Admin-Bereich änderbar).
//
// Regeln:
//  - Differenz je Monat = geleistete Zeit + Gutschrift für Urlaub/Krankheit + manuelle Buchungen - Sollzeit
//  - Konto = Summe der abgeschlossenen Monate. Der laufende Monat ist nur eine Vorschau (Soll ist noch nicht erreichbar).
//  - Kappung: Guthaben höchstens +10 h, Schuld höchstens -10 h. Eine Überschreitung wird nicht gelöscht, sondern rot markiert und gemeldet.
//  - Ausgleich innerhalb von 12 Monaten: Gegenläufige Monate gleichen die ältesten offenen Beträge zuerst aus (FIFO).
//    Frist = Ende des Monats des ältesten noch offenen Betrags + 12 Monate.

export interface MonthRaw {
  month: string; // 'YYYY-MM-01'
  workedMin: number;
  absenceWeekdays: number;
  weekdaysInMonth: number;
  targetMin: number;
  adjustmentMin: number;
}

export interface AccountSettings {
  capPlusMin: number;
  capMinusMin: number;
  warnRatio: number; // z. B. 0.8
  balanceMonths: number; // z. B. 12
  deadlineWarnDays: number; // z. B. 60
  absenceCreditsTarget: boolean;
}

export const DEFAULT_SETTINGS: AccountSettings = {
  capPlusMin: 600,
  capMinusMin: 600,
  warnRatio: 0.8,
  balanceMonths: 12,
  deadlineWarnDays: 60,
  absenceCreditsTarget: true,
};

export interface MonthResult {
  month: string;
  targetMin: number;
  workedMin: number;
  absenceCreditMin: number;
  adjustmentMin: number;
  diffMin: number;
  closed: boolean;
}

export type Light = 'gruen' | 'gelb' | 'rot';
export type DeadlineState = 'keine' | 'ok' | 'bald' | 'ueberfaellig';

export interface AccountResult {
  months: MonthResult[];
  balanceMin: number; // nur abgeschlossene Monate
  light: Light;
  overBy: number; // Minuten über der Grenze (0, wenn innerhalb)
  message: string;
  oldestOpen: { month: string; minutes: number } | null;
  deadline: { date: string; daysLeft: number; state: DeadlineState } | null;
  provisionalCurrentMin: number | null; // laufender Monat bisher, nur zur Information
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** Letzter Tag des Monats plus n Monate, als 'YYYY-MM-DD'. */
export function addMonthsEnd(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const total = y * 12 + (m - 1) + n; // Monat nach Addition
  const yy = Math.floor(total / 12);
  const mm = (total % 12) + 1;
  const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return `${yy}-${pad(mm)}-${pad(last)}`;
}

const dayNumber = (d: string): number => {
  const [y, m, dd] = d.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, dd) / 86400000);
};

/** '+2 h 15 min' bzw. '-1 h 05 min' */
export function formatHM(min: number): string {
  const sign = min < 0 ? '-' : '+';
  const a = Math.abs(min);
  return `${sign}${Math.floor(a / 60)} h ${pad(a % 60)} min`;
}

export function monthResult(m: MonthRaw, s: AccountSettings, closed: boolean): MonthResult {
  const credit = s.absenceCreditsTarget && m.weekdaysInMonth > 0 ? Math.round((m.targetMin * m.absenceWeekdays) / m.weekdaysInMonth) : 0;
  return {
    month: m.month,
    targetMin: m.targetMin,
    workedMin: m.workedMin,
    absenceCreditMin: credit,
    adjustmentMin: m.adjustmentMin,
    diffMin: m.workedMin + credit + m.adjustmentMin - m.targetMin,
    closed,
  };
}

export function lightFor(balanceMin: number, s: AccountSettings): { light: Light; overBy: number } {
  const cap = balanceMin >= 0 ? s.capPlusMin : s.capMinusMin;
  const abs = Math.abs(balanceMin);
  if (cap <= 0) return { light: abs > 0 ? 'rot' : 'gruen', overBy: abs };
  if (abs > cap) return { light: 'rot', overBy: abs - cap };
  if (abs === cap) return { light: 'rot', overBy: 0 }; // Grenze erreicht: weitere Mehr- oder Minderzeit würde überschreiten
  if (abs >= cap * s.warnRatio) return { light: 'gelb', overBy: 0 };
  return { light: 'gruen', overBy: 0 };
}

/** Offene Beträge nach FIFO-Ausgleich. Rückgabe: Liste der noch offenen Beträge, ältester zuerst (alle mit gleichem Vorzeichen). */
export function openItems(closedDiffs: { month: string; diffMin: number }[]): { month: string; minutes: number }[] {
  const q: { month: string; minutes: number }[] = [];
  for (const d of closedDiffs) {
    let rest = d.diffMin;
    if (rest === 0) continue;
    while (rest !== 0 && q.length > 0 && Math.sign(q[0].minutes) !== Math.sign(rest)) {
      const head = q[0];
      const sum = head.minutes + rest;
      if (Math.sign(sum) === Math.sign(head.minutes) || sum === 0) {
        // Der Gegenposten reicht nicht (oder genau) aus, um den ältesten Betrag zu tilgen
        head.minutes = sum;
        rest = 0;
        if (sum === 0) q.shift();
      } else {
        q.shift(); // älterer Betrag vollständig getilgt, Rest wirkt weiter
        rest = sum;
      }
    }
    if (rest !== 0) q.push({ month: d.month, minutes: rest });
  }
  return q;
}

export function computeAccount(months: MonthRaw[], s: AccountSettings, today: string): AccountResult {
  const currentMonth = `${today.slice(0, 7)}-01`;
  const sorted = [...months].sort((a, b) => a.month.localeCompare(b.month));
  const results = sorted.filter((m) => m.month <= currentMonth).map((m) => monthResult(m, s, m.month < currentMonth));
  const closed = results.filter((r) => r.closed);
  const balance = closed.reduce((a, r) => a + r.diffMin, 0);
  const { light, overBy } = lightFor(balance, s);

  const open = openItems(closed.map((r) => ({ month: r.month, diffMin: r.diffMin })));
  const oldest = open.length > 0 ? open[0] : null;
  let deadline: AccountResult['deadline'] = null;
  if (oldest) {
    const date = addMonthsEnd(oldest.month, s.balanceMonths);
    const daysLeft = dayNumber(date) - dayNumber(today);
    deadline = { date, daysLeft, state: daysLeft < 0 ? 'ueberfaellig' : daysLeft <= s.deadlineWarnDays ? 'bald' : 'ok' };
  }

  let message: string;
  if (overBy > 0) message = balance > 0 ? `Guthaben liegt ${formatHM(overBy).slice(1)} über der Grenze. Bitte Ausgleich planen.` : `Schuld liegt ${formatHM(overBy).slice(1)} über der Grenze. Bitte Ausgleich planen.`;
  else if (light === 'rot') message = 'Grenze erreicht. Weitere Abweichung in dieselbe Richtung ist nicht zulässig.';
  else if (light === 'gelb') message = 'Das Konto nähert sich der Grenze.';
  else message = 'Das Konto liegt im grünen Bereich.';
  if (deadline && deadline.state === 'ueberfaellig') message += ' Die 12-Monats-Frist ist überschritten.';
  else if (deadline && deadline.state === 'bald') message += ` Ausgleich fällig bis ${deadline.date} (noch ${deadline.daysLeft} Tage).`;

  const cur = results.find((r) => !r.closed);
  return { months: results, balanceMin: balance, light, overBy, message, oldestOpen: oldest, deadline, provisionalCurrentMin: cur ? cur.workedMin + cur.absenceCreditMin + cur.adjustmentMin : null };
}
