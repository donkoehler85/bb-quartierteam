import test from 'node:test';
import assert from 'node:assert/strict';
import { base32Decode, base32Encode, generateSecretBase32, hotp, otpauthUri, totp, verifyTotp } from '../src/totp.ts';

// Testvektoren aus RFC 6238, Anhang B (Secret "12345678901234567890", SHA-1, 8 Stellen)
const RFC_SECRET = Buffer.from('12345678901234567890');
const RFC_B32 = base32Encode(RFC_SECRET);

test('Base32 Rundlauf und bekannter Wert', () => {
  assert.equal(RFC_B32, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode(RFC_B32), RFC_SECRET);
  const s = generateSecretBase32();
  assert.deepEqual(base32Decode(s), base32Decode(s.toLowerCase()));
});

test('RFC-6238-Testvektoren', () => {
  const vectors: [number, string][] = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
  ];
  for (const [t, expected] of vectors) {
    assert.equal(hotp(RFC_SECRET, Math.floor(t / 30), 8), expected, `t=${t}`);
  }
});

test('6-stelliger Code und Prüfung mit Zeitfenster', () => {
  const now = 59_000;
  assert.equal(totp(RFC_B32, now), '287082');
  assert.equal(verifyTotp(RFC_B32, '287082', now), true);
  assert.equal(verifyTotp(RFC_B32, '287082', now + 30_000), true); // ein Schritt später noch gültig
  assert.equal(verifyTotp(RFC_B32, '287082', now + 90_000), false); // drei Schritte später nicht mehr
  assert.equal(verifyTotp(RFC_B32, '000000', now), false);
  assert.equal(verifyTotp(RFC_B32, '28708', now), false);
  assert.equal(verifyTotp(RFC_B32, 'abcdef', now), false);
});

test('otpauth-URI enthält Secret und Aussteller', () => {
  const uri = otpauthUri('ABC234', 'admin@example.org');
  assert.ok(uri.startsWith('otpauth://totp/'));
  assert.ok(uri.includes('secret=ABC234'));
  assert.ok(uri.includes('issuer=B%26B%20QuartierTeam'));
});
