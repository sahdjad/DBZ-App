import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pendingFor,
  queueAttendance,
  discardAttendance,
  syncAttendance,
  forgetAttendance,
} from '../attendanceDrafts.js';

test('Offline bleibt die ursprüngliche Versionsnummer erhalten. Eine neue Änderung übersteht eine alte Antwort.', async () => {
  forgetAttendance();
  const a = { sessionId: 'a', studentId: 's', actor: 't', status: 'present', version: 'open' };
  queueAttendance(a);
  const updated = queueAttendance({ ...a, status: 'late', version: 'new', minutesLate: 8 });
  assert.equal(pendingFor('a').length, 1);
  assert.equal(updated.version, 'open');
  await syncAttendance('a', async (body) => {
    assert.equal(body.minutesLate, 8);
    assert.equal(body.actor, 't');
    assert.equal(body.offline, true);
    queueAttendance({ ...a, status: 'remote' });
  });
  assert.equal(pendingFor('a')[0].status, 'remote');
  discardAttendance(updated);
  assert.equal(pendingFor('a').length, 1);
  const error = new Error('Konflikt');
  const failure = await syncAttendance('a', async () => {
    throw error;
  });
  assert.equal(failure.error, error);
  assert.equal(pendingFor('a').length, 1);
  await syncAttendance('a', async () => {});
  assert.equal(pendingFor('a').length, 0);
});
test('Vormerkungen sind je Stunde getrennt. Kontowechsel leert auch wartende Übertragungen.', async () => {
  for (const sessionId of ['a', 'b'])
    for (const studentId of ['s1', 's2'])
      queueAttendance({ sessionId, studentId, actor: 't', version: 'open', status: 'late' });
  let calls = 0;
  await syncAttendance('a', async () => {
    calls++;
    forgetAttendance();
  });
  assert.equal(calls, 1);
  assert.equal(pendingFor('a').length + pendingFor('b').length, 0);
});
