import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const { localStorageDir, newKey } = await import('../src/storage.ts');

test('speichern, lesen, löschen', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bbst-'));
  const s = localStorageDir(dir);
  const k = newKey('full');
  await s.put(k, Buffer.from('abc'));
  assert.equal((await s.get(k)).toString(), 'abc');
  await assert.rejects(s.put(k, Buffer.from('x')), 'nie überschreiben');
  await s.remove(k);
  await assert.rejects(s.get(k));
  await rm(dir, { recursive: true });
});
test('Pfadtricks werden abgelehnt', async () => {
  const s = localStorageDir('/tmp/bbst-none');
  for (const k of ['../etc/passwd', '/etc/passwd', 'ab/../../x.full.webp', 'ab/cd.full.webp', '']) {
    await assert.rejects(s.get(k), /Ungültiger/);
  }
});
test('Schlüssel sind zufällig und eindeutig', () => {
  assert.notEqual(newKey('full'), newKey('full'));
  assert.match(newKey('thumb'), /^[0-9a-f]{2}\/[0-9a-f]{36}\.thumb\.webp$/);
});
