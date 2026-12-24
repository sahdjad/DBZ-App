// Ein Modell pro Worker. Jede Mikrofonaufnahme bekommt einen frischen Zustand.
// Die laufende Lauterkennung verarbeitet jedes Sample genau einmal.
import { fetchWordVerifier, MODEL_REGISTRY, REFERENCES, verifierKey } from '@tilawa/core';
import { createTilawa } from '@tilawa/core/web';
import { storage, policy, practicePolicy } from './liveModel.js';

import { optionalVerifier, savedReference } from './startup.js';
import { createWordBook, verifiedTake } from './wordVerifier.js';

let engine, take, runId, book;
let pending = Promise.resolve();
// Alle Meldungen eines Audioblocks zusammen an React senden, in Originalreihenfolge.
let events = [];
function sendEvents() {
  if (events.length) postMessage({type:'recitation',runId,events});
  events = [];
}

async function init() {
  const progress = { model: 0, reference: 0 };
  let lastUpdate = -Infinity;
  const tier = MODEL_REGISTRY.tiers.find(t => t.tier === 'lite');
  const spec = REFERENCES[tier.manifest.inventory];
  const modelKey = tier.id + '@' + tier.version + '/' + tier.manifest.file;
  const total = tier.bytes + spec.bytes;
  // Modell aus dem Gerätespeicher bereits während der Referenzprüfung lesen.
  let savedModel = storage.get(modelKey);
  // Die schon vom SDK geprüfte Referenz auch ohne Cache API verwenden.
  let referenceBytes;
  const keepReference = (key,bytes) => {
    if (key === spec.path) referenceBytes = bytes;
    return bytes;
  };
  // Der SDK-Standard lädt den Lautprüfer erst nach dem WASM-Warmup.
  // Gleichzeitig laden, mit denselben Integritäts- und Cache-Prüfungen.
  const assetBase = self.location.origin + '/api/asr/v3/';
  const verifier = MODEL_REGISTRY.verifier;
  const verifierId = verifierKey(verifier);
  const extra = fetchWordVerifier({
    storage, verifier, fetch: path => fetch(new URL(path,assetBase)),
  }).catch(() => null);
  const reference = await savedReference(storage, spec);
  if (reference) progress.reference = spec.bytes;
  engine = await createTilawa({
    reference: reference ?? undefined,
    models: 'v3', tier: 'lite', providers: ['wasm'], threads: 1,
    telemetry: false, recordEvidence: true,
    storage: {
      ...storage,
      async get(key) {
        if (key === verifierId) return optionalVerifier(extra);
        if (key === spec.path) return null; // fehlte oder war unvollständig
        if (key === modelKey && savedModel) {
          const pendingModel = savedModel;
          savedModel = null;
          return pendingModel;
        }
        return storage.get(key);
      },
      async put(key,bytes) { await storage.put(key,keepReference(key,bytes)); },
    },
    assetBase,
    wasmPaths: { wasm: self.location.origin + '/ort/ort-wasm-simd-threaded.wasm' },
    onProgress({ stage, loaded }) {
      if (stage in progress) progress[stage] = loaded;
      const done = progress.model + progress.reference;
      const init = stage === 'warmup' || done === total;
      const now = performance.now();
      if (!init && now - lastUpdate < 100) return;
      lastUpdate = now;
      postMessage({ type: 'progress', loaded: done, total, phase: init ? 'init' : undefined });
    },
  });
  book = createWordBook(reference ?? JSON.parse(new TextDecoder().decode(referenceBytes)));
  referenceBytes = null;
  postMessage({ type: 'ready', hasVerifier: !!engine.model.wordVerifier });
  // Beim Vorladen den Suchindex außerhalb des ersten Audioblocks bauen.
  // Läuft bereits eine Aufnahme, erfolgt der Aufbau wie bisher bei Bedarf.
  setTimeout(()=>{ if (!take) book.ensureLookup(); },0);
}

async function handle(msg) {
  if (msg.type === 'init') return init();
  if (msg.type === 'reset') {
    take?.dispose();
    runId = msg.runId;
    const config = msg.practice && engine.model.wordVerifier ? practicePolicy : policy;
    const session = msg.passage ? engine.startMemorization(msg.passage, config) : engine.startFreeRecitation(config);
    events = [];
    take = verifiedTake(session,book,event => events.push(event),msg.anchor,msg.free);
    return;
  }
  if (msg.runId !== runId || !take) return;
  if (msg.type === 'audio') {
    const before = performance.now();
    await take.pushAudio(msg.data);
    sendEvents();
    const windowSec = msg.data.length / 16000;
    postMessage({ type: 'consumed', runId, windowSec, elapsed: performance.now() - before });
  } else if (msg.type === 'flush') {
    await take.end();
    sendEvents();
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
