import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync, gunzipSync } from 'node:zlib';
import { backupDay } from '../backup.js';
import { inspect } from '../archive.js';

const exec = promisify(execFile);
const cwd = new URL('../../', import.meta.url);
const password = 'Nur ein lokales Testpasswort';
const pdf = { filename: 'file_abc_123.pdf', size: 3 };
const audio = { filename: 'file_def_789.m4a', size: 4 };
const data = {
  users: [{ role: 'super_admin', status: 'active', passwordHash: 'TEST' }],
  organizations: [{ name: 'Testzentrum' }], classes: [], sessions: [], attendance: [],
  assignments: [], submissions: [{ files: [pdf, pdf] }], threads: [],
  recitations: [{ file: audio }], file_trash: [{ filename: 'file_weg_123' }],
};

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dbz-daily-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source'), out = join(root, 'out'), restored = join(root, 'restored');
  const backups = join(source, 'backups'), uploads = join(source, 'uploads');
  for (const dir of [backups, uploads, out]) await mkdir(dir, { recursive: true });
  const day = backupDay(), name = 'daily-' + day + '.json.gz';
  const env = { DBZ_DATA_DIR: source, DBZ_ARCHIVE_DIR: out, DBZ_ARCHIVE_PASSWORD: password };
  const node = (...args) => exec(process.execPath, args, { cwd, env, timeout: 30000 });
  const cli = (...args) => node('scripts/archive.mjs', ...args);
  return { env, node, cli, backups, uploads, out, restored, name, target: join(out, 'dbz-' + day) };
}

test('Berliner Sicherungstag wechselt um Mitternacht in Winter- und Sommerzeit', () => {
  for (const [month, hour] of [['12', '23'], ['07', '22']]) {
    const midnight = new Date('2026-' + month + '-22T' + hour + ':00:00Z');
    assert.equal(backupDay(new Date(midnight.getTime() - 1)), '2026-' + month + '-22');
    assert.equal(backupDay(midnight), '2026-' + month + '-23');
  }
});

test('Vollständiger Rückweg von der Demo über daily, verify und extract bis zur Anmeldung', async t => {
  const { node, cli, backups, name, uploads, out, target, restored } = await fixture(t);
  await node('--input-type=module', '-e', `
    import { seed } from './server/seed.js';
    import { db } from './server/store.js';
    import { ensureDailyBackup } from './server/backup.js';
    await seed();
    db.insert("materials", {id:"test", files: ${JSON.stringify([pdf, audio, pdf])}});
    if (!(await ensureDailyBackup()).ok) throw Error("Tagesstand fehlt");
  `);
  await writeFile(join(uploads, pdf.filename), 'PDF');
  const bytes = Buffer.from([0, 100, 145, 255]);
  await writeFile(join(uploads, audio.filename), bytes);
  const runs = await Promise.all([cli('daily'), cli('daily')]);
  assert.equal(runs.filter(r => r.stdout.includes('erstellt')).length, 1);
  assert.deepEqual(await readdir(out), ['dbz-' + backupDay()]);
  assert.deepEqual((await readdir(target)).sort(), ['1', '2', 'index', 'salt']);
  const index = await readFile(join(target, 'index'));
  assert.ok(!index.includes('admin@dbz.de'));
  const original = JSON.parse(gunzipSync(await readFile(join(backups, name))));
  await rm(join(backups, name));
  await rm(uploads, { recursive: true });
  assert.match((await cli('daily')).stdout, /Vorhandenes Archiv geprüft/);
  assert.deepEqual(await readFile(join(target, 'index')), index);
  assert.match((await cli('verify', target)).stdout, /2 Anhänge/);
  await cli('extract', target, restored);
  assert.deepEqual(JSON.parse(await readFile(join(restored, 'db.json'))), original);
  assert.deepEqual(await readFile(join(restored, 'uploads', audio.filename)), bytes);
  assert.equal(await readFile(join(restored, 'uploads', pdf.filename), 'utf8'), 'PDF');

  // Kein seed() und keine Verbindung zu Produktivdiensten beim Neustart.
  const check = await exec(process.execPath, ['--input-type=module', '-e', `
    import { createApp } from './server/app.js';
    import { initStore } from './server/store.js';
    import { once } from 'node:events';
    await initStore();
    const server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + '/api';
    try {
      const login = await fetch(url + '/auth/login', {method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({ email:'admin@dbz.de', password:'demo1234' })});
      if (login.status !== 200) throw Error('Login ' + login.status);
      const dashboard = await fetch(url + '/dashboard', {headers:{cookie:login.headers.get('set-cookie').split(';')[0]}});
      if (dashboard.status !== 200) throw Error('Dashboard ' + dashboard.status);
      console.log('Anmeldung und Dashboard ok');
    } finally { server.close(); }
  `], { cwd, env: { DBZ_DATA_DIR: restored, JWT_SECRET: 'nur-im-lokalen-test-0123456789' }, timeout: 20000 });
  assert.match(check.stdout, /Anmeldung und Dashboard ok/);
});

