import { test } from 'node:test';
import assert from 'node:assert/strict';

test('In der nativen App läuft die Haptik über die Taptic Engine (Capacitor)', async () => {
  const calls = [];
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.window = { Capacitor: { isNativePlatform: () => true, Plugins: { Haptics: {
    impact: (o) => calls.push(['impact', o.style]),
    notification: (o) => calls.push(['notification', o.type]),
  } } } };
  const { haptic } = await import('../haptics.js');
  haptic();
  await new Promise((r) => setTimeout(r, 70));
  haptic('success');
  assert.deepEqual(calls, [['impact', 'LIGHT'], ['notification', 'SUCCESS']]);
  delete globalThis.window;
  delete globalThis.localStorage;
});
