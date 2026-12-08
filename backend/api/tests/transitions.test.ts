import test from 'node:test';
import assert from 'node:assert/strict';
import { STATUSES, allowedNext, checkTransition, commentRequired } from '../src/transitions.ts';

const PAIRS = [['offen', 'erledigt'], ['offen', 'nicht_moeglich'], ['erledigt', 'offen'], ['nicht_moeglich', 'offen']];

test('Genau 4 Übergänge sind möglich, alle anderen liefern invalid_transition', () => {
  for (const from of STATUSES) for (const to of STATUSES) {
    const expected = PAIRS.some(([f, t]) => f === from && t === to);
    const r = checkTransition(from, to, 'ausreichend begründet');
    assert.equal(r.ok, expected, `${from} -> ${to}`);
    if (!r.ok) assert.equal(r.code, 'invalid_transition');
  }
});

test('Es gibt nur drei Status', () => assert.equal(STATUSES.length, 3));

test('Nicht möglich braucht einen Kommentar', () => {
  for (const c of [undefined, null, '', '  ', 'ab']) {
    const r = checkTransition('offen', 'nicht_moeglich', c);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, 'business_rule');
  }
  assert.equal(checkTransition('offen', 'nicht_moeglich', 'Fachfirma nötig').ok, true);
});

test('Erledigt braucht keinen Kommentar (freiwillig)', () => {
  assert.equal(checkTransition('offen', 'erledigt').ok, true);
  assert.equal(commentRequired('offen', 'erledigt'), false);
});

test('Wiedereröffnen braucht eine Begründung', () => {
  assert.equal(checkTransition('erledigt', 'offen', '').ok, false);
  assert.equal(checkTransition('nicht_moeglich', 'offen', 'Lage hat sich geändert').ok, true);
});

test('allowedNext zeigt nur die zwei Hauptaktionen bei offenen Aufgaben', () => {
  assert.deepEqual([...allowedNext('offen')], ['erledigt', 'nicht_moeglich']);
});
