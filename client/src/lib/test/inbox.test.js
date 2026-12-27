import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxDays, schoolTime } from '../inbox.js';
test('Schulzeit am Wechsel zur Sommerzeit, getrennte Geschwister und Tage', () => {
  const entry = (id,groupId,createdAt='2026-03-28T23:10:00Z',type='message') => ({id,groupId,createdAt,type});
  const days = inboxDays([entry(1,'a'),entry(2,'b'),entry(3,'a'),entry(4,'a',undefined,'family_review'),entry(5,'a','2026-03-28T22:59:00Z')],new Date('2026-03-29T21:40:00Z'));
  assert.deepEqual(days.map(d=>d.label), ['Heute','Gestern']);
  assert.deepEqual(days[0].groups.map(g=>g.map(x=>x.id)),[[1,3],[2],[4]]);
  assert.equal(schoolTime('2026-03-29T01:10:00Z'),'03:10');
});
