import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pack, inspect } from '../archive.js';

test('Archiv prüft und extrahiert Anhänge, verweigert beschädigte Archive und Überschreiben', async t => {
  const root = await mkdtemp(join(tmpdir(),'dbz-archive-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const archive = join(root,'backup'), dest = join(root,'restored');
  const password = 'Testpasswort für das lokale Testarchiv';
  const file = { filename:'file_abc_123.pdf', size:3 };
  const db = {users:[{id:'sample'}],materials:[file,file],file_trash:[{filename:'file_abc_456'}]};
  assert.equal(await pack(db,archive,password,async () => Buffer.from('PDF')),1);
  const {backupProblems}=await import('../backup.js');
  await assert.rejects(inspect(archive,password,undefined,backupProblems),/wiederherstellbaren/);
  assert.equal(await inspect(archive,password,dest),1);
  assert.deepEqual(JSON.parse(await readFile(join(dest,'db.json'))),db);
  assert.equal(await readFile(join(dest,'uploads',file.filename),'utf8'),'PDF');
  await assert.rejects(inspect(archive,password,dest),{code:'EEXIST'});
  await assert.rejects(inspect(archive,password+'x'));
  await writeFile(join(archive,'1'),'beschädigt');
  await assert.rejects(inspect(archive,password));
  await assert.rejects(pack(db,join(root,'missing'),password,async()=>null));
});
