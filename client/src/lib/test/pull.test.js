// Herunterziehen zum Neuladen: Gummiband-Verhalten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pullDistance, PULL_THRESHOLD, PULL_MAX } from '../pull.js';

test('folgt dem Finger anfangs fast 1:1, dann mit Widerstand, nie über das Maximum', () => {
  assert.equal(pullDistance(0), 0);
  assert.equal(pullDistance(-30), 0);
  assert.ok(pullDistance(10) > 9.5 && pullDistance(10) <= 10);
  assert.ok(pullDistance(200) < 200 && pullDistance(200) > pullDistance(150));
  assert.ok(pullDistance(10000) <= PULL_MAX);
});

test('Schwelle ist mit einem normalen Zug erreichbar', () => {
  let dy = 0;
  while (pullDistance(dy) < PULL_THRESHOLD) dy += 1;
  assert.ok(dy > PULL_THRESHOLD && dy < 130, `Fingerweg ${dy}px`);
});
