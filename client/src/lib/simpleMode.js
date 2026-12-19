import { useSyncExternalStore } from 'react';
import { isNativeShell } from './nativeTabBar.js';

const key = 'dbz-simple-ios';
let enabled = false;
if (isNativeShell()) {
  try { enabled = localStorage.getItem(key) === '1'; } catch { /* nur für diese Sitzung */ }
  document.documentElement.classList.toggle(key, enabled);
}
const listeners = new Set();
function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export const simpleMode = () => enabled;
export const useSimpleMode = () => useSyncExternalStore(subscribe, simpleMode);
export function toggleSimpleMode() {
  enabled = !enabled;
  document.documentElement.classList.toggle(key, enabled);
  try { localStorage.setItem(key, enabled ? '1' : '0'); } catch { /* nur für diese Sitzung */ }
  listeners.forEach((notify) => notify());
}
