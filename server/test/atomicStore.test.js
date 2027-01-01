import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('Fehler beim Ersetzen lässt den letzten lokalen Datenstand lesbar', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-save-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  Object.assign(process.env, {DBZ_DATA_DIR:dir, SUPABASE_URL:'', SUPABASE_SERVICE_KEY:''});
  const {db} = await import('../store.js');
  const read = () => JSON.parse(fs.readFileSync(path.join(dir,'db.json'),'utf8')).users;
  db.insert('users',{id:'a'});
  const rename = t.mock.method(fs,'renameSync', () => { throw new Error('Testabbruch'); });
  const log = t.mock.method(console,'error', () => {});
  db.insert('users',{id:'b'});
  assert.equal(log.mock.callCount(),1);
  assert.deepEqual(read().map(u => u.id),['a']);
  assert.ok(!fs.readdirSync(dir).some(f => f.endsWith('.tmp')));
  rename.mock.restore();
  db.commit();
  assert.deepEqual(read().map(u => u.id),['a','b']);
});
