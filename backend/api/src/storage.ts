import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

/** Schmale Schnittstelle: dieselben vier Aufrufe lassen sich später mit S3-kompatiblem Speicher umsetzen. */
export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

/** Schlüssel entstehen nur serverseitig: <2 Zeichen>/<zufällig>.webp. Nie aus Nutzereingaben. */
export function newKey(suffix: 'full' | 'thumb'): string {
  const id = randomBytes(18).toString('hex');
  return `${id.slice(0, 2)}/${id}.${suffix}.webp`;
}

const KEY = /^[0-9a-f]{2}\/[0-9a-f]{36}\.(full|thumb)\.webp$/;

export function localStorageDir(root: string): Storage {
  const base = path.resolve(root);
  const resolve = (key: string) => {
    if (!KEY.test(key)) throw new Error('Ungültiger Speicherschlüssel');
    const p = path.join(base, key);
    if (!p.startsWith(base + path.sep)) throw new Error('Pfad außerhalb des Speichers');
    return p;
  };
  return {
    async put(key, data) {
      const p = resolve(key);
      await mkdir(path.dirname(p), { recursive: true, mode: 0o700 });
      await writeFile(p, data, { mode: 0o600, flag: 'wx' });
    },
    async get(key) {
      return readFile(resolve(key));
    },
    async remove(key) {
      await rm(resolve(key), { force: true });
    },
  };
}
