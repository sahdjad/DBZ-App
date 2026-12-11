// Tägliche E-Mail-Zusammenfassung: Empfänger, Inhalt ohne Namen, Abmelden,
// höchstens einmal am Tag, Dienst-Format (Brevo / Resend).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-digest-'));
process.env.DBZ_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret-digest';
process.env.APP_URL = 'https://app.example.org';

let mailServer;
const received = [];
let mod;
let db;
let app;
let base;

before(async () => {
  mailServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { received.push({ headers: req.headers, body: JSON.parse(body) }); res.end('{}'); });
  });
  await new Promise((r) => mailServer.listen(0, r));
  process.env.EMAIL_API_URL = `http://127.0.0.1:${mailServer.address().port}/send`;
  process.env.EMAIL_API_KEY = 'k-test';
  ({ db } = await import('../store.js'));
  mod = await import('../emailDigest.js');
  const { createApp } = await import('../app.js');
  if (!db.all('organizations').length) db.insert('organizations', { id: 'org_test', name: 'Test' });
  app = createApp().listen(0);
  await new Promise((r) => app.once('listening', r));
  base = `http://127.0.0.1:${app.address().port}`;
});

after(() => {
  mailServer?.close();
  app?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('Platzhalter- und Demo-Adressen bekommen nie eine E-Mail', () => {
  assert.equal(mod.isDeliverableEmail('eltern@gmail.com'), true);
  for (const e of ['schueler@dbz.de', 'x@dbz-intern.de', 'a@example.org', 'a@b.test', 'kaputt', '', null, 'a@sub.dbz-intern.de']) {
    assert.equal(mod.isDeliverableEmail(e), false, String(e));
  }
  assert.equal(mod.isDeliverableEmail('a@schule.de', 'schule.de'), false, 'eigene Sperrliste');
});

test('Abmelde-Schlüssel: echt -> Adresse, verändert -> null', () => {
  const t = mod.unsubscribeToken('Eltern@Gmail.com');
  assert.equal(mod.verifyUnsubscribeToken(t), 'eltern@gmail.com');
  assert.equal(mod.verifyUnsubscribeToken(t.slice(0, -2) + 'xx'), null);
  const fremd = Buffer.from('andere@gmail.com').toString('base64url') + '.' + t.split('.')[1];
  assert.equal(mod.verifyUnsubscribeToken(fremd), null, 'Signatur passt nicht zu anderer Adresse');
  assert.equal(mod.verifyUnsubscribeToken(''), null);
});

test('Empfänger: eine E-Mail je Adresse, nur Ungelesenes seit dem letzten Mal, Abbestellung zählt', () => {
  const since = '2026-12-10T16:00:00.000Z';
  const users = [
    { id: 'a1', email: 'mutter@gmail.com', role: 'eltern' },
    { id: 'a2', email: 'Mutter@gmail.com', role: 'klassenlehrer' }, // zweites Rollenkonto, gleiche Adresse
    { id: 'b', email: 'kind@dbz-intern.de', role: 'schueler' },
    { id: 'c', email: 'aus@gmail.com', role: 'eltern', emailDigest: false },
    { id: 'd', email: 'gesperrt@gmail.com', role: 'eltern', status: 'disabled' },
  ];
  const n = (userId, type, read = false, createdAt = '2026-12-11T08:00:00.000Z') => ({ userId, type, read, createdAt });
  const notes = [
    n('a1', 'message'), n('a1', 'message'), n('a2', 'submission_new'), n('a1', 'announcement', true),
    n('a1', 'message', false, '2026-12-09T08:00:00.000Z'), // vor dem letzten Versand
    n('b', 'message'), n('c', 'message'), n('d', 'message'),
  ];
  const r = mod.digestRecipients(users, notes, since);
  assert.equal(r.length, 1);
  assert.equal(r[0].email, 'mutter@gmail.com');
  assert.equal(r[0].total, 3);
  assert.deepEqual(r[0].counts, { Nachrichten: 2, Hausaufgaben: 1 });
});

test('Inhalt: nur Anzahlen, Abmeldelink, kein Name', () => {
  const m = mod.buildDigest({ counts: { Nachrichten: 2 }, total: 2, appUrl: 'https://app.example.org', unsubscribeUrl: 'https://app.example.org/api/email/abmelden?t=x' });
  assert.match(m.subject, /2 neue Mitteilungen/);
  assert.match(m.text, /Abbestellen: https:\/\/app\.example\.org\/api\/email\/abmelden\?t=x/);
  assert.match(m.html, /Abbestellen/);
});

test('Dienst-Format: Brevo mit api-key, sonst Bearer', async () => {
  const { buildRequest, parseAddress } = await import('../providers/emailProvider.js');
  assert.deepEqual(parseAddress('DBZ <info@verein.de>'), { name: 'DBZ', email: 'info@verein.de' });
  const b = buildRequest({ url: 'https://api.brevo.com/v3/smtp/email', key: 'K', from: 'DBZ <info@verein.de>', to: 'x@gmail.com', subject: 'S', text: 'T', headers: { 'List-Unsubscribe': '<u>' } });
  assert.equal(b.headers['api-key'], 'K');
  assert.equal(b.headers.authorization, undefined);
  assert.deepEqual(b.body.to, [{ email: 'x@gmail.com' }]);
  assert.equal(b.body.textContent, 'T');
  assert.equal(b.body.headers['List-Unsubscribe'], '<u>');
  const r = buildRequest({ url: 'https://api.resend.com/emails', key: 'K', from: 'F', to: 'x@gmail.com', subject: 'S', text: 'T' });
  assert.equal(r.headers.authorization, 'Bearer K');
  assert.equal(r.body.to, 'x@gmail.com');
});

test('Versand: ab 17 Uhr einmal am Tag, mit List-Unsubscribe; Abmelden per Link wirkt', async () => {
  db.insert('users', { id: 'u_m', name: 'Fatima Beispiel', email: 'fatima.beispiel@gmail.com', role: 'eltern', status: 'active' });
  db.insert('notifications', { id: 'n1', userId: 'u_m', type: 'message', title: 'Ustadh Yunus', body: 'geheim', read: false, createdAt: new Date().toISOString() });
  const evening = new Date(); evening.setHours(18, 0, 0, 0);
  const morning = new Date(evening); morning.setHours(9);

  assert.equal((await mod.runEmailDigest({ now: morning })).skipped, 'nicht fällig');
  const r1 = await mod.runEmailDigest({ now: evening });
  assert.equal(r1.sent, 1);
  assert.equal(received.length, 1);
  const mail = received[0].body;
  assert.equal(mail.to, 'fatima.beispiel@gmail.com');
  assert.equal(received[0].headers.authorization, 'Bearer k-test');
  assert.ok(!JSON.stringify(mail).includes('Fatima'), 'kein Name in der E-Mail');
  assert.ok(!JSON.stringify(mail).includes('Yunus'), 'kein Absender-Name in der E-Mail');
  assert.ok(!JSON.stringify(mail).includes('geheim'), 'kein Inhalt in der E-Mail');
  assert.match(mail.headers['List-Unsubscribe'], /^<https:\/\/app\.example\.org\/api\/email\/abmelden\?t=/);
  assert.equal((await mod.runEmailDigest({ now: new Date(evening.getTime() + 3600000) })).skipped, 'nicht fällig', 'nur einmal am Tag');

  // Abmelden: GET zeigt nur die Bestätigung, POST meldet ab.
  const url = mail.headers['List-Unsubscribe'].slice(1, -1).replace('https://app.example.org', base);
  const g = await fetch(url);
  assert.equal(g.status, 200);
  assert.notEqual(db.all('users').find((u) => u.id === 'u_m').emailDigest, false, 'GET ändert nichts');
  const p = await fetch(url, { method: 'POST' });
  assert.equal(p.status, 200);
  assert.equal(db.all('users').find((u) => u.id === 'u_m').emailDigest, false);
  const bad = await fetch(`${base}/api/email/abmelden?t=abc.def`, { method: 'POST' });
  assert.equal(bad.status, 400);

  // Nächster Tag: abbestellt -> keine E-Mail mehr.
  db.insert('notifications', { id: 'n2', userId: 'u_m', type: 'message', title: 'x', body: 'y', read: false, createdAt: new Date(evening.getTime() + 2 * 3600000).toISOString() });
  const next = new Date(evening.getTime() + 24 * 3600000);
  const r2 = await mod.runEmailDigest({ now: next });
  assert.equal(r2.sent, 0);
  assert.equal(received.length, 1);
});
