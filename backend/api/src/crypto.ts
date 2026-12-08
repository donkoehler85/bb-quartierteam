import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function sha256Bytes(input: string | Buffer): Buffer {
  return createHash('sha256').update(input).digest();
}

/** Zufälliges, nicht erratbares Token (URL-sicher). Standard: 256 Bit. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Deterministisch abgeleiteter Schlüssel (HMAC-SHA-256), gekürzt auf `length` Zeichen. */
export function deriveKey(secret: string, data: string, length = 32): string {
  return createHmac('sha256', secret).update(data).digest('base64url').slice(0, length);
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Feldverschlüsselung (AES-256-GCM). Format: [keyId:1][iv:12][tag:16][ciphertext].
 * Mehrere Schlüssel (keyId) erlauben Rotation. Der Schlüssel liegt nie in der Datenbank oder im Backup.
 */
export function encryptField(key: Buffer, plain: string, keyId = 1): Buffer {
  if (key.length !== 32) throw new Error('Schlüssel muss 32 Bytes lang sein');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([keyId]), iv, cipher.getAuthTag(), ct]);
}

export function decryptField(keys: Readonly<Record<number, Buffer>>, blob: Buffer): string {
  if (blob.length < 1 + 12 + 16) throw new Error('Ungültiger Chiffretext');
  const key = keys[blob[0]];
  if (!key) throw new Error(`Unbekannte Schlüssel-ID ${blob[0]}`);
  const iv = blob.subarray(1, 13);
  const tag = blob.subarray(13, 29);
  const ct = blob.subarray(29);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
