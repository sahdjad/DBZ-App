import { useSyncExternalStore } from 'react';
import { isNativeShell, preferSimpleMode } from './nativeTabBar.js';

const key = 'dbz-simple-ios';
let enabled = false;
let tabFallback = false;
if (isNativeShell()) {
  let saved;
  try { saved = localStorage.getItem(key); } catch { /* nur für diese Sitzung */ }
  enabled = preferSimpleMode(window, saved);
  document.documentElement.classList.toggle(key, enabled);
}
const listeners = new Set();
function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export const simpleMode = () => enabled;
export const useSimpleMode = () => useSyncExternalStore(subscribe, simpleMode);
// Eine ausgefallene Leiste gilt nur für die laufende Sitzung. Anders als die
// manuelle Auswahl des Kompatibilitätsmodus bleibt sie nicht gespeichert.
export const useTabFallback = () => useSyncExternalStore(subscribe, () => tabFallback);
export const usingWebTabs = () => enabled || tabFallback;
export function setTabFallback(value) {
  if (tabFallback === value) return;
  tabFallback = value;
  document.documentElement.toggleAttribute('data-dbz-tab-fallback', value);
  listeners.forEach((notify) => notify());
}
export function toggleSimpleMode() {
  enabled = !enabled;
  tabFallback = false;
  document.documentElement.removeAttribute('data-dbz-tab-fallback');
  document.documentElement.classList.toggle(key, enabled);
  try { localStorage.setItem(key, enabled ? '1' : '0'); } catch { /* nur für diese Sitzung */ }
  listeners.forEach((notify) => notify());
}
