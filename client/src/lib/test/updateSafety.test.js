import test from 'node:test';
import assert from 'node:assert/strict';
import { applyUpdate } from '../update.js';

test('Update wartet bei laufender Aufnahme, auch nach Rückkehr in die App', async () => {
  const calls = [];
  globalThis.document = {querySelector: selector => selector === '[data-dbz-recording="true"]' ? {} : null};
  globalThis.window = {alert: msg => calls.push(msg)};
  assert.equal(await applyUpdate('123'), false);
  assert.equal(calls.length, 0);
  assert.equal(await applyUpdate('123', true), false);
  assert.equal(calls.length, 1);
});

test('Versionsanzeige berücksichtigt den Berliner Kalendertag in Sommer und Winter', async () => {
  const { buildLabel } = await import('../update.js');
  assert.match(buildLabel('20261222232000'), /23\.12\.2026.*00:20/);
  assert.match(buildLabel('20260630224500'), /01\.07\.2026.*00:45/);
  assert.equal(buildLabel('dev'), 'dev');
});

test('Eine ausbleibende Versionsantwort blockiert weder die nächste Prüfung noch die manuelle Suche', async t => {
  const { fetchLatestBuild } = await import('../update.js');
  let signal;
  let timeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    assert.equal(ms, 8000);
    timeout = callback;
  });
  const network = t.mock.method(globalThis, 'fetch', async (_, options) => {
    signal = options.signal;
    return { ok: true, json: () => new Promise(() => {}) };
  });
  const first = fetchLatestBuild();
  assert.equal(first, fetchLatestBuild());
  await Promise.resolve();
  timeout();
  assert.equal(await first, null);
  assert.ok(signal.aborted);
  for (const build of ['dev', '20260230001000', null, 123, '20261224010000']) {
    network.mock.mockImplementation(async () => ({ ok: true, json: async () => ({ build }) }));
    assert.equal(await fetchLatestBuild(), build === '20261224010000' ? build : null);
  }
  assert.equal(network.mock.callCount(), 6);
});

test('Automatische Aktualisierung wartet während Eingaben, Dialogen und im Hintergrund', async () => {
  for (const state of [{ hidden: true }, { activeElement: { matches: () => true } },
    { querySelector: selector => selector.includes('aria-modal') ? {} : null }]) {
    globalThis.document = { querySelector: () => null, ...state };
    assert.equal(await applyUpdate('20261224001000'), false);
  }
});

test('Ein hängender Service Worker lässt die App nicht im Update-Bildschirm stehen', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else delete globalThis.navigator;
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { serviceWorker: { getRegistration: () => new Promise(() => {}) } },
  });
  const timers = [];
  let reloads = 0;
  let splash;
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => timers.push({ fn, ms }));
  globalThis.window = { location: { reload() { reloads++; } } };
  globalThis.document = {
    querySelector: () => null, getElementById: () => splash, createElement: () => ({ setAttribute() {} }),
    body: { appendChild(el) { splash = el; } },
  };
  const updating = applyUpdate('20261224001000', true);
  assert.equal(await applyUpdate('20261224001000', true), true);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 2500);
  timers[0].fn();
  assert.equal(await updating, true);
  assert.equal(timers.length, 2);
  assert.equal(timers[1].ms, 900);
  timers[1].fn();
  assert.equal(reloads, 1);
});
