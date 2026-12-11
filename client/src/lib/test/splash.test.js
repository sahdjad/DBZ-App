// Start-Bildschirm: HTML-Start (index.html) und React-Start (App.jsx) haben
// denselben Aufbau – beim Übergang springt nichts. Farbschema wird vorher gesetzt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../../App.jsx', import.meta.url), 'utf8');
const classesIn = (s) => [...s.matchAll(/class(?:Name)?="([^"]+)"/g)].map((m) => m[1]).filter((c) => ['dbz-splash', 'sx', 'glass', 'tile', 'track', 'nm'].includes(c));

test('gleicher Aufbau im HTML- und React-Start', () => {
  const bootHtml = html.slice(html.indexOf('<div id="root">'), html.indexOf('<script type="module"'));
  const splash = app.slice(app.indexOf('function Splash()'), app.indexOf('function Protected('));
  assert.deepEqual(classesIn(bootHtml), ['dbz-splash', 'sx', 'glass', 'tile', 'track', 'nm']);
  assert.deepEqual(classesIn(splash), classesIn(bootHtml));
});

test('Farbschema vor dem ersten Bild, mittig per Raster, Bewegung reduzierbar', () => {
  assert.match(html, /<script src="\/boot-theme\.js"><\/script>[\s\S]*<\/head>/);
  assert.match(html, /\.dbz-splash\{[^}]*position:fixed;inset:0;[^}]*display:grid;place-items:center/);
  assert.match(html, /html\.dark \.dbz-splash\{/);
  assert.match(html, /prefers-reduced-motion:reduce/);
  assert.doesNotMatch(html, /<script>(?!<)/); // keine eingebetteten Skripte (Sicherheitsrichtlinie)
});
