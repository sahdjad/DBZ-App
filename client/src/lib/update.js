// Selbst-Aktualisierung der App. Eine auf dem Home-Bildschirm installierte
// App lädt sonst nie neu (sie wird nur aus dem Hintergrund geholt) und bliebe
// auf alten Versionen hängen. Ablauf:
//  - beim Start, beim Zurückholen aus dem Hintergrund und alle 10 Minuten
//    /api/version mit der eigenen Build-Kennung vergleichen;
//  - gibt es eine neuere Version, wird sie hinter dem DBZ-Logo geladen
//    ("DBZ wird aktualisiert …") – sofort beim Start/Zurückholen, sonst über
//    einen Hinweis mit Knopf (damit nichts mitten im Tippen verloren geht).
/* global __BUILD_ID__ */
export const BUILD = typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : 'dev';

// Vite erzeugt die Kennung in UTC. Im Konto gilt wie im Kalender Berliner Zeit.
function buildTime(build) {
  if (typeof build !== 'string' || !/^\d{14}$/.test(build)) return null;
  const date = new Date(build.replace(/^(....)(..)(..)(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6Z'));
  if (Number.isNaN(date.getTime()) || date.toISOString().replace(/\D/g, '').slice(0, 14) !== build) return null;
  return date;
}

export function buildLabel(build = BUILD) {
  const date = buildTime(build);
  return date ? date.toLocaleString('de-DE', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  }) + ' Uhr' : build;
}

// Bei schlechter Verbindung auch dann zurückkehren, wenn das WebView einen
// Abbruch erst spät bemerkt oder der Service Worker überhaupt nicht antwortet.
async function bounded(work, ms) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      new Promise(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, ms);
      }),
      work(controller.signal),
    ]);
  } catch { return null; }
  finally { clearTimeout(timer); }
}

let pendingVersion;
export function fetchLatestBuild() {
  pendingVersion ??= bounded(async signal => {
    const r = await fetch('/api/version', { cache: 'no-store', credentials: 'same-origin', signal });
    if (!r.ok) return null;
    const { build } = await r.json();
    return buildTime(build) ? build : null;
  }, 8000).finally(() => { pendingVersion = undefined; });
  return pendingVersion;
}

const ATTEMPT_KEY = 'dbz-update-attempt';

function showUpdateScreen() {
  if (document.getElementById('dbz-updating')) return;
  // Gleiche Gestaltung wie der Start-Bildschirm (Klassen aus index.html).
  const el = document.createElement('div');
  el.id = 'dbz-updating';
  el.className = 'dbz-splash';
  el.setAttribute('role', 'status');
  el.innerHTML = '<div class="sx"><div class="glass"><div class="tile"><img src="/logo.png" alt=""/></div></div><div class="track"><i></i></div>'
    + '<b class="upd">DBZ wird aktualisiert …</b></div><div class="nm">Deen Bildungszentrum</div>';
  document.body.appendChild(el);
}

// Neue Version jetzt laden (hinter dem DBZ-Logo).
export function recordingActive() {
  return !!document.querySelector('[data-dbz-recording="true"]');
}

export async function applyUpdate(latest, manual = false) {
  if (recordingActive()) {
    if (manual) window.alert('Beende zuerst deine Aufnahme oder Tartil-Übung.');
    return false;
  }
  if (!manual && (document.hidden || document.activeElement?.matches('input, textarea, [contenteditable=true]')
      || document.querySelector('[aria-modal="true"], [data-dbz-fullscreen]'))) return false;
  if (document.getElementById('dbz-updating')) return true;
  // Schutz vor Endlos-Schleifen: dieselbe Version höchstens einmal pro Sitzung erzwingen.
  try {
    if (!manual && latest && sessionStorage.getItem(ATTEMPT_KEY) === latest) return false;
    if (latest) sessionStorage.setItem(ATTEMPT_KEY, latest);
  } catch { /* egal */ }
  showUpdateScreen();
  await bounded(async signal => {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (!reg || signal.aborted) return;
    await reg.update();
    if (!signal.aborted) reg.waiting?.postMessage({ type: 'SKIP_WAITING' });
  }, 2500);
  setTimeout(() => window.location.reload(), 900);
  return true;
}

// Startet die Überwachung. onAvailable(latest) wird aufgerufen, wenn während
// der Nutzung eine neue Version erscheint (Hinweis anzeigen).
export function startUpdateWatcher(onAvailable) {
  if (BUILD === 'dev') return () => {};
  let checking = false;
  let stopped = false;
  const check = async (mode) => {
    if (checking) return;
    checking = true;
    const latest = await fetchLatestBuild();
    checking = false;
    if (stopped || !latest || latest === BUILD) return;
    if (mode !== 'tick' && !document.hidden && await applyUpdate(latest)) return;
    onAvailable?.(latest);
  };
  check('start');
  const onVis = () => { if (document.visibilityState === 'visible') check('resume'); };
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('pageshow', onVis);
  const updated=()=>check('tick');
  navigator.serviceWorker?.addEventListener('controllerchange',updated);
  const t = setInterval(() => { if (document.visibilityState === 'visible') check('tick'); }, 10 * 60 * 1000);
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('pageshow', onVis);
    navigator.serviceWorker?.removeEventListener('controllerchange',updated);
    clearInterval(t);
  };
}
