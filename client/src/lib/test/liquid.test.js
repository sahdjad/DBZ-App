import { test } from 'node:test';
import assert from 'node:assert/strict';
import { springStep, springAtRest, project, rubberband, clampRubber, stretch, nearestIndex } from '../liquid.js';

test('Feder kommt am Ziel zur Ruhe, mit leichtem Überschwingen bei Dämpfung < 1', () => {
  let s = { x: 0, v: 0 };
  let max = 0;
  for (let i = 0; i < 240 && !(i > 5 && springAtRest(s, 100)); i++) { s = springStep(s, 100, 1 / 120); max = Math.max(max, s.x); }
  assert.ok(springAtRest(s, 100), 'ruht');
  assert.ok(max > 100 && max < 110, `leichtes Überschwingen (${max.toFixed(1)})`);
  let c = { x: 0, v: 0 };
  let maxC = 0;
  for (let i = 0; i < 400; i++) { c = springStep(c, 100, 1 / 120, { damping: 1 }); maxC = Math.max(maxC, c.x); }
  assert.ok(maxC <= 100.01, 'kritisch gedämpft: kein Überschwingen');
});

test('Schwung, Gummiband und Dehnung', () => {
  assert.ok(Math.abs(project(1000) - 499) < 1);
  assert.equal(project(0), 0);
  assert.ok(Math.abs(rubberband(100, 80)) < 100 && rubberband(100, 80) > 0);
  assert.ok(rubberband(-50, 80) < 0);
  assert.equal(clampRubber(50, 0, 100, 80), 50);
  assert.ok(clampRubber(150, 0, 100, 80) < 150 && clampRubber(150, 0, 100, 80) > 100);
  assert.deepEqual(stretch(0), { sx: 1, sy: 1 });
  assert.ok(stretch(5000).sx <= 1.3 && stretch(5000).sy < 1);
  assert.equal(nearestIndex(130, 70, 5), 2);
  assert.equal(nearestIndex(-40, 70, 5), 0);
  assert.equal(nearestIndex(900, 70, 5), 4);
});
