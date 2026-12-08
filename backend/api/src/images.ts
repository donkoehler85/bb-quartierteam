import { createHash } from 'node:crypto';
import sharp from 'sharp';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_PIXELS = 50_000_000; // Schutz vor Dekompressionsbomben
const FULL_EDGE = 1920;
const THUMB_EDGE = 320;

export class ImageError extends Error {
  code: 'too_large' | 'unsupported_type' | 'corrupt';
  constructor(code: 'too_large' | 'unsupported_type' | 'corrupt', message: string) {
    super(message);
    this.code = code;
  }
}

/** Dateityp nur am Inhalt erkennen (nie am Dateinamen oder Content-Type des Clients). */
export function sniff(b: Buffer): 'jpeg' | 'png' | 'webp' | 'heic' | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1)/.test(b.toString('latin1', 8, 12))) return 'heic';
  return null;
}

export interface Processed {
  full: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
  sha256: string;
  mime: 'image/webp';
}

/** Prüft, dreht nach EXIF, entfernt ALLE Metadaten (GPS!), verkleinert und kodiert als WebP neu. */
export async function processImage(input: Buffer): Promise<Processed> {
  if (input.length > MAX_UPLOAD_BYTES) throw new ImageError('too_large', 'Das Bild ist größer als 10 MB.');
  const kind = sniff(input);
  if (!kind) throw new ImageError('unsupported_type', 'Nur JPEG, PNG, WebP oder HEIC sind erlaubt.');
  try {
    const base = () => sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).rotate(); // rotate() wendet EXIF-Ausrichtung an
    const full = await base().resize({ width: FULL_EDGE, height: FULL_EDGE, fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer({ resolveWithObject: true });
    const thumb = await base().resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'inside', withoutEnlargement: true }).webp({ quality: 70 }).toBuffer();
    // sharp schreibt ohne withMetadata() keine EXIF/ICC/XMP-Daten in die Ausgabe.
    return { full: full.data, thumb, width: full.info.width, height: full.info.height, sha256: createHash('sha256').update(full.data).digest('hex'), mime: 'image/webp' };
  } catch (e) {
    if (e instanceof ImageError) throw e;
    throw new ImageError('corrupt', 'Das Bild konnte nicht verarbeitet werden.');
  }
}
