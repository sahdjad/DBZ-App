// Hausaufgaben-Aufnahmen: Format, Zeit, Wiederherstellen von Teilstücken,
// nur eigene Aufnahmen sichtbar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickMime, extFor, mmss, groupChunks, visibleTakes, expiredTakes, MAX_AGE_MS } from '../recording.js';

test('Format: iPhone bekommt mp4, sonst webm; Dateiendung passend', () => {
  assert.equal(pickMime((t) => t === 'audio/mp4'), 'audio/mp4');
  assert.equal(pickMime((t) => t.startsWith('audio/webm')), 'audio/webm;codecs=opus');
  assert.equal(pickMime(() => false), '');
  assert.equal(extFor('audio/mp4'), 'm4a');
  assert.equal(extFor('audio/webm;codecs=opus'), 'webm');
  assert.equal(extFor('audio/ogg'), 'ogg');
});

test('Zeitanzeige', () => {
  assert.equal(mmss(0), '0:00');
  assert.equal(mmss(65.7), '1:05');
  assert.equal(mmss(-3), '0:00');
});

test('Teilstücke werden je Aufnahme in richtiger Reihenfolge zusammengesetzt', () => {
  const c = (takeId, seq) => ({ takeId, seq, blob: `${takeId}${seq}`, assignmentId: 'a1', userId: 'u1', mime: 'audio/mp4', startedAt: 't' });
  const out = groupChunks([c('t1', 2), c('t2', 0), c('t1', 0), c('t1', 1)]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.find((t) => t.takeId === 't1').parts, ['t10', 't11', 't12']);
  assert.deepEqual(out.find((t) => t.takeId === 't2').parts, ['t20']);
  assert.equal(out[0].assignmentId, 'a1');
});

test('Nur eigene, frische Aufnahmen sichtbar; alte werden aufgeräumt', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const t = (id, userId, ageMs) => ({ id, userId, createdAt: new Date(now - ageMs).toISOString() });
  const takes = [t('a', 'u1', 1000), t('b', 'u2', 1000), t('c', 'u1', MAX_AGE_MS + 1)];
  assert.deepEqual(visibleTakes(takes, 'u1', now).map((x) => x.id), ['a']);
  assert.deepEqual(expiredTakes(takes, now).map((x) => x.id), ['c']);
});
