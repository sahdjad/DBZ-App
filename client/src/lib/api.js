import {forgetAttendance} from './attendanceDrafts.js';
// Schmaler Fetch-Wrapper für die DBZ-App-API.

// Kaltstart des kostenlosen Servers: Die erste Anfrage nach einer Pause kann
// bis zu ~1 Minute dauern. Dauert etwas länger als 4 s, meldet die App das
// sichtbar ("Server startet …"); bricht die Verbindung dabei ab ("Load
// failed"), wird ein Lesezugriff automatisch wiederholt.
let slowCount = 0;
const slowListeners = new Set();
export function onServerSlow(fn) {
  slowListeners.add(fn);
  fn(slowCount > 0);
  return () => slowListeners.delete(fn);
}
function setSlow(delta) {
  const before = slowCount > 0;
  slowCount = Math.max(0, slowCount + delta);
  const now = slowCount > 0;
  if (before !== now) slowListeners.forEach((fn) => fn(now));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Kurzzeit-Speicher für bereits geladene Seiten-Daten -------------------
// Wer eine Seite erneut öffnet, sieht sofort den letzten Stand (kein Lade-
// Kringel); die Seite lädt wie bisher im Hintergrund neu und aktualisiert sich.
// Sicherheit: nur im Arbeitsspeicher (nie dauerhaft), immer an EINE angemeldete
// Person gebunden (Wechsel/Abmelden leert ihn sofort), Anmelde-Daten werden nie
// gespeichert. Jede Änderung (POST/PATCH/DELETE) leert ihn ebenfalls -- danach
// sieht man nie einen veralteten Stand der eigenen Aktion.
// Nur überschaubare Übersichten im RAM behalten, keine Detailverläufe,
// Einzeldateien, großen Muṣḥaf-Seiten oder kompletten Nachrichten.
const MAX_CACHED = 32;
const overview = new Set([
  '/dashboard', '/quran/surahs', '/quran/me', '/assignments', '/classes',
  '/sessions/today', '/school-days', '/school/today', '/leadership/overview',
  '/exams', '/me/attendance', '/org', '/rules',
  '/activities', '/surahs', '/protocols', '/review-queue',
  '/absence-requests', '/subjects', '/materials',
]);
function reusable(path) {
  return overview.has(path) || path.startsWith('/calendar?') ||
    /^\/(sessions\/[^/]+\/attendance|classes\/[^/]+\/sessions)$/.test(path);
}
const getCache = new Map();
const reads = new Map();
let epoch = 0;
// Nur gleichzeitig laufende, rein lesende Anfragen derselben Sitzung teilen.
// Berechtigungen können sich auch ohne Kontowechsel ändern (z. B. Ende
// einer Vertretung). Posteingänge nur während des Abrufs zusammenfassen.
const shareable = new Set(['/me/linked-accounts', '/badges', '/push/status', '/threads', '/broadcasts', '/notifications', '/announcements']);
function get(path) {
  if (!cacheOwner || (!shareable.has(path) && !reusable(path))) return request('GET', path);
  if (reads.has(path)) return reads.get(path);
  const task = request('GET', path).finally(() => {
    if (reads.get(path) === task) reads.delete(path);
  });
  reads.set(path, task);
  return task;
}
let cacheOwner = null;
// Reine Lese-Markierungen (und die einmalige Zustimmung / Einführung) ändern
// keine angezeigten Daten -> leeren den Speicher nicht.
const KEEPS_CACHE = /^\/(notifications\/read-route|quran\/last-read|push\/|recitation-sessions|me\/(consent|guide)$)/;
export function setCacheOwner(id) {
  const next = id || null;
  if (next !== cacheOwner) { forgetAttendance(Boolean(cacheOwner)); clearCache(); cacheOwner = next; }
}
/** Letzter geladener Stand eines GET-Pfads der aktuellen Person (oder null). */
export function peek(path) {
  if (!cacheOwner) return null;
  const hit = getCache.get(path);
  return hit && hit.owner === cacheOwner ? hit.data : null;
}
function remember(method, path, data, owner) {
  if (method !== 'GET') {
    if (!KEEPS_CACHE.test(path)) clearCache();
    return;
  }
  // Nur speichern, wenn die Anfrage noch von derselben Person stammt (eine
  // späte Antwort nach einem Kontowechsel wird verworfen).
  if (!owner || owner !== cacheOwner || !reusable(path) || data == null) return;
  getCache.delete(path);
  const cached = path === '/dashboard' ? { ...data, notifications: [], announcements: [] } : data;
  getCache.set(path, { owner: cacheOwner, data: cached });
  if (getCache.size > MAX_CACHED) getCache.delete(getCache.keys().next().value);
}

// Laufende Lese-Anfragen zählen: „Neu laden“ (Herunterziehen) wartet, bis die
// Seite ihre Daten geholt hat.
let inflight = 0;
const idleWaiters = new Set();
const settle = () => { if (inflight === 0) { idleWaiters.forEach((fn) => fn()); idleWaiters.clear(); } };
/** Wartet, bis keine Lese-Anfrage mehr läuft (höchstens `maxMs`). */
export function whenIdle(maxMs = 15000) {
  if (inflight === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); idleWaiters.delete(done); resolve(); };
    const timer = setTimeout(done, maxMs);
    idleWaiters.add(done);
  });
}
/** Kurzzeit-Speicher leeren (z. B. vor dem Neuladen einer Seite). */
export function clearCache() { epoch++; reads.clear(); getCache.clear(); }

