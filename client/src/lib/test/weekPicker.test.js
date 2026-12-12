import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isoWeek, mondayOfKey, schoolYearStart, weekNumbers, buildMonths } from '../weekPicker.js';

test('Kalenderwoche nach ISO 8601 und Montag der Woche', () => {
  assert.equal(isoWeek('2026-12-07'), 50);
  assert.equal(isoWeek('2026-12-31'), 53); // 2026 hat 53 Wochen
  assert.equal(isoWeek('2027-01-04'), 1);
  assert.equal(isoWeek('2026-09-07'), 37);
  assert.equal(mondayOfKey('2026-12-13'), '2026-12-07'); // Sonntag gehört zur Woche davor
  assert.equal(mondayOfKey('2026-12-07'), '2026-12-07');
});

test('Schuljahr beginnt am 1. September', () => {
  assert.equal(schoolYearStart('2026-12-12'), '2026-09-01');
  assert.equal(schoolYearStart('2027-03-01'), '2026-09-01');
  assert.equal(schoolYearStart('2026-09-01'), '2026-09-01');
});

test('Wochen mit Hausaufgaben werden durchgezählt', () => {
  const n = weekNumbers([{ start: '2026-09-14', count: 1 }, { start: '2026-09-07', count: 2 }, { start: '2026-10-05', count: 1 }]);
  assert.deepEqual(n, { '2026-09-07': 1, '2026-09-14': 2, '2026-10-05': 3 });
});

test('Monate mit Wochen-Zeilen von September bis Dezember', () => {
  const months = buildMonths('2026-09-01', '2026-12-12', { '2026-09-07': 2 });
  assert.deepEqual(months.map((m) => m.key), ['2026-09', '2026-10', '2026-11', '2026-12']);
  const sep = months[0];
  assert.equal(sep.weeks[0].start, '2026-08-31'); // 1.9.2026 ist ein Dienstag
  assert.equal(sep.weeks[0].days[0].inMonth, false);
  assert.equal(sep.weeks[1].count, 2);
  assert.ok(sep.weeks.every((w) => w.days.length === 7));
  const dec = months[3];
  assert.equal(dec.weeks.at(-1).start, '2026-12-28');
});
