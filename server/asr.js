// Geprüfte Modell-Dateien für die lokale Rezitation. Ältere Clients
// können während eines Updates noch die bisherigen Dateien anfordern.
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const RELEASE = 'https://github.com/yazinsai/tilawa/releases/download/v0.2.0';
export const ASR_FILES = {
  verifier: {
    release: 'https://github.com/yazinsai/tilawa/releases/download/models-v3',
    name: 'tilawa-v5-word-microscope-int8-1.onnx', size: 2293351,
    sha256: '419d9d508b8898e015043e64611961d63cbcee956f963f965b62f63827058013',
    type: 'application/octet-stream',
  },
  live: {
    release: 'https://github.com/yazinsai/tilawa/releases/download/models-v3',
    name: 'tilawa-v3-lite-c16-l256-int8-1.onnx', size: 24869045,
    sha256: '532f6195f75e4801ce4f99797de891debc5dc6bde27d9cfc4d9a8ab87409533a',
    type: 'application/octet-stream',
  },
  model: { name: 'fastconformer_full_mixed.onnx', size: 88307366, sha256: '4767182cd92975869f81a7e32700b14ca2b04e8dc97a15ff220a8697f4639488', type: 'application/octet-stream' },
  vocab: { name: 'vocab.json', size: 21062, sha256: 'c55877f3bff8bc3aaefc160e8c2fb88cb349088d092513d40210ccfe535e671b', type: 'application/json' },
};

const DIR = process.env.DBZ_ASR_DIR || path.join(os.tmpdir(), 'dbz-asr');
const inflight = new Map();

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

async function download(def, target, fetchImpl) {
  const tmp = `${target}.${process.pid}.part`;
  const res = await fetchImpl(`${def.release || RELEASE}/${def.name}`, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download ${def.name} fehlgeschlagen (${res.status})`);
  const out = fs.createWriteStream(tmp);
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!out.write(value)) await new Promise((r) => out.once('drain', r));
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  const digest = await sha256File(tmp);
  if (digest !== def.sha256) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`Prüfsumme von ${def.name} stimmt nicht`);
  }
  fs.renameSync(tmp, target);
}

/** Lokaler Pfad der Datei; lädt sie beim ersten Mal herunter (parallel sicher). */
export async function ensureAsrFile(key, fetchImpl = globalThis.fetch) {
  const def = ASR_FILES[key];
  if (!def) throw new Error('Unbekannte Datei');
  const target = path.join(DIR, def.name);
  if (fs.existsSync(target) && fs.statSync(target).size === def.size) return target;
  if (!inflight.has(key)) {
    fs.mkdirSync(DIR, { recursive: true });
    inflight.set(key, download(def, target, fetchImpl).finally(() => inflight.delete(key)));
  }
  await inflight.get(key);
  return target;
}
