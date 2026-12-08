import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS as S, addMonthsEnd, computeAccount, formatHM, lightFor, monthResult, openItems } from '../src/timeAccount.ts';
import type { MonthRaw } from '../src/timeAccount.ts';

const m = (month: string, worked: number, target = 4800, extra: Partial<MonthRaw> = {}): MonthRaw => ({ month, workedMin: worked, absenceWeekdays: 0, weekdaysInMonth: 22, targetMin: target, adjustmentMin: 0, ...extra });
const TODAY = '2026-12-02';

test('Monatsdifferenz: Ist minus Soll', () => {
  assert.equal(monthResult(m('2026-01-01', 4800), S, true).diffMin, 0);
  assert.equal(monthResult(m('2026-01-01', 4950), S, true).diffMin, 150);
  assert.equal(monthResult(m('2026-01-01', 4500), S, true).diffMin, -300);
});

test('Urlaub und Krankheit werden anteilig zur Sollzeit gutgeschrieben (4800 min, 2 von 22 Tagen = 436)', () => {
  const r = monthResult(m('2026-01-01', 4000, 4800, { absenceWeekdays: 2 }), S, true);
  assert.equal(r.absenceCreditMin, 436);
  assert.equal(r.diffMin, 4000 + 436 - 4800);
  assert.equal(monthResult(m('2026-01-01', 4000, 4800, { absenceWeekdays: 2 }), { ...S, absenceCreditsTarget: false }, true).absenceCreditMin, 0);
});

test('Manuelle Buchung (z. B. Auszahlung) verändert das Konto', () => {
  assert.equal(monthResult(m('2026-01-01', 5100, 4800, { adjustmentMin: -300 }), S, true).diffMin, 0);
});

test('Ampel: Grenze +10 h / -10 h, Warnung ab 80 %', () => {
  assert.deepEqual(lightFor(0, S), { light: 'gruen', overBy: 0 });
  assert.deepEqual(lightFor(479, S), { light: 'gruen', overBy: 0 });
  assert.deepEqual(lightFor(480, S), { light: 'gelb', overBy: 0 });
  assert.deepEqual(lightFor(599, S), { light: 'gelb', overBy: 0 });
  assert.deepEqual(lightFor(600, S), { light: 'rot', overBy: 0 });
  assert.deepEqual(lightFor(700, S), { light: 'rot', overBy: 100 });
  assert.deepEqual(lightFor(-480, S), { light: 'gelb', overBy: 0 });
  assert.deepEqual(lightFor(-600, S), { light: 'rot', overBy: 0 });
  assert.deepEqual(lightFor(-725, S), { light: 'rot', overBy: 125 });
});

test('Grenzen sind einstellbar (keine festen Werte)', () => {
  assert.equal(lightFor(300, { ...S, capPlusMin: 300 }).light, 'rot');
  assert.equal(lightFor(300, { ...S, capPlusMin: 1200 }).light, 'gruen');
  assert.equal(lightFor(-300, { ...S, capMinusMin: 360 }).light, 'gelb');
});

test('Konto summiert nur abgeschlossene Monate; laufender Monat ist Vorschau', () => {
  const r = computeAccount([m('2026-10-01', 4900), m('2026-11-01', 4850), m('2026-12-01', 1000)], S, TODAY);
  assert.equal(r.balanceMin, 100 + 50);
  assert.equal(r.months.length, 3);
  assert.equal(r.months[2].closed, false);
  assert.equal(r.provisionalCurrentMin, 1000);
});

test('Zukünftige Monate werden ignoriert', () => {
  const r = computeAccount([m('2026-11-01', 4800), m('2027-01-01', 9999)], S, TODAY);
  assert.equal(r.months.length, 1);
});

test('FIFO: Gegenläufige Monate tilgen die ältesten Beträge zuerst', () => {
  const q = openItems([
    { month: '2026-01-01', diffMin: 300 },
    { month: '2026-02-01', diffMin: 120 },
    { month: '2026-03-01', diffMin: -350 },
  ]);
  assert.deepEqual(q, [{ month: '2026-02-01', minutes: 70 }]);
});

test('FIFO: Vorzeichenwechsel, Rest wird zum neuen offenen Betrag', () => {
  assert.deepEqual(openItems([{ month: '2026-01-01', diffMin: 100 }, { month: '2026-02-01', diffMin: -300 }]), [{ month: '2026-02-01', minutes: -200 }]);
});

test('FIFO: exakter Ausgleich leert alles', () => {
  assert.deepEqual(openItems([{ month: '2026-01-01', diffMin: 100 }, { month: '2026-02-01', diffMin: -100 }]), []);
});

test('Frist: 12 Monate ab Ende des Monats des ältesten offenen Betrags', () => {
  assert.equal(addMonthsEnd('2026-02-01', 12), '2027-02-28');
  assert.equal(addMonthsEnd('2027-12-01', 12), '2028-12-31');
  assert.equal(addMonthsEnd('2027-02-01', 12), '2028-02-29'); // Schaltjahr
  const r = computeAccount([m('2026-01-01', 5100), m('2026-02-01', 4800)], S, '2026-06-15');
  assert.equal(r.oldestOpen?.month, '2026-01-01');
  assert.equal(r.deadline?.date, '2027-01-31');
  assert.equal(r.deadline?.state, 'ok');
});

test('Frist-Status nach Datum', () => {
  const a = computeAccount([m('2025-12-01', 5100)], S, '2026-12-02'); // Frist 2026-12-31, 29 Tage
  assert.equal(a.deadline?.state, 'bald');
  assert.equal(a.deadline?.daysLeft, 29);
  assert.match(a.message, /fällig bis 2026-12-31/);
  const b = computeAccount([m('2025-10-01', 5100), m('2025-11-01', 4800)], S, '2026-12-02'); // Frist 2026-10-31 vorbei
  assert.equal(b.deadline?.state, 'ueberfaellig');
  assert.match(b.message, /Frist ist überschritten/);
  const c = computeAccount([m('2026-11-01', 4800)], S, '2026-12-02');
  assert.equal(c.deadline, null);
  assert.equal(c.oldestOpen, null);
});

test('Meldungstexte bei Überschreitung', () => {
  const plus = computeAccount([m('2026-09-01', 5100), m('2026-10-01', 5100), m('2026-11-01', 5300)], S, TODAY); // +300 +300 +500 = 1100
  assert.equal(plus.light, 'rot');
  assert.equal(plus.overBy, 500);
  assert.match(plus.message, /über der Grenze/);
  const minus = computeAccount([m('2026-10-01', 4000), m('2026-11-01', 4400)], S, TODAY); // -800 -400 = -1200
  assert.equal(minus.balanceMin, -1200);
  assert.equal(minus.overBy, 600);
});

test('Anzeigeformat', () => {
  assert.equal(formatHM(135), '+2 h 15 min');
  assert.equal(formatHM(-65), '-1 h 05 min');
  assert.equal(formatHM(0), '+0 h 00 min');
});
