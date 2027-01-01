import { test } from 'node:test';
import assert from 'node:assert/strict';
import { menuMatches } from '../menuSearch.js';

test('Menüsuche berücksichtigt nur verfügbare Ziele und verbindet Suchbegriffe', () => {
  const student = [{to:'/quran', label:"Qur'an"}, {to:'/checkin',label:'Einchecken'}, {to:'/aufgaben',label:'Aufgaben'}];
  const groups = {'/checkin':'Unterricht','/quran':'Lernen'};
  const search = term => menuMatches(student,term,groups).map(item=>item.to);
  for (const word of ['quran','Koran', 'tartil', 'Lernen Qur’an', 'القرآن']) assert.deepEqual(search(word), ['/quran']);
  assert.deepEqual(search('QR Code'), ['/checkin']);
  assert.deepEqual(search('hausaufgaben'), ['/aufgaben']);
  assert.deepEqual(search('Verwaltung'), []);
  assert.deepEqual(search('QR Chat'), []);
});
