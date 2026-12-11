// App-Symbol: Original-Logo auf vollflächig weißem Grund – ohne Transparenz,
// damit Mac/iPhone/Android keinen hellen Rand ergänzen; eigenes Symbol für die
// runde Android-Maske.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pub = (f) => new URL(`../../../public/${f}`, import.meta.url);
// PNG-Kopf: Breite/Höhe und Farbtyp (2 = RGB, 6 = RGBA)
const head = (f) => { const b = readFileSync(pub(f)); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), colorType: b[25] }; };

test('Symbole quadratisch in den richtigen Größen, Manifest mit eigenem maskable-Symbol', () => {
  for (const [f, s] of [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512], ['icon-maskable-512.png', 512], ['favicon-64.png', 64]]) {
    const h = head(f);
    assert.equal(h.w, s, f); assert.equal(h.h, s, f);
  }
  const m = JSON.parse(readFileSync(pub('manifest.webmanifest'), 'utf8'));
  assert.ok(m.icons.some((i) => i.purpose === 'maskable' && i.src === '/icon-maskable-512.png'));
  assert.ok(!m.icons.some((i) => i.purpose === 'maskable' && i.src === '/icon-512.png'), 'normales Symbol nicht als maskable');
});
