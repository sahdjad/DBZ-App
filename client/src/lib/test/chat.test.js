// Chat-Darstellung: Tagestrenner, Gruppen, Farben.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutMessages, nameColor, STAFF_HUES, LEARNER_HUES, initials } from '../chat.js';

const at = (d, hm) => new Date(`${d}T${hm}:00`).toISOString();
const msgs = [
  { id: 1, senderId: 'a', createdAt: at('2026-12-10', '09:00') },
  { id: 2, senderId: 'a', createdAt: at('2026-12-10', '09:02') },
  { id: 3, senderId: 'b', createdAt: at('2026-12-10', '09:03') },
  { id: 4, senderId: 'b', createdAt: at('2026-12-10', '09:30') }, // > 5 min: neue Gruppe
  { id: 5, senderId: 'b', createdAt: at('2026-12-11', '08:00') }, // neuer Tag
  { id: 6, senderId: 'b', createdAt: at('2026-12-11', '08:01'), recalled: true },
];

test('Tagestrenner und Gruppen aufeinanderfolgender Nachrichten', () => {
  const out = layoutMessages(msgs, 'b');
  assert.deepEqual(out.map((x) => (x.type === 'day' ? `T:${x.key}` : `${x.m.id}${x.first ? 'F' : ''}${x.last ? 'L' : ''}${x.mine ? 'm' : ''}`)),
    ['T:2026-12-10', '1F', '2L', '3FLm', '4FLm', 'T:2026-12-11', '5FLm', '6FLm']);
});

test('Farben: stabil je Person, Lehrkräfte und Schüler aus getrennten Familien', () => {
  assert.equal(nameColor('u1', 'staff'), nameColor('u1', 'staff'));
  assert.ok(STAFF_HUES.includes(nameColor('u1', 'staff')));
  assert.ok(LEARNER_HUES.includes(nameColor('u1', 'student')));
  assert.ok(STAFF_HUES.every((c) => !LEARNER_HUES.includes(c)));
});

test('Initialen', () => {
  assert.equal(initials('Yusuf Demir'), 'YD');
  assert.equal(initials('Amina (Eltern)'), 'A');
  assert.equal(initials('Klassenleitung 3a · Ustadh Yunus'), 'KY');
});
