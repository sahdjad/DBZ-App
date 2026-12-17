// Nur unveränderliche Modelldaten, niemals Mikrofon- oder Kontodaten.
const CACHE = 'dbz-asr-live-v3';
const prefix = '/ort/cache/';
const keys = ['tilawa-v3-lite-c16-l256-int8@1/model.onnx', 'reference/ref-v3.json'];
const path = key => prefix + key;

export async function modelCached() {
  try {
    const cache = await caches.open(CACHE);
    return (await Promise.all(keys.map(key => cache.match(path(key))))).every(Boolean);
  } catch { return false; }
}

// Auch ohne Cache API (privater Modus, voller Gerätespeicher) arbeitsfähig.
export const storage = {
  async keys() {
    try {
      return (await (await caches.open(CACHE)).keys()).map(r => new URL(r.url).pathname.slice(prefix.length));
    } catch { return []; }
  },
  async get(key) {
    try {
      const hit = await (await caches.open(CACHE)).match(path(key));
      return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
    } catch { return null; }
  },
  async put(key, bytes) {
    try { await (await caches.open(CACHE)).put(path(key), new Response(bytes)); } catch { /* nur im RAM */ }
  },
  async delete(key) {
    try { await (await caches.open(CACHE)).delete(path(key)); } catch { /* Cache gesperrt */ }
  },
};

export const policy = { confirm: { after: 'delay', ms: 1100 }, countSelfCorrections: false };
