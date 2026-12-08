import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford Base32

/** ULID: 10 Zeichen Zeit (Millisekunden) + 16 Zeichen Zufall. Sortierbar, nicht erratbar, 26 Zeichen. */
export function ulid(nowMs = Date.now()): string {
  let t = nowMs;
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const rnd = randomBytes(16);
  let random = '';
  for (let i = 0; i < 16; i++) random += ALPHABET[rnd[i] % 32]; // 256 % 32 = 0, daher gleichverteilt
  return time + random;
}

/** Kurze Ticketnummer für Bewohner: Zufallsanteil der ULID (letzte 8 Zeichen). */
export function ticketRef(publicId: string): string {
  return publicId.slice(-8);
}
