import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStudents } from '../studentCsv.js';

test('Schülerliste erkennt Excel- und Numbers-CSV mit Umlauten, Anführungszeichen und Komma', () => {
  const rows = [{ name: 'Ali, Ümit', email: 'ali@example.org' }];
  assert.deepEqual(parseStudents('\uFEFFName;E-Mail\r\nAli, Ümit;Ali@example.org\r\n'), rows);
  assert.deepEqual(parseStudents('"Name","Email"\n"Ali, Ümit","Ali@example.org"'), rows);
});

test('Schülerliste weist doppelte, unvollständige oder ungeeignete Daten vor dem Upload zurück', () => {
  for (const bad of ['=1;a@example.org','x;?','"x;y@example.org','a;b@example.org;admin','a;b@example.org\nx;B@example.org', 'a;b@example.org\n\nc;a@example.org'])
    assert.throws(() => parseStudents('Name;E-Mail\n' + bad));
  assert.throws(() => parseStudents('Name;E-Mail\na;b@example.org', [{email:'B@example.org'}]));
});
