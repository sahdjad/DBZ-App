// Cloudflare R2 als Datei-Ablage: Signatur nach AWS-Beispielen, neue Dateien
// landen in R2, alte bleiben aus Supabase lesbar, Umzug ohne Datenverlust
// (erst kopieren und prüfen, Freigeben nur für sicher kopierte Dateien).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startFakeSupabase } from './helpers/fake-supabase.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-r2-'));
let fake;
let r2Server;
const r2 = { objects: {}, auth: [], failPutFor: null, truncateFor: null };

before(async () => {
  fake = await startFakeSupabase();
  r2Server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      r2.auth.push(req.headers.authorization || '');
      const m = /^\/dbz-uploads\/(.+)$/.exec(decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (!m) { res.writeHead(404); return res.end(); }
      const name = m[1];
      if (req.method === 'PUT') {
        if (r2.failPutFor === name) { res.writeHead(500); return res.end('kaputt'); }
        let body = Buffer.concat(chunks);
        if (r2.truncateFor === name) body = body.subarray(0, 3);
        r2.objects[name] = body;
        res.writeHead(200); return res.end();
      }
      const obj = r2.objects[name];
      if (req.method === 'DELETE') { delete r2.objects[name]; res.writeHead(204); return res.end(); }
      if (!obj) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-length': obj.length });
      return res.end(req.method === 'HEAD' ? undefined : obj);
    });
  });
  await new Promise((r) => r2Server.listen(0, '127.0.0.1', r));
  process.env.DBZ_DATA_DIR = TMP;
  process.env.JWT_SECRET = 'test-secret-r2-0123456789';
  process.env.SUPABASE_URL = fake.url;
  process.env.SUPABASE_SERVICE_KEY = 'service-key';
});