async function request(method, path, body, isForm = false) {
  if (method === 'GET') inflight++;
  try {
    return await doRequest(method, path, body, isForm);
  } finally {
    if (method === 'GET') { inflight--; settle(); }
  }
}

// Auch ein abgebrochener Download nach Empfang der Kopfzeilen muss enden.
// Formulare und Uploads werden bei unklarem Ausgang niemals erneut versendet.
async function readAttempt(path, opts, session) {
  const early = session && globalThis.dbzStartup;
  if (early) delete globalThis.dbzStartup;
  const controller = new AbortController();
  const limit = session ? 15000 : path === '/auth/login' ? 30000 : 20000;
  const timer = setTimeout(() => controller.abort(), limit);
  try {
    const res = (early && await early) || await fetch('/api' + path, {
      ...opts, signal: controller.signal, cache: 'no-store',
    });
    if (res?.timedOut) throw new DOMException('Zeitüberschreitung', 'AbortError');
    const json = res.headers.get('content-type')?.includes('application/json');
    const data = json ? await res.json() : null;
    return { res, data };
  } finally { clearTimeout(timer); }
}

async function doRequest(method, path, body, isForm = false, background = false) {
  const owner = cacheOwner;
  const started = epoch;
  const opts = {
    method,
    credentials: 'include',
    headers: {},
  };
  if (body && isForm) {
    opts.body = body; // FormData
  } else if (body) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let marked = false;
  const slowTimer = background ? null : setTimeout(() => { if (!marked) { marked = true; setSlow(1); } }, 4000);
  let res, data;
  const read = method === 'GET';
  const session = read && path === '/auth/me';
  const delays = [500, 1500, 3000];
  try {
    for (let attempt = 0; ; attempt++) {
      const retry = read && !background && attempt < delays.length;
      try {
        if (read || path === '/auth/login' || path === '/push/device-status') {
          ({ res, data } = await readAttempt(path, opts, session));
        } else {
          res = await fetch('/api' + path, opts);
          data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null;
        }
        if (!retry || ![502, 503, 504].includes(res.status)) break;
      } catch (err) {
        if (!retry || err?.name === 'AbortError' || globalThis.navigator?.onLine === false) {
          const e = new Error(globalThis.navigator?.onLine === false ? 'Keine Internetverbindung' : 'Server nicht erreichbar – bitte gleich nochmal versuchen');
          e.network = true;
          throw e;
        }
      }
      await sleep(delays[attempt]);
      if (cacheOwner !== owner) throw new Error('Das Konto wurde gewechselt.');
    }
  } finally {
    clearTimeout(slowTimer);
    if (marked) setSlow(-1);
  }
  if (!res.ok) {
    const e = new Error(data?.error || `Fehler ${res.status}`);
    e.status = res.status;
    if ([502, 503, 504].includes(res.status)) e.network = true;
    throw e;
  }
  if (method !== 'GET' || started === epoch) remember(method, path, data, owner);
  return data;
}

export const api = {
  get,
  // Optionales Vorladen blockiert weder die Oberfläche noch die normalen Leseanfragen.
  prefetch: path => doRequest('GET', path, undefined, false, true),
  post: (p, b) => request('POST', p, b),
  patch: (p, b) => request('PATCH', p, b),
  del: (p, b) => request('DELETE', p, b),
  upload: (p, formData) => request('POST', p, formData, true),
  // Datei herunterladen, OHNE die App-Ansicht zu verlassen (wichtig auf iOS:
  // ein direkter <a href> zu einer Datei würde die Seite ersetzen).
  download: async (p, filename) => {
    const res = await fetch(`/api${p}`, { credentials: 'include' });
    if (!res.ok) throw new Error(`Download fehlgeschlagen (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'export';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  },
};
