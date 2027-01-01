import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('Parallele Scans teilen einen Schreibauftrag, Demo und Folgerunde bleiben getrennt', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-qr-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  Object.assign(process.env, {DBZ_DATA_DIR:dir, SUPABASE_URL:'', SUPABASE_SERVICE_KEY:''});
  const {db, runInSandbox} = await import('../store.js');
  const write = t.mock.method(fs, 'writeFileSync');
  const scan = id => db.recordCheckin({id}, {entityId:id});
  const first = scan('one');
  assert.equal(first, scan('two'));
  assert.equal(first, db.pendingCheckins());
  assert.equal(db.all('attendance').length, 2);
  runInSandbox(() => {
    scan('demo');
    assert.equal(db.pendingCheckins(), null);
    assert.deepEqual(db.all('attendance'), [{id:'demo'}]);
  });
  await first;
  assert.equal(write.mock.callCount(),1);
  assert.equal(db.pendingCheckins(), null);
  await scan('three');
  const data = JSON.parse(fs.readFileSync(path.join(dir,'db.json'),'utf8'));
  assert.equal(write.mock.callCount(),2);
  assert.deepEqual(data.attendance.map(r=>r.id), ['one','two','three']);
  assert.deepEqual(data.audit_logs.map(r=>r.entityId), ['one','two','three']);
});