after(() => {
  fake?.close();
  r2Server?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const setR2 = (on) => {
  for (const [k, v] of Object.entries({ R2_ACCESS_KEY_ID: 'key-id', R2_SECRET_ACCESS_KEY: 'geheim', R2_BUCKET: 'dbz-uploads', R2_ENDPOINT: `http://127.0.0.1:${r2Server.address().port}` })) {
    if (on) process.env[k] = v; else delete process.env[k];
  }
};

test('Signatur stimmt mit den offiziellen AWS-Beispielen überein (GET und PUT)', async () => {
  const { signRequest } = await import('../providers/r2.js');
  const base = { host: 'examplebucket.s3.amazonaws.com', accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', now: new Date('2013-05-24T00:00:00Z') };
  const get = signRequest({ ...base, method: 'GET', path: '/test.txt', headers: { Range: 'bytes=0-9' }, payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' });
  assert.match(get.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  const put = signRequest({ ...base, method: 'PUT', path: '/test$file.text', headers: { Date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' }, payloadHash: '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072' });
  assert.match(put.authorization, /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/);
});

test('Ohne R2: alles wie bisher in Supabase', async () => {
  setR2(false);
  const { ensureFileBucket, persistUpload, readFile } = await import('../files.js');
  const { UPLOAD_DIR } = await import('../store.js');
  await ensureFileBucket();
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  for (const [name, text] of [['file_alt1_a.m4a', 'alte Aufnahme 1'], ['file_alt2_b.m4a', 'alte Aufnahme 2'], ['file_alt3_c.m4a', 'alte Aufnahme 3']]) {
    fs.writeFileSync(path.join(UPLOAD_DIR, name), text);
    await persistUpload({ filename: name, mimetype: 'audio/mp4' });
  }
  assert.equal(Object.keys(fake.buckets.uploads.objects).length, 3);
  assert.equal(Object.keys(r2.objects).length, 0);
  fs.unlinkSync(path.join(UPLOAD_DIR, 'file_alt1_a.m4a'));
  assert.equal((await readFile('file_alt1_a.m4a')).toString(), 'alte Aufnahme 1');
});

test('Mit R2: neue Dateien in R2, alte weiter aus Supabase lesbar', async () => {
  setR2(true);
  const { persistUpload, readFile, deleteFile } = await import('../files.js');
  const { UPLOAD_DIR } = await import('../store.js');
  fs.writeFileSync(path.join(UPLOAD_DIR, 'file_neu1_d.m4a'), 'neue Aufnahme');
  await persistUpload({ filename: 'file_neu1_d.m4a', mimetype: 'audio/mp4' });
  assert.equal(r2.objects['file_neu1_d.m4a'].toString(), 'neue Aufnahme');
  assert.ok(!fake.buckets.uploads.objects['file_neu1_d.m4a'], 'nicht mehr in Supabase');
  assert.match(r2.auth.at(-1), /^AWS4-HMAC-SHA256 Credential=key-id\/\d{8}\/auto\/s3\/aws4_request/);

  fs.unlinkSync(path.join(UPLOAD_DIR, 'file_neu1_d.m4a'));
  assert.equal((await readFile('file_neu1_d.m4a')).toString(), 'neue Aufnahme', 'aus R2');
  fs.unlinkSync(path.join(UPLOAD_DIR, 'file_alt2_b.m4a'));
  assert.equal((await readFile('file_alt2_b.m4a')).toString(), 'alte Aufnahme 2', 'alt: aus Supabase');

  r2.failPutFor = 'file_neu2_e.m4a';
  fs.writeFileSync(path.join(UPLOAD_DIR, 'file_neu2_e.m4a'), 'x');
  await assert.rejects(persistUpload({ filename: 'file_neu2_e.m4a', mimetype: 'audio/mp4' }), /nicht gespeichert/, 'Fehler wird gemeldet, nie „gespeichert“');
  r2.failPutFor = null;

  fs.writeFileSync(path.join(UPLOAD_DIR, 'file_weg_f.m4a'), 'weg');
  await persistUpload({ filename: 'file_weg_f.m4a', mimetype: 'audio/mp4' });
  await deleteFile('file_weg_f.m4a');
  assert.ok(!r2.objects['file_weg_f.m4a'], 'Löschen wirkt in R2');
});

test('Umzug: kopieren prüft jede Datei und löscht nichts; Freigeben nur für sicher kopierte', async () => {
  setR2(true);
  const { startMigration, migrationStatus } = await import('../fileMigration.js');
  r2.truncateFor = 'file_alt3_c.m4a'; // kommt in R2 unvollständig an
  let { finished } = startMigration('copy');
  assert.throws(() => startMigration('copy'), /Läuft bereits/);
  await finished;
  let j = migrationStatus().job;
  assert.equal(j.total, 3);
  assert.equal(j.copied, 2);
  assert.equal(j.failed, 1);
  assert.match(j.errors[0], /file_alt3_c\.m4a: Prüfung fehlgeschlagen/);
  assert.equal(Object.keys(fake.buckets.uploads.objects).length, 3, 'Kopieren löscht nichts');

  // Freigeben: die unvollständige Datei bleibt in Supabase.
  ({ finished } = startMigration('release'));
  await finished;
  j = migrationStatus().job;
  assert.equal(j.released, 2);
  assert.equal(j.skipped, 1);
  assert.deepEqual(Object.keys(fake.buckets.uploads.objects), ['file_alt3_c.m4a']);

  // Zweiter Versuch klappt, danach ist alles umgezogen.
  r2.truncateFor = null;
  ({ finished } = startMigration('copy'));
  await finished;
  assert.equal(migrationStatus().job.copied, 1);
  ({ finished } = startMigration('release'));
  await finished;
  assert.equal(Object.keys(fake.buckets.uploads.objects).length, 0);
  for (const n of ['file_alt1_a.m4a', 'file_alt2_b.m4a', 'file_alt3_c.m4a']) assert.ok(r2.objects[n], `${n} liegt in R2`);
  assert.equal(r2.objects['file_alt3_c.m4a'].toString(), 'alte Aufnahme 3');
});

test('Umzug ohne R2 wird abgelehnt', async () => {
  setR2(false);
  const { startMigration } = await import('../fileMigration.js');
  assert.throws(() => startMigration('copy'), /nicht eingerichtet/);
});

test('Liste: über mehrere Seiten vollständig (keine Datei geht verloren)', async () => {
  const { listSupabaseFiles } = await import('../files.js');
  const names = Array.from({ length: 250 }, (_, i) => `file_seite${String(i).padStart(3, '0')}_x.m4a`);
  for (const n of names) fake.buckets.uploads.objects[n] = Buffer.from('x');
  const list = await listSupabaseFiles();
  assert.equal(list.length, 250);
  assert.equal(new Set(list.map((f) => f.name)).size, 250, 'keine doppelt');
  for (const n of names) delete fake.buckets.uploads.objects[n];
});
