import argon2 from 'argon2';

// Argon2id nach OWASP-Empfehlung (19 MiB, 2 Durchläufe, 1 Thread). Parameter bei Bedarf per Lasttest anpassen.
const OPTS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, OPTS);
}

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

let dummy: Promise<string> | undefined;

/** Scheinprüfung für unbekannte Konten, damit die Antwortzeit kein Konto verrät. */
export async function verifyDummy(plain: string): Promise<void> {
  dummy ??= hashPassword('dummy-passwort-fuer-konstante-zeit');
  await verifyPassword(await dummy, plain);
}

/** Mindestanforderung: 12 Zeichen. Keine Zusammensetzungsregeln (NIST SP 800-63B). */
export function passwordAcceptable(plain: string): boolean {
  return plain.length >= 12 && plain.length <= 200;
}
