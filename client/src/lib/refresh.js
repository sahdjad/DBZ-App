// „Seite neu laden“ ohne App-Neustart: Die aktuelle Seite wird neu aufgebaut
// und holt ihre Daten frisch vom Server (Kurzzeit-Speicher wird geleert).
import { useSyncExternalStore } from 'react';
import { clearCache } from './api.js';

let version = 0;
let pending = false;
const listeners = new Set();
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function requestRefresh() {
  clearCache();
  pending = true;
  version += 1;
  listeners.forEach((fn) => fn());
  // Neue Programmversion bereit? Dann wird sie beim nächsten Start geladen.
  try { navigator.serviceWorker?.getRegistration?.().then((r) => r?.update?.()).catch(() => {}); } catch { /* egal */ }
}
/** Wurde gerade neu geladen? Liefert true genau einmal (für die Lade-Anzeige). */
export function takePendingRefresh() {
  const was = pending;
  pending = false;
  return was;
}
export const useRefreshVersion = () => useSyncExternalStore(subscribe, () => version, () => version);
