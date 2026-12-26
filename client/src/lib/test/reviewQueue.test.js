// Korrektur-Eingang: Filter, Tagesgruppen, nächste offene Abgabe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterQueue, groupByDay, nextOpen, dayLabel, dayKey, isLate } from '../reviewQueue.js';

const at = (d, h = 10) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00`).toISOString();
const list = [
  { id: 'a', status: 'submitted', classId: 'k1', assignmentId: 'h1', studentName: 'Yusuf', assignmentTitle: 'Al-Fatiha', submittedAt: at('2026-12-09', 18) },
  { id: 'b', status: 'passed', classId: 'k1', assignmentId: 'h1', studentName: 'Amina', assignmentTitle: 'Al-Fatiha', submittedAt: at('2026-12-09', 9) },
  { id: 'c', status: 'submitted', classId: 'k2', assignmentId: 'h2', studentName: 'Bilal', assignmentTitle: 'An-Nas', submittedAt: at('2026-12-10', 8) },
  { id: 'd', status: 'submitted', classId: 'k1', assignmentId: 'h2', studentName: 'Maryam', assignmentTitle: 'An-Nas', submittedAt: at('2026-12-08', 20) },
];

test('Filter: offen/bewertet, Klasse, Hausaufgabe, Name', () => {
  assert.deepEqual(filterQueue(list).map((s) => s.id), ['a', 'c', 'd']);
  assert.deepEqual(filterQueue(list, { status: 'done' }).map((s) => s.id), ['b']);
  assert.deepEqual(filterQueue(list, { status: 'all', classId: 'k1' }).map((s) => s.id), ['a', 'b', 'd']);
  assert.deepEqual(filterQueue(list, { assignmentId: 'h2' }).map((s) => s.id), ['c', 'd']);
  assert.deepEqual(filterQueue(list, { status: 'all', query: ' maRY ' }).map((s) => s.id), ['d']);
  assert.deepEqual(filterQueue(list, { query: 'nas' }).map((s) => s.id), ['c', 'd']);
});

test('Gruppen nach Abgabetag, älteste zuerst oder neueste zuerst', () => {
  const oldest = groupByDay(filterQueue(list, { status: 'all' }));
  assert.deepEqual(oldest.map((g) => g.key), ['2026-12-08', '2026-12-09', '2026-12-10']);
  assert.deepEqual(oldest[1].items.map((s) => s.id), ['b', 'a']);
  const newest = groupByDay(list, 'newest');
  assert.deepEqual(newest.map((g) => g.key), ['2026-12-10', '2026-12-09', '2026-12-08']);
  assert.deepEqual(newest[1].items.map((s) => s.id), ['a', 'b']);
});

test('Nach dem Bewerten: nächste offene Abgabe, am Ende von vorn, sonst keine', () => {
  const ordered = groupByDay(list).flatMap((g) => g.items); // d, b, a, c
  assert.equal(nextOpen(ordered, 'd').id, 'a');
  assert.equal(nextOpen(ordered, 'a').id, 'c');
  assert.equal(nextOpen(ordered, 'c').id, 'd');
  assert.equal(nextOpen(ordered, 'x').id, 'd');
  assert.equal(nextOpen(ordered.filter((s) => s.id === 'b' || s.id === 'a'), 'a'), null);
});

test('Tagesüberschrift und verspätete Abgabe', () => {
  const now = new Date('2026-12-11T12:00:00');
  assert.equal(dayLabel(dayKey(now), now), 'Heute');
  assert.equal(dayLabel('2026-12-10', now), 'Gestern');
  assert.equal(dayLabel('2026-12-08', now), 'Dienstag, 8. Dezember');
  assert.equal(dayLabel('2025-12-08', now), 'Montag, 8. Dezember 2025');
  assert.equal(isLate({ assignmentDueAt: at('2026-12-09', 12), submittedAt: at('2026-12-09', 13) }), true);
  assert.equal(isLate({ assignmentDueAt: at('2026-12-09', 12), submittedAt: at('2026-12-09', 11) }), false);
  assert.equal(isLate({ assignmentDueAt: null, submittedAt: at('2026-12-09') }), false);
});

test('Zeitversatz ändert die Reihenfolge von Abgabe und Frist nicht', () => {
  assert.equal(isLate({ assignmentDueAt: '2026-07-14T16:30:00Z', submittedAt: '2026-07-14T18:15:00+02:00' }), false);
  assert.equal(isLate({ assignmentDueAt: '2026-07-14T18:00:00+02:00', submittedAt: '2026-07-14T16:01:00Z' }), true);
});
