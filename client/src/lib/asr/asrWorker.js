// Ein Modell pro Worker. Jede Mikrofonaufnahme bekommt einen frischen Zustand.
// Die laufende Lauterkennung verarbeitet jedes Sample genau einmal.
import { createTilawa } from '@tilawa/core/web';
import { storage, policy } from './liveModel.js';

let engine, take, runId;
let pending = Promise.resolve();

async function init() {
  const progress = { model: 0, reference: 0 };
  const total = 24869045 + 8517268;
  engine = await createTilawa({
    models: 'v3', tier: 'lite', providers: ['wasm'], threads: 1,
    telemetry: false, storage,
    assetBase: self.location.origin + '/api/asr/v3/',
    wasmPaths: { wasm: self.location.origin + '/ort/ort-wasm-simd-threaded.wasm' },
    onProgress({ stage, loaded }) {
      if (stage in progress) progress[stage] = loaded;
      postMessage({ type: 'progress', loaded: progress.model + progress.reference,
        total, phase: stage === 'warmup' || progress.model + progress.reference === total ? 'init' : undefined });
    },
  });
  postMessage({ type: 'ready' });
}

async function handle(msg) {
  if (msg.type === 'init') return init();
  if (msg.type === 'reset') {
    take?.dispose();
    runId = msg.runId;
    take = msg.passage ? engine.startMemorization(msg.passage, policy) : engine.startFreeRecitation(policy);
    take.subscribe(event => {
      if (event.type === 'position' || event.type === 'checker') {
        postMessage({ type: 'recitation', runId, event });
      }
    });
    return;
  }
  if (msg.runId !== runId || !take) return;
  if (msg.type === 'audio') {
    const before = performance.now();
    await take.pushAudio(msg.data, 16000);
    const windowSec = msg.data.length / 16000;
    postMessage({ type: 'consumed', runId, windowSec, elapsed: performance.now() - before });
  } else if (msg.type === 'flush') {
    await take.end();
    take.dispose();
    take = null;
    postMessage({ type: 'flushed', runId });
  }
}

// Auch beim Beenden während einer laufenden Berechnung müssen die letzten
// Positions- und Korrekturereignisse vor der Speicherbestätigung eintreffen.
self.onmessage = ({ data }) => {
  pending = pending.then(() => handle(data)).catch(() => {
    take?.dispose();
    take = null;
    postMessage({ type: 'error', runId: data.runId, message: 'model' });
  });
};
