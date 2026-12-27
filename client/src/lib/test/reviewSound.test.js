import test from 'node:test';
import assert from 'node:assert/strict';
import {peaks, waveform} from '../reviewSound.js';

test('Wellenform berücksichtigt negative Spitzen und das letzte Sample', () => {
  assert.deepEqual(peaks([0,-0.75,0.5,0.125,1],2),[0.75,1]);
  assert.deepEqual(peaks([],3),[0,0,0]);
});
test('Unbekannte oder sehr lange Aufnahmen werden nicht zusätzlich geladen', async () => {
  for (const duration of [Infinity, NaN, 0, 301]) await assert.rejects(waveform('',duration));
});
