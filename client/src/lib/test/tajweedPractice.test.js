import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { practiceRules } from '../recitation/tajweedPractice.js';
import { verseWords } from '../recitation/similarAyat.js';

test('62:2 Ghunna und Qalqala nur aus geschriebenen Zeichen, mit echter Wortnummer',()=>{
  const page = JSON.parse(fs.readFileSync(new URL('../../../public/mushaf/qpc-v2/pages/553.json',import.meta.url)));
  const rules = practiceRules(verseWords(page,[62,2]));
  assert.deepEqual(rules.map(r=>r.name),['Ghunna','Qalqala']);
  assert.equal(rules[0].examples[0].number,5);
  assert.equal(rules[1].examples[0].number,18);
  assert.deepEqual(practiceRules(['مِنْ','قَالَ','ٱلَّذِى','أَحَدٌ']),[]);
});
