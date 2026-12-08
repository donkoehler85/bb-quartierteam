import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { normalizePhone, parseCommand, parseWebhook, phoneHash, verifySignature } from '../src/whatsapp.ts';

const SECRET = 'app-secret-test';
const sign = (b: Buffer) => 'sha256=' + createHmac('sha256', SECRET).update(b).digest('hex');

test('Signatur: gültig, manipuliert, fehlend', () => {
  const body = Buffer.from('{"entry":[]}');
  assert.equal(verifySignature(body, sign(body), SECRET), true);
  assert.equal(verifySignature(Buffer.from('{"entry":[1]}'), sign(body), SECRET), false);
  assert.equal(verifySignature(body, undefined, SECRET), false);
  assert.equal(verifySignature(body, 'sha256=zz', SECRET), false);
  assert.equal(verifySignature(body, sign(body), ''), false);
  assert.equal(verifySignature(body, 'sha1=' + 'a'.repeat(40), SECRET), false);
});

test('Rufnummern werden normalisiert', () => {
  assert.equal(normalizePhone('+49 170 1234567'), '491701234567');
  assert.equal(normalizePhone('0049 170 1234567'), '491701234567');
  assert.equal(normalizePhone('491701234567'), '491701234567');
  assert.equal(normalizePhone('abc'), null);
  assert.equal(normalizePhone('123'), null);
  assert.equal(phoneHash('491701234567', 'p1').length, 64);
  assert.notEqual(phoneHash('491701234567', 'p1'), phoneHash('491701234567', 'p2'));
});

test('Webhook: Text, Bild mit Beschriftung, Sonstiges, Müll', () => {
  const body = { entry: [{ changes: [{ value: { messages: [
    { id: 'wamid.1', from: '491701234567', type: 'image', image: { id: 'm1', caption: 'erledigt A-211' } },
    { id: 'wamid.2', from: '491701234567', type: 'text', text: { body: 'Hallo' } },
    { id: 'wamid.3', from: '491701234567', type: 'audio' },
    { id: 7, from: '491701234567', type: 'text' },
    { id: 'wamid.5', from: 'xx', type: 'text', text: { body: 'x' } },
  ] } }] }] };
  const m = parseWebhook(body);
  assert.deepEqual(m.map((x) => [x.id, x.type]), [['wamid.1', 'image'], ['wamid.2', 'text'], ['wamid.3', 'other']]);
  assert.equal(m[0].mediaId, 'm1');
  assert.deepEqual(parseWebhook(null), []);
  assert.deepEqual(parseWebhook({ entry: 'x' }), []);
  assert.deepEqual(parseWebhook({ entry: [{ changes: [{ value: {} }] }] }), []);
});

test('Befehle erkennen', () => {
  assert.deepEqual(parseCommand('erledigt A-211'), { kind: 'erledigt', taskRef: 'A-211', comment: null });
  assert.deepEqual(parseCommand('Fertig'), { kind: 'erledigt', taskRef: null, comment: null });
  assert.deepEqual(parseCommand('erledigt A-211 Lampe getauscht'), { kind: 'erledigt', taskRef: 'A-211', comment: 'Lampe getauscht' });
  assert.deepEqual(parseCommand('erledigt Lampe getauscht'), { kind: 'erledigt', taskRef: null, comment: 'Lampe getauscht' });
  assert.deepEqual(parseCommand('erledigt 211'), { kind: 'erledigt', taskRef: '211', comment: null });
  assert.equal(parseCommand('nicht möglich, Tür verschlossen').kind, 'nicht_moeglich');
  assert.equal(parseCommand('Hallo zusammen').kind, 'unklar');
  assert.equal(parseCommand(null).kind, 'unklar');
});