test('Leere oder beschädigte Quelle, fehlende und verkürzte Anhänge lassen kein fertiges Archiv zurück', async t => {
  const { env, cli, backups, name, uploads, out, target } = await fixture(t);
  const snapshot = join(backups, name);
  await assert.rejects(cli('daily'), { code: 1 });
  await writeFile(snapshot, gzipSync(JSON.stringify({ ...data, classes: null })));
  await assert.rejects(cli('daily'), /Wiederherstellungsprüfung/);
  await writeFile(snapshot, gzipSync(JSON.stringify(data)));
  await writeFile(join(uploads, pdf.filename), 'PDF');
  for (const truncated of [false, true]) {
    if (truncated) await writeFile(join(uploads, audio.filename), 'kur');
    await assert.rejects(cli('daily'), error => {
      assert.doesNotMatch(error.stderr, /file_|Testzentrum|Testpasswort/);
      return error.code === 1;
    });
    assert.deepEqual(await readdir(out), []);
  }
  await writeFile(join(uploads, audio.filename), 'TEST');
  await cli('daily');
  const index = await readFile(join(target, 'index'));
  env.DBZ_ARCHIVE_PASSWORD = password + 'falsch';
  await assert.rejects(cli('daily'), { code: 1 });
  env.DBZ_ARCHIVE_PASSWORD = password;
  await writeFile(join(target, '1'), 'defekt');
  await assert.rejects(cli('daily'), { code: 1 });
  assert.deepEqual(await readFile(join(target, 'index')), index);
  assert.equal(await readFile(join(target, '1'), 'utf8'), 'defekt');
});

test('Keine implizite Quelle, kein Export ins Projekt, in die Quelle oder durch einen Tages-Symlink', async t => {
  const { env, cli, out, target, backups, name } = await fixture(t);
  await writeFile(join(backups, name), gzipSync(JSON.stringify({ ...data, submissions: [], recitations: [] })));
  for (const dir of ['relativ', process.cwd(), backups, join(out, 'fehlt')]) {
    env.DBZ_ARCHIVE_DIR = dir;
    await assert.rejects(cli('daily'), { code: 1 });
  }
  env.DBZ_ARCHIVE_DIR = out;
  env.SUPABASE_URL = 'http://127.0.0.1:1';
  await assert.rejects(cli('daily'), /Supabase-Konfiguration/);
  delete env.SUPABASE_URL;
  await symlink(backups, target, 'dir');
  await assert.rejects(cli('daily'), /kein eigener Ordner/);
  assert.deepEqual(await readdir(backups), [name]);
  delete env.DBZ_DATA_DIR;
  await assert.rejects(cli('daily'), /Datenquelle/);
});

test('Supabase und R2 werden nur gelesen, ein lokaler Cache wird weder benutzt noch befüllt', async t => {
  const { env, cli, name, uploads, target, restored, out } = await fixture(t);
  const remote = new Map([
    ['/storage/v1/object/dbz-backups/' + name, gzipSync(JSON.stringify(data))],
    ['/storage/v1/object/uploads/' + pdf.filename, Buffer.from('PDF')],
  ]);
  const requests = [];
  const server = createServer((req, res) => {
    requests.push([req.method, req.url]);
    const object = remote.get(req.url);
    res.writeHead(object ? 200 : 404);
    res.end(object);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  Object.assign(env, {
    SUPABASE_URL: url, SUPABASE_SERVICE_KEY: 'synthetic',
    R2_ENDPOINT: url, R2_ACCESS_KEY_ID: 'test', R2_SECRET_ACCESS_KEY: 'test', R2_BUCKET: 'r2',
  });
  await writeFile(join(uploads, audio.filename), 'ALTE');
  await assert.rejects(cli('daily'), { code: 1 });
  assert.deepEqual(await readdir(out), []);
  remote.set('/r2/' + audio.filename, Buffer.from('NEUE'));
  await cli('daily');
  assert.equal(await inspect(target, password, restored), 2);
  assert.equal(await readFile(join(restored, 'uploads', audio.filename), 'utf8'), 'NEUE');
  assert.equal(await readFile(join(restored, 'uploads', pdf.filename), 'utf8'), 'PDF');
  assert.equal(await readFile(join(uploads, audio.filename), 'utf8'), 'ALTE');
  assert.deepEqual(await readdir(uploads), [audio.filename]);
  assert.ok(requests.length > 0 && requests.every(([method]) => method === 'GET'));
});

test('Dauerlauf holt die verspätete Sicherung nach und lässt den geprüften Tag dann in Ruhe', async t => {
  const { node, backups, name, out } = await fixture(t);
  await writeFile(join(backups, 'spaeter'), gzipSync(JSON.stringify({ ...data, recitations: [], submissions: [] })));
  const result = await node('--input-type=module', '-e', `
    import { runArchives } from './scripts/dailyArchive.mjs';
    import { rename } from 'node:fs/promises';
    import { join } from 'node:path';
    const source = join(process.env.DBZ_DATA_DIR, 'backups');
    let ticks = 0;
    const stop = new Error();
    try { await runArchives(true, async () => {
      ticks++;
      if (ticks === 1) await rename(join(source,'spaeter'),join(source,'${name}'));
      if (ticks === 2) process.env.DBZ_ARCHIVE_PASSWORD = '';
      if (ticks === 3) throw stop;
    }); } catch (e) { if (e !== stop) throw e; }
  `);
  assert.match(result.stderr, /noch nicht vorhanden/);
  assert.doesNotMatch(result.stderr, /PASSWORD/);
  assert.match(result.stdout, /erstellt und geprüft.*0 Anhänge/);
  assert.deepEqual(await readdir(out), ['dbz-' + backupDay()]);
});
