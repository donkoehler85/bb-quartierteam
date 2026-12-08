import type { PoolClient } from 'pg';
import type { AccountSettings } from './timeAccount.ts';
import { DEFAULT_SETTINGS } from './timeAccount.ts';

export interface AppSettings extends AccountSettings {
  staffBackdateDays: number;
  staffCorrectionDays: number;
}

const DEFAULTS: AppSettings = { ...DEFAULT_SETTINGS, staffBackdateDays: 31, staffCorrectionDays: 14 };

/** Liest die im Admin-Bereich pflegbaren Parameter (Tabelle app_settings). Fehlende oder fehlerhafte Werte fallen auf den Standard zurück. */
export async function loadSettings(c: Pick<PoolClient, 'query'>): Promise<AppSettings> {
  const r = await c.query('SELECT key, value FROM app_settings');
  const m = new Map<string, unknown>(r.rows.map((x: { key: string; value: unknown }) => [x.key, x.value]));
  const num = (k: string, d: number): number => {
    const v = m.get(k);
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d;
  };
  const bool = (k: string, d: boolean): boolean => (typeof m.get(k) === 'boolean' ? (m.get(k) as boolean) : d);
  return {
    capPlusMin: num('account_cap_plus_min', DEFAULTS.capPlusMin),
    capMinusMin: num('account_cap_minus_min', DEFAULTS.capMinusMin),
    warnRatio: Math.min(1, num('account_warn_ratio', DEFAULTS.warnRatio)),
    balanceMonths: Math.max(1, Math.round(num('account_balance_months', DEFAULTS.balanceMonths))),
    deadlineWarnDays: num('account_deadline_warn_days', DEFAULTS.deadlineWarnDays),
    absenceCreditsTarget: bool('absence_credits_target', DEFAULTS.absenceCreditsTarget),
    staffBackdateDays: num('staff_backdate_days', DEFAULTS.staffBackdateDays),
    staffCorrectionDays: num('staff_correction_days', DEFAULTS.staffCorrectionDays),
  };
}
