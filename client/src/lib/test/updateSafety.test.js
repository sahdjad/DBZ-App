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
