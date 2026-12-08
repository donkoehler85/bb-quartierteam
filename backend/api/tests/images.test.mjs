import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sharp = require('sharp');
const { processImage, sniff, ImageError, MAX_UPLOAD_BYTES } = await import('../src/images.ts');

// Testbild mit GPS-EXIF und Ausrichtung 6 (um 90° gedreht)
const noisy = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 30, g: 90, b: 200 } } })
  .withExif({ IFD0: { Make: 'TestCam' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '52/1 31/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '13/1 24/1 0/1' } })
  .jpeg({ quality: 95 }).withMetadata({ orientation: 6 }).toBuffer();

test('Testbild enthält vorher GPS', async () => {
  const m = await sharp(noisy).metadata();
  assert.ok(m.exif, 'EXIF vorhanden');
  assert.ok(m.exif.includes(Buffer.from('TestCam')), 'Make vorhanden');
  assert.ok((await sharp(noisy).metadata()).orientation === 6);
});

test('Ergebnis: verkleinert, WebP, ohne EXIF/GPS, korrekt gedreht', async () => {
  const r = await processImage(noisy);
  const m = await sharp(r.full).metadata();
  assert.equal(m.format, 'webp');
  assert.equal(m.exif, undefined, 'kein EXIF');
  assert.equal(r.full.includes(Buffer.from('TestCam')), false);
  assert.ok(Math.max(m.width, m.height) <= 1920);
  // 3000x2000 mit Orientation 6 => nach Drehung hochkant (Höhe > Breite)
  assert.ok(m.height > m.width, `gedreht: ${m.width}x${m.height}`);
  assert.equal(r.width, m.width);
  const t = await sharp(r.thumb).metadata();
  assert.ok(Math.max(t.width, t.height) <= 320);
  assert.equal(t.exif, undefined);
  assert.ok(r.full.length < noisy.length);
  assert.match(r.sha256, /^[0-9a-f]{64}$/);
});

test('kleine Bilder werden nicht vergrößert', async () => {
  const small = await sharp({ create: { width: 200, height: 100, channels: 3, background: '#fff' } }).png().toBuffer();
  const r = await processImage(small);
  assert.equal(r.width, 200);
});

test('falscher Typ wird am Inhalt erkannt und abgelehnt (auch mit .jpg-Tarnung)', async () => {
  for (const bad of [Buffer.from('<?php echo 1; ?>'), Buffer.from('%PDF-1.7 ...'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), Buffer.alloc(0)]) {
    await assert.rejects(processImage(bad), (e) => e instanceof ImageError && e.code === 'unsupported_type');
  }
  assert.equal(sniff(noisy), 'jpeg');
});

test('zu große Datei wird abgelehnt', async () => {
  await assert.rejects(processImage(Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0xff)), (e) => e.code === 'too_large');
});

test('abgeschnittene/kaputte JPEG-Datei wird als corrupt abgelehnt', async () => {
  const broken = Buffer.concat([noisy.subarray(0, 600), Buffer.alloc(50, 7)]);
  await assert.rejects(processImage(broken), (e) => e instanceof ImageError && e.code === 'corrupt');
});

test('Pixel-Bombe (zu viele Pixel) wird abgelehnt', async () => {
  const big = await sharp({ create: { width: 8000, height: 8000, channels: 3, background: '#000' } }).png({ compressionLevel: 9 }).toBuffer();
  assert.ok(big.length < MAX_UPLOAD_BYTES, 'als Datei klein');
  await assert.rejects(processImage(big), (e) => e.code === 'corrupt');
});
