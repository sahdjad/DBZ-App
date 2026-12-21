// Vergleich mit einer öffentlichen Probe, lokal und ohne Audio-Upload.
// Aufruf und Eingabeformat siehe docs/TARTIL.md.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createTilawa } from '@tilawa/core/web';
import { MODEL_REGISTRY, REFERENCE } from '@tilawa/core';
import { LiveTracker } from '../src/lib/recitation/liveTracker.js';
import { buildQuranIndex } from '../src/lib/recitation/quranIndex.js';
import { createWordBook, verifiedTake } from '../src/lib/asr/wordVerifier.js';
import { policy, practicePolicy } from '../src/lib/asr/liveModel.js';

const [path, ...samples] = process.argv.slice(2);
const practice = process.env.PRACTICE === '1';
const fastStart = process.env.BLOCK_MS!=='100';
const live = process.env.LIVE === '1';
const verifier = process.env.VERIFIER ? fs.readFileSync(process.env.VERIFIER) : null;
if (!path || !samples.length) throw Error('Modellpfad und mindestens eine 16-kHz-Mono-Probe (.f32) angeben.');
const model = fs.readFileSync(path);
const reference = fs.readFileSync(new URL('../node_modules/@tilawa/core/assets/ref-v3.json', import.meta.url));
const tier = MODEL_REGISTRY.tiers.find(t => t.tier === 'lite');
const files = [[model, tier], [reference, REFERENCE]];
if (verifier) files.push([verifier, MODEL_REGISTRY.verifier]);
for (const [bytes, expected] of files) {
  if (createHash('sha256').update(bytes).digest('hex') !== expected.sha256) throw Error('Unbekannte Prüfsumme');
}
const index = buildQuranIndex(JSON.parse(fs.readFileSync(new URL('../public/quran/index-v2.json', import.meta.url))));
const parsed = JSON.parse(reference);
const book = createWordBook(parsed);
const engine = await createTilawa({
  telemetry: false, recordEvidence: true, models: 'v3', tier: 'lite', providers: ['wasm'], threads: 1,
  wordVerifier: verifier ? undefined : false,
  storage: { keys: async () => [], get: async key => key.startsWith(MODEL_REGISTRY.verifier.id+'@') ? verifier : model },
  reference: parsed,
  wasmPaths: new URL('../node_modules/onnxruntime-web/dist/', import.meta.url).href,
});
try {
  if (verifier && !engine.model.wordVerifier) throw Error('Zusätzlicher Lautprüfer konnte nicht gestartet werden.');
  for (const [i, file] of samples.entries()) {
    const bytes = fs.readFileSync(file);
    if (!bytes.length || bytes.length % 4) throw Error('Eingabe muss aus 32-Bit-Samples bestehen.');
    const audio = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const tracker = new LiveTracker(index);
    const session = engine.startFreeRecitation(practice ? practicePolicy : policy);
    let firstMs = null, firstWallMs = null, previewMs = null;
    const begin = performance.now();
    const take = verifiedTake(session,book,event => {
      tracker.accept({ event, runId: i, reading: false });
      if (tracker.preview && previewMs==null) previewMs=session.now();
      if (tracker.current != null && firstMs == null) {
        firstMs = session.now();
        firstWallMs = Math.round(performance.now() - begin);
      }
    });
    let computeMs = 0, n = 0;
    while (n < audio.length) {
      const blockMs=fastStart && n<64000 ? 50 : 100;
      const block=blockMs*16;
      const previous = n;
      n = Math.min(audio.length, n + block);
      if (live) {
        const wait = n / 16 - (performance.now() - begin);
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
        n = Math.min(audio.length, Math.max(n, Math.floor((performance.now() - begin) / blockMs) * block));
      }
      const before = performance.now();
      await take.pushAudio(audio.subarray(previous, n));
      computeMs += performance.now() - before;
    }
    const end = performance.now();
    await take.end();
    computeMs = Math.round(computeMs + performance.now() - end);
    const { from, to, counts, suspected, approximateWords, wordIssues } = tracker.summary();
    console.log(JSON.stringify({ probe:i+1, live, verifier:!!engine.model.wordVerifier, audioMs:Math.round(audio.length/16), computeMs, firstMs, firstWallMs, previewMs,
      from, to, counts, suspected, approximateWords, wordIssues,
      ...(practice ? {soundNotes:[...tracker.soundRules].map(([g,rules])=>({word:index.id(g),rules:[...rules]}))} : {}) }));
    take.dispose();
  }
} finally {
  await engine.dispose();
}
