import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preferSimpleMode, sfSymbol, isNativeShell, nativeTabsPayload, activeTabIndex } from '../nativeTabBar.js';

test('Nur in der nativen iPhone-App gilt die echte Leiste', () => {
  assert.equal(isNativeShell({}), false);
  assert.equal(isNativeShell({ Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' } }), false);
  assert.equal(isNativeShell({ Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' } }), true);
  assert.equal(isNativeShell({ Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' } }), false);
});

test('Bereiche werden mit SF-Symbol, Pfad und Zähler übergeben', () => {
  const tabs = [{ to: '/dashboard', label: 'Start' }, { to: '/nachrichten', label: 'Nachrichten' }, { to: '/unbekannt', label: 'X' }];
  const p = nativeTabsPayload(tabs, 1, (t) => (t.to === '/nachrichten' ? 3 : undefined));
  assert.equal(p.active, 1);
  assert.deepEqual(p.tabs[0], { title: 'Start', symbol: 'house', path: '/dashboard', badge: 0 });
  assert.equal(p.tabs[1].badge, 3);
  assert.equal(p.tabs[2].symbol, 'circle');
  assert.equal(sfSymbol('/quran'), 'book.closed');
});

test('activeTabIndex: „Mehr“ bleibt aktiv, Unterseiten ohne eigenen Tab zählen zu „Mehr“', () => {
  const tabs = [{ to: '/dashboard' }, { to: '/unterricht' }, { to: '/aufgaben' }, { to: '/nachrichten' }, { to: '/mehr' }];
  assert.equal(activeTabIndex(tabs, '/mehr'), 4);
  assert.equal(activeTabIndex(tabs, '/kalender'), 4);
  assert.equal(activeTabIndex(tabs, '/aufgaben'), 2);
  assert.equal(activeTabIndex(tabs, '/dashboard'), 0);
  assert.equal(activeTabIndex([{ to: '/dashboard' }], '/kalender'), 0);
});

test('Kompatibilität für alte iPhones gilt nur in der App und respektiert die manuelle Wahl', () => {
  const ios = version => ({
    Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' },
    navigator: { userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS ${version} like Mac OS X) AppleWebKit/605.1.15` },
  });
  assert.equal(preferSimpleMode(ios('15_8_3'), null), true);
  assert.equal(preferSimpleMode(ios('16_7_4')), true);
  assert.equal(preferSimpleMode(ios('16_7_4'), '0'), false);
  assert.equal(preferSimpleMode(ios('17_0')), false);
  assert.equal(preferSimpleMode(ios('26_1'), '1'), true);
  assert.equal(preferSimpleMode({ navigator: ios('16_5').navigator }), false);
  assert.equal(preferSimpleMode({ ...ios('16_5'), navigator: { userAgent: 'iPhone16,1' } }), false);
});
