import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GUIDE_ROLES, guideFor, guideKeyFor } from '../guide.js';

test('Alle sieben Rollen erhalten ihre eigene Einführung und nur die Administration erklärt Mehrfachrollen', () => {
  const keys = ['leitung','super_admin','klassenlehrer','vertretung','schueler','klassensprecher','eltern'].map(guideKeyFor);
  assert.equal(new Set(keys).size, 7);
  assert.deepEqual(new Set(keys), new Set(GUIDE_ROLES));
  const steps = role => guideFor(guideKeyFor(role)).steps;
  assert.ok(steps('super_admin').some(s => s.title === 'Rollen zuweisen'));
  assert.ok(steps('leitung').every(s => !['Rollen zuweisen','Sicherung'].includes(s.title)));
  assert.ok(steps('vertretung').every(s => !['/admin','/leitung'].includes(s.to)));
  assert.ok(steps('vertretung').some(s => s.to === '/korrektur'));
});
