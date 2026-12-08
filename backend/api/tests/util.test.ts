import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptField, deriveKey, encryptField, randomToken, safeEqual, sha256Hex } from '../src/crypto.ts';
import { ticketRef, ulid } from '../src/ids.ts';
import { createWindowLimiter } from '../src/limiter.ts';
import { truncateIp } from '../src/ip.ts';

const KEY = Buffer.alloc(32, 7);

test('Feldverschlüsselung: Rundlauf, Umlaute, zufällige IVs', () => {
  const a = encryptField(KEY, 'Müller, Erika');
  const b = encryptField(KEY, 'Müller, Erika');
  assert.notDeepEqual(a, b);
  assert.equal(decryptField({ 1: KEY }, a), 'Müller, Erika');
});

test('Feldverschlüsselung: Manipulation und falscher Schlüssel werden erkannt', () => {
  const blob = encryptField(KEY, 'geheim');
  const tampered = Buffer.from(blob);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptField({ 1: KEY }, tampered));
  assert.throws(() => decryptField({ 1: Buffer.alloc(32, 9) }, blob));
  assert.throws(() => decryptField({ 2: KEY }, blob), /Schlüssel-ID/);
  assert.throws(() => decryptField({ 1: KEY }, Buffer.alloc(5)));
});

test('Schlüsselrotation: alte und neue Schlüssel-ID parallel lesbar', () => {
  const old = encryptField(KEY, 'alt', 1);
  const k2 = Buffer.alloc(32, 3);
  const neu = encryptField(k2, 'neu', 2);
  const keys = { 1: KEY, 2: k2 };
  assert.equal(decryptField(keys, old), 'alt');
  assert.equal(decryptField(keys, neu), 'neu');
});

test('Statusschlüssel: aus Anfrage-ID deterministisch ableitbar (Wiederholung liefert denselben Schlüssel)', () => {
  const secret = 'x'.repeat(32);
  const id = '3f2b8c1e-5a7d-4e21-9b0c-1a2b3c4d5e6f';
  assert.equal(deriveKey(secret, 'status:' + id), deriveKey(secret, 'status:' + id));
  assert.notEqual(deriveKey(secret, 'status:' + id), deriveKey(secret, 'status:' + id.replace('3f', '3e')));
  assert.equal(deriveKey(secret, 'status:' + id).length, 32);
});

test('Token und Hash', () => {
  assert.notEqual(randomToken(), randomToken());
  assert.equal(randomToken(32).length, 43);
  assert.equal(sha256Hex('a').length, 64);
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
});

test('ULID: 26 Zeichen, gültiges Alphabet, zeitlich sortierbar', () => {
  const a = ulid(1_700_000_000_000);
  const b = ulid(1_700_000_000_001);
  assert.match(a, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.ok(a.slice(0, 10) < b.slice(0, 10));
  assert.equal(ticketRef(a).length, 8);
  assert.equal(ticketRef(a), a.slice(-8));
});

test('Fenster-Limiter: Limit, Ablauf und Aufräumen', () => {
  const l = createWindowLimiter(3, 1000);
  assert.equal(l.hit('ip', 0), true);
  assert.equal(l.hit('ip', 100), true);
  assert.equal(l.hit('ip', 200), true);
  assert.equal(l.hit('ip', 300), false);
  assert.equal(l.hit('andere', 300), true); // getrennte Schlüssel
  assert.equal(l.hit('ip', 1150), true); // erste Treffer sind abgelaufen
  l.sweep(10_000);
  assert.equal(l.size(), 0);
});

test('IP-Kürzung', () => {
  assert.equal(truncateIp('203.0.113.77'), '203.0.113.0');
  assert.equal(truncateIp('::ffff:203.0.113.77'), '203.0.113.0');
  assert.equal(truncateIp('2001:db8:85a3:8d3:1319:8a2e:370:7348'), '2001:db8:85a3::');
  assert.equal(truncateIp(undefined), null);
  assert.equal(truncateIp('kein-ip'), null);
});
