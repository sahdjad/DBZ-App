// Aufnahmen auf dem Gerät zwischenspeichern (IndexedDB), bis sie abgegeben sind.
// "chunks": Teilstücke einer laufenden Aufnahme (Schutz, falls das Handy die App
// beendet); "takes": fertige, noch nicht abgegebene Aufnahmen. Nach dem Abgeben
// wird alles gelöscht. Fehlt IndexedDB (privater Modus), läuft alles nur im
// Arbeitsspeicher weiter.
const DB = 'dbz-recordings';
const VERSION = 1;
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: ['takeId', 'seq'] });
        if (!db.objectStoreNames.contains('takes')) db.createObjectStore('takes', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      const out = fn(s);
      t.oncomplete = () => resolve(out?.result ?? out ?? null);
      t.onerror = () => resolve(null);
      t.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

const all = (store) => tx(store, 'readonly', (s) => s.getAll()).then((r) => r || []);

export const takeStore = {
  addChunk: (chunk) => tx('chunks', 'readwrite', (s) => s.put(chunk)),
  allChunks: () => all('chunks'),
  clearChunks: async (takeId) => {
    const chunks = await all('chunks');
    await tx('chunks', 'readwrite', (s) => chunks.filter((c) => c.takeId === takeId).forEach((c) => s.delete([c.takeId, c.seq])));
  },
  putTake: (take) => tx('takes', 'readwrite', (s) => s.put(take)),
  allTakes: () => all('takes'),
  deleteTake: (id) => tx('takes', 'readwrite', (s) => s.delete(id)),
};
