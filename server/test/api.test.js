// Integrationstests der DBZ-API: Auth, Rollen-Scope, QR-Check-in, Abgaben.
// Nutzt eine isolierte Datenverzeichnis-Instanz (DBZ_DATA_DIR) und den
// eingebauten fetch-Client. Keine externen Test-Abhängigkeiten.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-test-'));
process.env.DBZ_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.EXPOSE_RESET_LINK = '1'; // nur für Tests: Reset-Link in der Antwort
process.env.DBZ_TEST_NO_LIMITS = '1'; // Mengenbegrenzung hat eigene Tests (hardening.test.js)
process.env.PUSH_ALLOWED_HOSTS = 'example.com,push.example.invalid'; // Test-Zustelldienste

let server;
let base;

before(async () => {
  const { seed } = await import('../seed.js');
  const { createApp } = await import('../app.js');
  await seed();
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

// Kleiner Client, der das Auth-Cookie mitführt.
function client() {
  let cookie = '';
  return async (method, path, body) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (body) headers['content-type'] = 'application/json';
    const res = await fetch(base + '/api' + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    return { status: res.status, data };
  };
}

async function loginAs(email) {
  const c = client();
  const r = await c('POST', '/auth/login', { email, password: 'demo1234' });
  assert.equal(r.status, 200, `Login ${email} sollte funktionieren`);
  return c;
}

test('Push: Status liefert Schlüssel, An-/Abmelden funktioniert', async () => {
  const c = await loginAs('schueler@dbz.de');
  const st = await c('GET', '/push/status');
  assert.equal(st.status, 200);
  assert.equal(st.data.enabled, true);
  assert.equal(Buffer.from(st.data.publicKey.replace(/-/g, '+').replace(/_/g, '/'), 'base64').length, 65, 'VAPID-Public = 65 Byte P-256-Punkt');
  assert.equal(st.data.subscribed, false);

  // Anmelden mit einem gültigen (simulierten) Browser-Abo.
  const crypto = await import('node:crypto');
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const b64 = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sub = { endpoint: 'https://example.com/push/abc', keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(crypto.randomBytes(16)) } };
  assert.equal((await c('POST', '/push/subscribe', { subscription: sub })).status, 200);
  assert.equal((await c('GET', '/push/status')).data.subscribed, true);

  // Ungültiges Abo -> 400.
  assert.equal((await c('POST', '/push/subscribe', { subscription: { endpoint: 'x' } })).status, 400);

  // Abmelden.
  assert.equal((await c('POST', '/push/unsubscribe', { endpoint: sub.endpoint })).status, 200);
  assert.equal((await c('GET', '/push/status')).data.subscribed, false);
});

test('Push: Nutzlast ist für den Browser entschlüsselbar (RFC 8291)', async () => {
  const crypto = await import('node:crypto');
  const { encryptPayload } = await import('../webpush.js');
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const uaPub = ecdh.getPublicKey();
  const auth = crypto.randomBytes(16);
  const b64 = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const msg = JSON.stringify({ title: 'DBZ', body: 'Test ✓', url: '/nachrichten' });
  const body = encryptPayload(Buffer.from(msg, 'utf8'), b64(uaPub), b64(auth));

  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPub = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const shared = ecdh.computeSecret(asPub);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const dec = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  dec.setAuthTag(ct.subarray(ct.length - 16));
  let pt = Buffer.concat([dec.update(ct.subarray(0, ct.length - 16)), dec.final()]);
  let i = pt.length - 1; while (i >= 0 && pt[i] === 0) i--; if (pt[i] === 2) i--; pt = pt.subarray(0, i + 1);
  assert.equal(pt.toString('utf8'), msg);
});

test('Badges je Kategorie + Nachricht zurückrufen (serverseitige Rollenprüfung)', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const recipientId = (await student('GET', '/auth/me')).data.user.id;

  // Lehrer schreibt dem Schüler -> ungelesen-Zähler beim Schüler.
  const send = await teacher('POST', '/threads', { recipientId, body: 'Test Nachricht' });
  assert.equal(send.status, 200);
  const threadId = send.data.threadId;
  let b = (await student('GET', '/badges')).data;
  assert.ok(b.messages >= 1 && b.total >= 1, 'Schüler hat ungelesene Nachricht');

  const mid = (await teacher('GET', `/threads/${threadId}`)).data.thread.messages[0].id;

  // Schüler darf NICHT zurückrufen (serverseitig 403).
  assert.equal((await student('POST', `/threads/${threadId}/messages/${mid}/recall`, {})).status, 403);

  // Lehrer ruft eigene Nachricht zurück -> ersetzt + Zähler des Schülers sinkt.
  const rec = await teacher('POST', `/threads/${threadId}/messages/${mid}/recall`, {});
  assert.equal(rec.status, 200);
  assert.equal(rec.data.message.recalled, true);
  b = (await student('GET', '/badges')).data;
  assert.equal(b.messages, 0, 'Zurückgerufene Nachricht zählt nicht mehr');

  // Empfänger sieht statt Inhalt nur den Zurückgerufen-Zustand.
  const th = (await student('GET', `/threads/${threadId}`)).data.thread;
  assert.equal(th.messages[0].recalled, true);
  assert.equal(th.messages[0].body, '');
});

test('Verknüpfte Konten: mit Passwort verbinden, gebündelte Badges, Wechsel ohne Passwort', async () => {
  // Zwei eigene Konten derselben Person anlegen (Lehrkraft + Schüler).
  const admin = await loginAs('admin@dbz.de');
  const stamp = Date.now();
  const acctA = (await admin('POST', '/admin/users', { name: 'Doppel-Konto A', email: `dka-${stamp}@dbz.de`, password: 'demo1234', role: 'vertretung', classIds: ['class_3'] })).data.user;
  const acctB = (await admin('POST', '/admin/users', { name: 'Doppel-Konto B', email: `dkb-${stamp}@dbz.de`, password: 'demo1234', role: 'schueler', classIds: ['class_3'] })).data.user;

  // NUR die Verwaltung verknüpft: Admin verbindet beide Konten.
  const linked = await admin('POST', '/admin/link-accounts', { emailA: `dka-${stamp}@dbz.de`, emailB: `dkb-${stamp}@dbz.de` });
  assert.equal(linked.status, 200);

  // In Konto A einloggen.
  const a = await loginAs(`dka-${stamp}@dbz.de`);

  // Eine Lehrkraft/Schüler kann sich NICHT selbst verknüpfen.
  const selfLink = await a('POST', '/me/link-account', { email: `dkb-${stamp}@dbz.de`, password: 'demo1234' });
  assert.equal(selfLink.status, 403, 'Selbst-Verknüpfen ist nur der Verwaltung erlaubt');

  // Verknüpftes Konto erscheint in der Liste.
  const list = await a('GET', '/me/linked-accounts');
  assert.ok(list.data.accounts.some((x) => x.id === acctB.id), 'Konto B ist verknüpft');

  // Badges liefern die verknüpften Konten mit.
  const badges = await a('GET', '/badges');
  assert.ok(Array.isArray(badges.data.linked), 'Badges enthalten linked-Liste');
  assert.equal(typeof badges.data.grandTotal, 'number');

  // Wechsel zu Konto B ohne erneutes Passwort (Verknüpfung genügt).
  const sw = await a('POST', `/me/switch/${acctB.id}`, {});
  assert.equal(sw.status, 200);
  assert.equal(sw.data.user.id, acctB.id);

  // Fremdes, nicht verknüpftes Konto lässt sich NICHT anspringen.
  const yusufId = (await (await loginAs('schueler@dbz.de'))('GET', '/auth/me')).data.user.id;
  const c = await loginAs(`dka-${stamp}@dbz.de`);
  const blocked = await c('POST', `/me/switch/${yusufId}`, {});
  assert.equal(blocked.status, 403);
});

test('Genehmigungen: Leitung legt Klasse an -> erst nach Bestätigung des System-Admins wirksam', async () => {
  const admin = await loginAs('admin@dbz.de'); // super_admin
  // Ein Leitungs-Konto erzeugen (durch super_admin -> sofort wirksam).
  const stamp = Date.now();
  const leitEmail = `leit-${stamp}@dbz.de`;
  const mk = await admin('POST', '/admin/users', { name: 'Br. Leitung 2', email: leitEmail, password: 'demo1234', role: 'leitung' });
  assert.equal(mk.status, 200);
  assert.ok(mk.data.user, 'super_admin legt sofort an (kein pending)');

  // Standard: Leitung handelt direkt, der Administrator wird informiert.
  const leitung = await loginAs(leitEmail);
  const direct = await leitung('POST', '/admin/classes', { name: `Direkt ${stamp}`, weekday: 6 });
  assert.equal(direct.status, 200);
  assert.ok(direct.data.class, 'Klasse sofort angelegt');
  const info = (await admin('GET', '/notifications')).data.items;
  assert.ok(JSON.stringify(info).includes(`Direkt ${stamp}`), 'Administrator wird informiert');
  // Nur der Administrator schaltet die Bestätigungspflicht.
  assert.equal((await leitung('PATCH', '/org', { leitungNeedsApproval: false })).status, 403);
  assert.equal((await admin('PATCH', '/org', { leitungNeedsApproval: true })).status, 200);

  // Mit Bestätigungspflicht: Leitung legt eine Klasse an -> nur ein Antrag (pending), noch keine Klasse.
  const before = (await leitung('GET', '/classes')).data.classes.length;
  const req = await leitung('POST', '/admin/classes', { name: `Testklasse ${stamp}`, weekday: 6 });
  assert.equal(req.status, 200);
  assert.equal(req.data.pending, true, 'Leitung-Änderung ist zunächst nur ein Antrag');
  const after = (await leitung('GET', '/classes')).data.classes.length;
  assert.equal(after, before, 'Klasse existiert noch nicht');

  // super_admin sieht den Antrag und bestätigt ihn.
  const queue = (await admin('GET', '/admin/change-requests')).data.requests;
  const mine = queue.find((r) => r.summary.includes(`Testklasse ${stamp}`));
  assert.ok(mine, 'Antrag erscheint in der Genehmigungs-Liste');
  const ok = await admin('POST', `/admin/change-requests/${mine.id}/approve`, {});
  assert.equal(ok.status, 200);

  // Jetzt existiert die Klasse.
  const now = (await admin('GET', '/classes')).data.classes;
  assert.ok(now.some((c) => c.name === `Testklasse ${stamp}`), 'Klasse ist nach Bestätigung da');

  // Leitung darf NICHT selbst genehmigen.
  const req2 = await leitung('POST', '/admin/classes', { name: `Zweite ${stamp}`, weekday: 6 });
  const cr2 = (await admin('GET', '/admin/change-requests')).data.requests.find((r) => r.summary.includes(`Zweite ${stamp}`));
  const forbidden = await leitung('POST', `/admin/change-requests/${cr2.id}/approve`, {});
  assert.equal(forbidden.status, 403, 'Leitung kann nicht selbst bestätigen');
  assert.equal((await admin('PATCH', '/org', { leitungNeedsApproval: false })).status, 200);
});

test('Kalender-Abo: persönlicher iCal-Link liefert gültigen Feed, falsches Token 404', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const tok = await teacher('GET', '/me/calendar-token');
  assert.equal(tok.status, 200);
  assert.ok(/\/api\/calendar\/cal_[^/]+\.ics$/.test(tok.data.url), 'URL zeigt auf den .ics-Feed');
  assert.ok(tok.data.webcal.startsWith('webcal:'), 'webcal-Variante vorhanden');

  // Öffentlicher Feed (ohne Login) liefert gültiges iCal.
  const feed = await fetch(tok.data.url.replace(/^https?:\/\/[^/]+/, base));
  assert.equal(feed.status, 200);
  assert.match(feed.headers.get('content-type') || '', /text\/calendar/);
  const body = await feed.text();
  assert.ok(body.startsWith('BEGIN:VCALENDAR'), 'iCal-Kopf vorhanden');
  assert.ok(body.includes('END:VCALENDAR'), 'iCal-Ende vorhanden');

  // Unbekanntes Token -> 404.
  const bad = await fetch(base + '/api/calendar/cal_unbekannt.ics');
  assert.equal(bad.status, 404);
});

test('Nachrichten: Schüler↔Lehrer erreicht BEIDE Lehrkräfte der Klasse (Gruppenthread)', async () => {
  // Zweite Lehrkraft (Vertretung) derselben Klasse anlegen.
  const admin = await loginAs('admin@dbz.de');
  const created = await admin('POST', '/admin/users', {
    name: 'Ustadha Maryam', email: `co-${Date.now()}@dbz.de`, password: 'demo1234',
    role: 'vertretung', classIds: ['class_3'],
  });
  assert.equal(created.status, 200);
  const coTeacherEmail = created.data.user.email;

  const student = await loginAs('schueler@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  const teacherId = (await teacher('GET', '/auth/me')).data.user.id;

  // Schüler MIT Klasse sieht nur das Postfach seiner Klassenleitung, keine Personen.
  const contacts = (await student('GET', '/message-contacts')).data.contacts;
  assert.deepEqual(contacts.map((c) => c.id).sort(), ['inbox:klasse']);
  assert.equal(contacts[0].name, 'Klassenleitung Klasse 3');
  assert.ok(contacts.every((c) => c.description), 'jedes Postfach erklärt seine Zuständigkeit');
  assert.ok(!contacts.some((c) => c.name === 'Ustadh Yunus'), 'kein Personenname');
  // Direkt an eine Person schreiben geht für Schüler nicht mehr.
  assert.equal((await student('POST', '/threads', { recipientId: teacherId, body: 'x' })).status, 403);

  // Schüler schreibt an die Klassenleitung -> Thread umfasst beide Lehrkräfte.
  const send = await student('POST', '/threads', { recipientId: 'inbox:klasse', body: 'Assalamu alaikum, eine Frage zur Hausaufgabe.' });
  assert.equal(send.status, 200);
  const threadId = send.data.threadId;
  const thr = (await student('GET', `/threads/${threadId}`)).data.thread;
  assert.equal(thr.group, true, 'Thread ist ein Gruppenthread');

  // Beide Lehrkräfte sehen den Thread und können ihn öffnen.
  const coTeacher = await loginAs(coTeacherEmail);
  const coThreads = (await coTeacher('GET', '/threads')).data.threads;
  assert.ok(coThreads.some((t) => t.id === threadId), 'Co-Lehrkraft sieht den Thread');

  // Co-Lehrkraft antwortet -> Schüler UND die erste Lehrkraft sehen die Antwort.
  const reply = await coTeacher('POST', `/threads/${threadId}/messages`, { body: 'Wa alaikum salam, gerne!' });
  assert.equal(reply.status, 200);
  const studentView = (await student('GET', `/threads/${threadId}`)).data.thread;
  assert.ok(studentView.messages.some((m) => m.body === 'Wa alaikum salam, gerne!'), 'Schüler sieht die Antwort der Co-Lehrkraft');
  // ... aber nur als "Klassenleitung Klasse 3", ohne Namen der Lehrkraft.
  assert.equal(studentView.otherName, 'Klassenleitung Klasse 3');
  assert.ok(studentView.messages.every((m) => !m.senderName.includes('Maryam') && !m.senderName.includes('Yunus')), 'nirgends ein Lehrername');
  const replyMsg = studentView.messages.find((m) => m.body === 'Wa alaikum salam, gerne!');
  assert.equal(replyMsg.senderName, 'Klassenleitung Klasse 3');
  const note = (await student('GET', '/notifications')).data.items.find((n) => n.type === 'message' && n.groupId === threadId);
  assert.ok(note && !note.title.includes('Maryam'), 'Benachrichtigung verrät keinen Namen');
  // Lehrkraft sieht weiterhin den Namen des Schülers und das Postfach.
  const tList = (await coTeacher('GET', '/threads')).data.threads.find((t) => t.id === threadId);
  assert.equal(tList.inboxLabel, 'an Klassenleitung Klasse 3');
  const firstTeacherBadges = (await teacher('GET', '/badges')).data;
  assert.ok(firstTeacherBadges.messages >= 1, 'Erste Lehrkraft wird über die Antwort benachrichtigt');
  // Kollegin im selben Postfach sieht, wer geantwortet hat; Schüler nicht.
  const teacherView = (await teacher('GET', `/threads/${threadId}`)).data.thread;
  assert.equal(teacherView.messages.find((m) => m.body === 'Wa alaikum salam, gerne!').senderName, 'Klassenleitung Klasse 3 · Ustadha Maryam');
});

test('Klassensprecher: Lehrer ernennt/entfernt direkt (eigene Klasse), fremde Klasse geht nicht; Klassensprecher bleibt voll funktionsfähiger Schüler', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const studentId = (await student('GET', '/auth/me')).data.user.id;

  // Fremde Klasse anlegen mit anderem Lehrer -> darf nicht befördern.
  const admin = await loginAs('admin@dbz.de');
  const otherClass = await admin('POST', '/admin/classes', { name: 'Klasse X-Test' });
  const otherTeacherEmail = `other-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Anderer Lehrer', email: otherTeacherEmail, password: 'demo1234', role: 'klassenlehrer', classIds: [otherClass.data.class.id] });
  const otherTeacher = await loginAs(otherTeacherEmail);
  const denied = await otherTeacher('POST', `/students/${studentId}/klassensprecher`, { promote: true });
  assert.equal(denied.status, 403);

  // Eigener Lehrer darf ernennen.
  const promote = await teacher('POST', `/students/${studentId}/klassensprecher`, { promote: true });
  assert.equal(promote.status, 200);
  assert.equal(promote.data.user.role, 'klassensprecher');

  // Klassensprecher bleibt voll funktionsfähiger Schüler: Check-in, Aufgaben, Nachrichten weiterhin möglich.
  const sprecher = await loginAs('schueler@dbz.de');
  const assignments = await sprecher('GET', '/assignments');
  assert.equal(assignments.status, 200);
  const contacts = await sprecher('GET', '/message-contacts');
  assert.ok(contacts.data.contacts.length > 0, 'Klassensprecher kann weiterhin Nachrichten schreiben');
  const rosterAfter = await teacher('GET', `/classes/class_3/roster`);
  assert.ok(rosterAfter.data.rows.some((r) => r.id === studentId), 'Klassensprecher taucht weiter in der Klassenliste auf');

  // Zurückstufen.
  const demote = await teacher('POST', `/students/${studentId}/klassensprecher`, { promote: false });
  assert.equal(demote.status, 200);
  assert.equal(demote.data.user.role, 'schueler');
});

test('Aus der Stammklasse nimmt nur Leitung/Administrator (Konto bleibt bestehen); Lehrkräfte nicht', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const admin = await loginAs('admin@dbz.de');
  const email = `kick-test-${Date.now()}@dbz.de`;
  const created = await admin('POST', '/admin/users', { name: 'Kick Test', email, password: 'demo1234', role: 'schueler', classIds: ['class_3'] });
  assert.equal(created.status, 200);
  const kickId = created.data.user.id;

  const otherClass = await admin('POST', '/admin/classes', { name: 'Klasse Kick-Test' });
  const otherTeacherEmail = `other-kick-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Anderer Lehrer', email: otherTeacherEmail, password: 'demo1234', role: 'klassenlehrer', classIds: [otherClass.data.class.id] });
  const otherTeacher = await loginAs(otherTeacherEmail);
  const denied = await otherTeacher('DELETE', `/classes/class_3/students/${kickId}`);
  assert.equal(denied.status, 403, 'fremde Lehrkraft darf niemanden aus einer Klasse entfernen, die sie nicht leitet');

  const before = await teacher('GET', '/classes/class_3/roster');
  assert.ok(before.data.rows.some((r) => r.id === kickId), 'Testkonto ist zunächst in der Klasse');

  // Auch die eigene Klassenlehrkraft darf das nicht mehr: Wechsel und Austritt entscheidet die Leitung.
  const byTeacher = await teacher('DELETE', `/classes/class_3/students/${kickId}`);
  assert.equal(byTeacher.status, 403);
  assert.match(byTeacher.data.error, /Leitung und Administrator/);
  const kick = await admin('DELETE', `/classes/class_3/students/${kickId}`);
  assert.equal(kick.status, 200);

  const after = await teacher('GET', '/classes/class_3/roster');
  assert.ok(!after.data.rows.some((r) => r.id === kickId), 'Testkonto ist nicht mehr in der Klasse');

  // Konto selbst besteht weiter (nur die Klassenmitgliedschaft wurde entfernt).
  const stillLogsIn = await loginAs(email);
  const me = await stillLogsIn('GET', '/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.classIds.includes('class_3'), false);
  // Der Austritt steht im Klassenverlauf.
  const hist = (await admin('GET', `/admin/users/${kickId}`)).data.user.enrollments;
  assert.equal(hist.length, 1);
  assert.equal(hist[0].className, 'Klasse 3');
  assert.ok(hist[0].to, 'Zeitraum ist abgeschlossen');
});

test('Aufgabe löschen: nur erstellende Lehrkraft/Admin, zählt danach nicht mehr bei Schülern, Abgaben werden mitgelöscht', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const studentId = (await student('GET', '/auth/me')).data.user.id;

  const created = await teacher('POST', '/assignments', { classId: 'class_3', title: 'Lösch-Test-Aufgabe', type: 'text' });
  assert.equal(created.status, 200);
  const asgId = created.data.assignment.id;

  const form = new FormData();
  form.set('text', 'Testantwort');
  const submitted = await fetch(base + '/api/assignments/' + asgId + '/submit', {
    method: 'POST',
    headers: { cookie: await cookieFor('schueler@dbz.de') },
    body: form,
  });
  assert.equal(submitted.status, 200);

  const beforeList = await student('GET', '/assignments');
  assert.ok(beforeList.data.assignments.some((a) => a.id === asgId), 'zählt vor dem Löschen für den Schüler');

  const admin = await loginAs('admin@dbz.de');
  const otherClass = await admin('POST', '/admin/classes', { name: 'Klasse Löschtest' });
  const otherTeacherEmail = `other-del-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Anderer Lehrer 2', email: otherTeacherEmail, password: 'demo1234', role: 'klassenlehrer', classIds: [otherClass.data.class.id] });
  const otherTeacher = await loginAs(otherTeacherEmail);
  const denied = await otherTeacher('DELETE', `/assignments/${asgId}`);
  assert.equal(denied.status, 403, 'fremde Lehrkraft (weder Ersteller noch Admin) darf die Aufgabe nicht löschen');

  const del = await teacher('DELETE', `/assignments/${asgId}`);
  assert.equal(del.status, 200);

  const afterList = await student('GET', '/assignments');
  assert.ok(!afterList.data.assignments.some((a) => a.id === asgId), 'zählt nach dem Löschen NICHT mehr für den Schüler');

  const detail = await teacher('GET', `/assignments/${asgId}`);
  assert.equal(detail.status, 404, 'Aufgabe ist wirklich verschwunden, nicht nur ausgeblendet');
});

test('Klassensprecher: sieht Heute-Status der Klasse (lesend), fremde Klasse nicht; normaler Schüler auch nicht', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const studentId = (await student('GET', '/auth/me')).data.user.id;
  await teacher('POST', `/students/${studentId}/klassensprecher`, { promote: true });

  const sprecher = await loginAs('schueler@dbz.de');
  const status = await sprecher('GET', '/classes/class_3/today-status');
  assert.equal(status.status, 200);
  assert.ok(status.data.rows.some((r) => r.id === studentId), 'Klassensprecher sieht sich selbst in der Heute-Übersicht');
  assert.ok(status.data.rows.every((r) => 'status' in r), 'jede Zeile hat einen Status (grün/rot-Anzeige)');

  // Normaler Schüler (nicht Klassensprecher) darf die Klassenübersicht nicht sehen.
  const admin = await loginAs('admin@dbz.de');
  const otherEmail = `other-student-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Anderer Schüler', email: otherEmail, password: 'demo1234', role: 'schueler', classIds: ['class_3'] });
  const otherStudent = await loginAs(otherEmail);
  const denied = await otherStudent('GET', '/classes/class_3/today-status');
  assert.equal(denied.status, 403);

  await teacher('POST', `/students/${studentId}/klassensprecher`, { promote: false });
});

test('Probezeit: nur Klassenlehrkraft setzt/sieht sie, Admin/Leitung sehen sie nicht in der Klassenliste', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const studentId = (await student('GET', '/auth/me')).data.user.id;

  // Admin/Leitung dürfen nicht setzen (bewusst nur Klassenlehrkraft).
  const admin = await loginAs('admin@dbz.de');
  const deniedForAdmin = await admin('POST', `/students/${studentId}/probation`, { probation: true });
  assert.equal(deniedForAdmin.status, 403);

  const set = await teacher('POST', `/students/${studentId}/probation`, { probation: true });
  assert.equal(set.status, 200);
  assert.equal(set.data.probation, true);

  // Klassenlehrkraft sieht es in der Klassenliste.
  const teacherRoster = await teacher('GET', '/classes/class_3/roster');
  const row = teacherRoster.data.rows.find((r) => r.id === studentId);
  assert.equal(row.probation, true, 'Klassenlehrkraft sieht die Probezeit-Markierung');

  // Admin/Leitung sehen das Feld in der Klassenliste NICHT (auch wenn sie Zugriff auf die Liste haben).
  const adminRoster = await admin('GET', '/classes/class_3/roster');
  const adminRow = adminRoster.data.rows.find((r) => r.id === studentId);
  assert.equal('probation' in adminRow, false, 'Probezeit ist nur in der Lehreransicht sichtbar, nicht für Admin/Leitung');

  // Auch über die allgemeine Nutzerliste (Admin-Verwaltung) leakt es nicht.
  const adminUsers = await admin('GET', '/admin/users');
  const adminUserRow = adminUsers.data.users.find((u) => u.id === studentId);
  assert.equal('probation' in adminUserRow, false, 'Probezeit leakt nicht über publicUser()');

  await teacher('POST', `/students/${studentId}/probation`, { probation: false });
});

test('Nachrichten: Schüler kann Leitung schreiben, ALLE Leitungs-/Admin-Konten teilen sich den Thread', async () => {
  // Zweite Leitung anlegen (mehrere Leitungspersonen -> geteiltes Postfach).
  const admin = await loginAs('admin@dbz.de');
  const created = await admin('POST', '/admin/users', {
    name: 'Zweite Leitung', email: `leitung2-${Date.now()}@dbz.de`, password: 'demo1234', role: 'leitung',
  });
  assert.equal(created.status, 200);
  const secondLeitungEmail = created.data.user.email;

  // Schüler OHNE Klasse schreibt an DBZ-Leitung/Systembetreuung (mit Klasse: nur Klassenleitung).
  const sEmail = `ohneklasse-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Neu ohne Klasse', email: sEmail, password: 'demo1234', role: 'schueler' });
  const student = await loginAs(sEmail);
  const contacts = (await student('GET', '/message-contacts')).data.contacts;
  assert.deepEqual(contacts.map((c) => c.id).sort(), ['inbox:leitung', 'inbox:system']);
  const firstLeitung = contacts.find((c) => c.roleLabel === 'DBZ-Leitung');
  assert.ok(firstLeitung, 'Leitung steht in der Kontaktliste des Schülers');
  const withClass = await loginAs('schueler@dbz.de');
  assert.equal((await withClass('POST', '/threads', { recipientId: 'inbox:leitung', body: 'x' })).status, 403, 'mit Klasse nur Klassenleitung');

  const send = await student('POST', '/threads', { recipientId: firstLeitung.id, body: 'Assalamu alaikum, ich habe eine Frage.' });
  assert.equal(send.status, 200);
  const threadId = send.data.threadId;
  const studentThread = (await student('GET', `/threads/${threadId}`)).data.thread;
  assert.equal(studentThread.otherName, 'DBZ-Leitung', 'Thread-Titel zeigt einheitlich "DBZ-Leitung"');

  // Die zweite, ursprünglich gar nicht angeschriebene Leitung sieht denselben Thread mit.
  const secondLeitung = await loginAs(secondLeitungEmail);
  const secondThreads = (await secondLeitung('GET', '/threads')).data.threads;
  assert.ok(secondThreads.some((t) => t.id === threadId), 'Zweite Leitung sieht den Thread, obwohl nicht direkt angeschrieben');

  // Zweite Leitung antwortet -> Schüler sieht die Antwort, Postfach ist geteilt.
  const reply = await secondLeitung('POST', `/threads/${threadId}/messages`, { body: 'Wa alaikum salam, wie kann ich helfen?' });
  assert.equal(reply.status, 200);
  const studentView = (await student('GET', `/threads/${threadId}`)).data.thread;
  assert.ok(studentView.messages.some((m) => m.body === 'Wa alaikum salam, wie kann ich helfen?'));
});

test('Notenvorschlag: gute Daten -> gute Note, schlechte Daten -> schlechte Note', async () => {
  const { computeStanding } = await import('../domain.js');
  const good = computeStanding({
    homework: { total: 10, passed: 10, submitted: 0, revision: 0, missed: 0, open: 0 },
    attendance: { sessions: 20, present: 20, late: 0, excused: 0, unexcused: 0 },
    behavior: { positive: 3, hinweis: 0 },
    exams: { count: 2, avgPercent: 95 },
  });
  assert.equal(good.available, true);
  assert.ok(good.suggestedGrade <= 1.5, `gute Note erwartet, war ${good.suggestedGrade}`);

  const bad = computeStanding({
    homework: { total: 10, passed: 0, submitted: 0, revision: 0, missed: 10, open: 0 },
    attendance: { sessions: 20, present: 8, late: 2, excused: 2, unexcused: 8 },
    behavior: { positive: 0, hinweis: 4 },
    exams: { count: 3, avgPercent: 25 },
  });
  assert.ok(bad.suggestedGrade >= 4.5, `schlechte Note erwartet, war ${bad.suggestedGrade}`);

  // Ohne Daten: kein Vorschlag.
  const none = computeStanding({ homework: { total: 0 }, attendance: { sessions: 0 }, behavior: {}, exams: { count: 0 } });
  assert.equal(none.available, false);
});

test('Aktivitäten fließen in den Leistungsstand ein + Monatsfilter', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const sid = (await student('GET', '/auth/me')).data.user.id;

  const act = await teacher('POST', '/activities', { studentId: sid, title: 'Vokabelquiz', category: 'spiel', points: 9, maxPoints: 10, countsForGrade: true });
  assert.equal(act.status, 200);
  assert.equal(act.data.activity.percent, 90);

  const now = new Date();
  const cm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const st = await teacher('GET', `/students/${sid}/standing?month=${cm}`);
  assert.equal(st.data.data.activities.scoredCount, 1);
  assert.equal(st.data.data.activities.avgPercent, 90);
  const dim = st.data.standing.dimensions.find((d) => d.key === 'activities');
  assert.ok(dim && dim.grade != null, 'Aktivitäten liefern einen Notenbeitrag');

  // Lange zurückliegender Monat -> keine Aktivität im Fenster.
  const past = await teacher('GET', `/students/${sid}/standing?month=2000-01`);
  assert.equal(past.data.data.activities.count, 0);

  // Schüler sieht die eigene Aktivität (Leseansicht) und kann keine anlegen.
  const mine = await student('GET', '/activities');
  assert.equal(mine.status, 200);
  assert.ok(mine.data.activities.some((a) => a.title === 'Vokabelquiz'));
  assert.equal((await student('POST', '/activities', { studentId: sid, title: 'X' })).status, 403);
});

test('Strafen: Frist gesetzt, anpassen/umwandeln (Verwalter), Übersicht rollen-geschützt', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const sid = (await student('GET', '/auth/me')).data.user.id;
  const classId = (await teacher('GET', '/classes')).data.classes[0].id;

  const cr = await teacher('POST', '/penalties', { classId, studentId: sid, type: 'money', amount: 2, reason: 'Verspätung' });
  assert.equal(cr.status, 200);
  assert.ok(cr.data.penalty.dueDate, 'Frist aus Org-Standard gesetzt');
  assert.equal(cr.data.penalty.effectiveAmount, 2);
  const pid = cr.data.penalty.id;

  // Umwandeln in Seiten (Alternative, wenn Schüler nicht zahlen kann).
  const up = await teacher('PATCH', `/penalties/${pid}`, { type: 'pages', amount: 10 });
  assert.equal(up.status, 200);
  assert.equal(up.data.penalty.type, 'pages');
  assert.equal(up.data.penalty.amount, 10);

  // Übersicht offener Beträge: Lehrkraft ja, Schüler nein.
  assert.equal((await teacher('GET', '/penalties/summary')).status, 200);
  assert.equal((await student('GET', '/penalties/summary')).status, 403);
});

test('Strafen: Schüler meldet Zahlung, Lehrkraft bestätigt (Freigabe-Workflow)', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const sid = (await student('GET', '/auth/me')).data.user.id;
  const classId = (await teacher('GET', '/classes')).data.classes[0].id;
  const pid = (await teacher('POST', '/penalties', { classId, studentId: sid, type: 'money', amount: 5, reason: 'Zahlungstest' })).data.penalty.id;

  // Schüler meldet bezahlt -> payment_pending, zählt weiterhin als offen.
  const rq = await student('POST', `/penalties/${pid}/request-payment`, {});
  assert.equal(rq.status, 200);
  assert.equal(rq.data.penalty.status, 'payment_pending');
  assert.ok((await student('GET', '/penalties')).data.summary.money >= 5);

  // Nur der eigene Schüler darf melden (Lehrkraft nicht).
  assert.equal((await teacher('POST', `/penalties/${pid}/request-payment`, {})).status, 403);

  // Lehrkraft bestätigt -> offiziell erledigt.
  const cf = await teacher('POST', `/penalties/${pid}/confirm-payment`, {});
  assert.equal(cf.status, 200);
  assert.equal(cf.data.penalty.status, 'settled');
});

test('Notengewichte im Admin einstellbar (nur Leitung/Admin)', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  // Lehrkraft (kein Admin/Leitung) darf die Gewichte NICHT ändern.
  assert.equal((await teacher('PATCH', '/org', { gradeWeights: { homework: 1 } })).status, 403);
  // Leitung setzt neue Gewichte -> werden gespeichert und zurückgegeben.
  const r = await leitung('PATCH', '/org', { gradeWeights: { homework: 0.5, attendance: 0.2, behavior: 0.1, exams: 0.1, activities: 0.1 } });
  assert.equal(r.status, 200);
  const org = (await leitung('GET', '/org')).data.org;
  assert.equal(org.gradeWeights.homework, 0.5);
  assert.equal(org.gradeWeights.attendance, 0.2);
});

test('Notenvorschlag-Endpunkt: nur Lehrkraft/Leitung, nicht Schüler', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const studentId = (await student('GET', '/auth/me')).data.user.id;
  const st = await teacher('GET', `/students/${studentId}/standing`);
  assert.equal(st.status, 200);
  assert.ok('standing' in st.data && 'data' in st.data);
  // Schüler darf den Vorschlag nicht abrufen.
  assert.equal((await student('GET', `/students/${studentId}/standing`)).status, 403);
});

test('Zeugnis: Fachnoten, überschreibbarer Durchschnitt und Klassenübersicht', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const studentId = (await student('GET', '/auth/me')).data.user.id;

  const per = await leitung('POST', '/report-periods', { name: 'Testhalbjahr' });
  assert.equal(per.status, 200);
  const periodId = per.data.period.id;

  const rep = await teacher('POST', '/reports', { studentId, periodId });
  assert.equal(rep.status, 200);
  const rid = rep.data.report.id;
  assert.ok(Array.isArray(rep.data.report.grades));

  // Noten: Qur'an=2, Tajwid=1 -> Durchschnitt 1,5.
  const patched = await teacher('PATCH', `/reports/${rid}`, { grades: [{ subject: 'quran', grade: 2 }, { subject: 'tajwid', grade: 1 }] });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.report.average, 1.5);
  assert.equal(patched.data.report.effectiveAverage, 1.5);

  // Durchschnitt überschreiben -> effektiv 2,0; berechneter bleibt 1,5.
  const ov = await teacher('PATCH', `/reports/${rid}`, { averageOverride: 2 });
  assert.equal(ov.data.report.effectiveAverage, 2);
  assert.equal(ov.data.report.average, 1.5);

  // Klassenübersicht (Lehrkraft) enthält den Schüler mit Ø 2,0.
  const ovw = await teacher('GET', `/reports/overview?periodId=${periodId}`);
  assert.equal(ovw.status, 200);
  const row = ovw.data.rows.find((r) => r.studentId === studentId);
  assert.ok(row && row.effectiveAverage === 2);

  // Schüler darf die Klassenübersicht NICHT abrufen.
  assert.equal((await student('GET', `/reports/overview?periodId=${periodId}`)).status, 403);
});

test('falsches Passwort wird abgelehnt', async () => {
  const c = client();
  const r = await c('POST', '/auth/login', { email: 'schueler@dbz.de', password: 'falsch' });
  assert.equal(r.status, 401);
});

test('Schüler sieht nur eigene Aufgaben und kann sich nicht als Admin ausgeben', async () => {
  const c = await loginAs('schueler@dbz.de');
  const me = await c('GET', '/auth/me');
  assert.equal(me.data.user.role, 'schueler');

  const asg = await c('GET', '/assignments');
  assert.ok(Array.isArray(asg.data.assignments));
  assert.ok(asg.data.assignments.length >= 1);

  // Admin-Route ist für Schüler gesperrt (serverseitig).
  const admin = await c('GET', '/admin/users');
  assert.equal(admin.status, 403);
});

test('QR-Check-in: Serverzeit, korrekter Status, kein Doppel-Check-in', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const today = await teacher('GET', '/sessions/today');
  const session = today.data.sessions[0];
  assert.ok(session, 'heutige Sitzung sollte existieren');

  await teacher('POST', `/sessions/${session.id}/start`);
  const qr = await teacher('POST', `/sessions/${session.id}/qr`);
  assert.equal(qr.status, 200);
  assert.ok(qr.data.token);

  const student = await loginAs('schueler@dbz.de');
  const chk = await student('POST', '/checkin', { token: qr.data.token });
  assert.equal(chk.status, 200);
  assert.ok(['present', 'late'].includes(chk.data.status));

  // Zweiter Check-in erzeugt keinen neuen Datensatz.
  const again = await student('POST', '/checkin', { token: qr.data.token });
  assert.equal(again.data.already, true);

  const path = '/sessions/' + session.id + '/attendance';
  const scans = async () => (await teacher('GET', path)).data.attendance.filter(r => r.source === 'qr');
  const before = (await scans()).find(r => r.canConfirm);
  assert.ok(before);
  const body = {studentId:before.studentId, version:before.version};
  const confirm = path + '/confirm';
  assert.equal((await student('POST', confirm, body)).status, 403);
  assert.equal((await teacher('POST', confirm, {...body,version:'open'})).status, 409);
  assert.equal((await teacher('POST', confirm, body)).status, 200);
  assert.equal((await teacher('POST', confirm, body)).status, 409);
  const after = (await scans()).find(r => r.studentId === before.studentId);
  assert.equal(after.qrConfirmed, true);
  assert.equal(after.canConfirm, false);
  for (const key of ['checkInAt','minutesLate','status']) assert.equal(after[key], before[key]);

  // Auch das Löschen und Zurücksetzen berücksichtigt die verknüpfte Elternrolle.
  const {db} = await import('../store.js');
  const account = db.all('users').find(u => u.email === 'lehrer@dbz.de');
  const links = account.linkedAccountIds;
  const parent = db.all('users').find(u => u.childIds?.includes(before.studentId));
  assert.ok(parent);
  try {
    account.linkedAccountIds = [parent.id];
    assert.equal((await scans()).find(r => r.studentId === before.studentId).readOnly, true);
    assert.equal((await teacher('DELETE', path + '/' + before.studentId)).status, 403);
    assert.equal((await teacher('POST', '/sessions/' + session.id + '/reset', {})).status, 403);
    assert.equal((await scans()).find(r => r.studentId === before.studentId).version, after.version);
  } finally { account.linkedAccountIds = links; }

  // Falscher Token wird abgelehnt.
  const bad = await student('POST', '/checkin', { token: 'ungueltig' });
  assert.equal(bad.status, 400);
});

test('Abwesenheitsantrag: Schüler stellt, kann ihn nicht selbst genehmigen, Lehrer entscheidet', async () => {
  const student = await loginAs('schueler@dbz.de');
  const create = await student('POST', '/absence-requests', {
    requestType: 'absent',
    reasonCategory: 'krankheit',
    comment: 'Assalamu alaikum, mein Kind ist heute krank (Erkältung) und kann leider nicht am Unterricht teilnehmen.',
  });
  assert.equal(create.status, 200);
  const id = create.data.request.id;

  // Schüler darf nicht entscheiden.
  const selfDecide = await student('POST', `/absence-requests/${id}/decide`, { decision: 'approve' });
  assert.equal(selfDecide.status, 403);

  // Lehrer genehmigt.
  const teacher = await loginAs('lehrer@dbz.de');
  const session = (await teacher('GET','/sessions/today')).data.sessions[0];
  const roster = async () => (await teacher('GET','/sessions/' + session.id + '/attendance')).data.attendance
    .find(r => r.studentId === create.data.request.studentId);
  const pending = await roster();
  assert.equal(pending.pendingExcuse, true);
  assert.equal(pending.provisional, null);
  assert.equal(Object.hasOwn(pending,'comment'), false);
  const decide = await teacher('POST', `/absence-requests/${id}/decide`, { decision: 'approve' });
  assert.equal(decide.status, 200);
  assert.equal(decide.data.status, 'approved');
  assert.equal((await roster()).pendingExcuse, false);
});

test('Abwesenheitsantrag: Grußformel allein reicht nicht als Begründung (auch wenn >= 30 Zeichen)', async () => {
  const student = await loginAs('schueler@dbz.de');
  const paddedGreeting = await student('POST', '/absence-requests', {
    requestType: 'absent', reasonCategory: 'krankheit',
    comment: 'As-salamu alaikum wa rahmatullahi wa barakatuh, liebe Lehrerin, vielen Dank, mit freundlichen Grüßen',
  });
  assert.equal(paddedGreeting.status, 400, 'Reine Grußformel ohne echten Grund wird abgelehnt');

  const realReason = await student('POST', '/absence-requests', {
    requestType: 'absent', reasonCategory: 'krankheit',
    sessionDate: '2025-01-11', comment: 'Assalamu alaikum, starke Bauchschmerzen und Fieber seit heute früh.',
  });
  assert.equal(realReason.status, 200, 'Kurze, aber echte Begründung wird akzeptiert');
});

test('Abwesenheitsantrag: Rückfrage in der App klären (nicht extern) - Antwort setzt Antrag zurück auf offen', async () => {
  const student = await loginAs('schueler@dbz.de');
  const create = await student('POST', '/absence-requests', {
    requestType: 'absent', reasonCategory: 'sonstiges',
    sessionDate: '2025-01-18', comment: 'Muss heute leider zu einem Termin, kann nicht am Unterricht teilnehmen.',
  });
  const id = create.data.request.id;

  const teacher = await loginAs('lehrer@dbz.de');
  const ask = await teacher('POST', `/absence-requests/${id}/decide`, { decision: 'needs_info' });
  assert.equal(ask.status, 200);
  assert.equal(ask.data.status, 'needs_info');

  const question = await teacher('POST', `/absence-requests/${id}/comments`, { body: 'Was für ein Termin genau?' });
  assert.equal(question.status, 200);

  // Schüler sieht die Rückfrage und antwortet -> Antrag geht zurück auf "pending".
  const listForStudent = await student('GET', '/absence-requests');
  const seen = listForStudent.data.requests.find((r) => r.id === id);
  assert.equal(seen.comments[0].body, 'Was für ein Termin genau?');

  const reply = await student('POST', `/absence-requests/${id}/comments`, { body: 'Arzttermin, ich schicke den Nachweis nach.' });
  assert.equal(reply.status, 200);
  assert.equal(reply.data.request.status, 'pending', 'Antwort setzt den Antrag automatisch zurück auf offen');

  const teacherView = await teacher('GET', '/absence-requests');
  const seenByTeacher = teacherView.data.requests.find((r) => r.id === id);
  assert.equal(seenByTeacher.status, 'pending');
  assert.equal(seenByTeacher.comments.length, 2);
});

test('Hausaufgabe: Textabgabe funktioniert und erscheint in der Korrekturqueue', async () => {
  const student = await loginAs('schueler@dbz.de');
  const list = await student('GET', '/assignments');
  const asgId = list.data.assignments[0].id;

  // Textabgabe (multipart mit Feld "text")
  const form = new FormData();
  form.set('text', 'Meine schriftliche Abgabe.');
  const res = await fetch(base + '/api/assignments/' + asgId + '/submit', {
    method: 'POST',
    headers: { cookie: await cookieFor('schueler@dbz.de') },
    body: form,
  });
  assert.equal(res.status, 200);

  const teacher = await loginAs('lehrer@dbz.de');
  const queue = await teacher('GET', '/review-queue');
  assert.ok(queue.data.submissions.some((s) => s.assignmentId === asgId));
});

test('Vertretungslehrer/Fremde können fremde Klassen nicht verwalten', async () => {
  // Eltern dürfen keine Anwesenheitsübersicht einer Klasse abrufen.
  const eltern = await loginAs('eltern@dbz.de');
  const r = await eltern('GET', '/classes/class_3/attendance-overview');
  assert.equal(r.status, 403);
});

test('Passwort ändern: falsches aktuelles Passwort abgelehnt, danach neues gültig', async () => {
  const c = await loginAs('leitung@dbz.de');
  // falsches aktuelles Passwort
  const wrong = await c('PATCH', '/me/password', { currentPassword: 'falsch', newPassword: 'neuespw' });
  assert.equal(wrong.status, 400);
  // korrekt ändern
  const ok = await c('PATCH', '/me/password', { currentPassword: 'demo1234', newPassword: 'neuespw123' });
  assert.equal(ok.status, 200);
  // altes Passwort funktioniert nicht mehr, neues schon
  const oldLogin = client();
  assert.equal((await oldLogin('POST', '/auth/login', { email: 'leitung@dbz.de', password: 'demo1234' })).status, 401);
  const newLogin = client();
  assert.equal((await newLogin('POST', '/auth/login', { email: 'leitung@dbz.de', password: 'neuespw123' })).status, 200);
  // zurücksetzen, damit andere Tests unberührt bleiben
  await newLogin('PATCH', '/me/password', { currentPassword: 'neuespw123', newPassword: 'demo1234' });
});

test('Verhalten: Sichtbarkeit für Schüler und Eltern wird durchgesetzt', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const visible = await teacher('POST', '/behavior', {
    studentId: 'user_yusuf', classId: 'class_3', category: 'adab', tone: 'positive',
    note: 'Sehr gutes Benehmen', visibleToStudent: true, visibleToParent: true,
  });
  assert.equal(visible.status, 200);
  const hidden = await teacher('POST', '/behavior', {
    studentId: 'user_yusuf', classId: 'class_3', category: 'participation', tone: 'negative',
    note: 'Interne Notiz', visibleToStudent: false, visibleToParent: false,
  });
  assert.equal(hidden.status, 200);

  // Schüler sieht nur den sichtbaren Vermerk
  const student = await loginAs('schueler@dbz.de');
  const sList = await student('GET', '/behavior');
  assert.ok(sList.data.records.some((r) => r.note === 'Sehr gutes Benehmen'));
  assert.ok(!sList.data.records.some((r) => r.note === 'Interne Notiz'));

  // Eltern sehen den für Eltern freigegebenen Vermerk des eigenen Kindes
  const parent = await loginAs('eltern@dbz.de');
  const pList = await parent('GET', '/behavior?studentId=user_yusuf');
  assert.ok(pList.data.records.some((r) => r.note === 'Sehr gutes Benehmen'));
  // Eltern dürfen keine fremden Kinder abfragen
  const forbidden = await parent('GET', '/behavior?studentId=user_amina');
  assert.equal(forbidden.status, 403);
});

test('Verhalten: Audio-Rückmeldung statt/zusätzlich zu Text', async () => {
  const form = new FormData();
  form.set('studentId', 'user_yusuf');
  form.set('classId', 'class_3');
  form.set('category', 'adab');
  form.set('tone', 'positive');
  form.set('visibleToStudent', 'true');
  form.set('visibleToParent', 'true');
  form.set('audio', new Blob([Buffer.from('AUDIO-FEEDBACK-DATA')], { type: 'audio/webm' }), 'rueckmeldung.webm');
  const res = await fetch(base + '/api/behavior', {
    method: 'POST',
    headers: { cookie: await cookieFor('lehrer@dbz.de') },
    body: form,
  });
  assert.equal(res.status, 200, 'Audio allein (ohne Text) reicht als Rückmeldung');
  const created = await res.json();
  assert.equal(created.record.visibleToStudent, true, 'boolean aus multipart/form-data korrekt ausgewertet (nicht der String "true")');

  const student = await loginAs('schueler@dbz.de');
  const list = await student('GET', '/behavior');
  const rec = list.data.records.find((r) => r.id === created.record.id);
  assert.ok(rec.hasAudio, 'Schüler sieht, dass eine Audio-Nachricht vorhanden ist');

  const audio = await student('GET', `/behavior/${rec.id}/audio`);
  assert.equal(audio.status, 200);
});

test('Schülerprofil: Lehrer und eigenes Elternteil dürfen, Fremde nicht', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const t = await teacher('GET', '/students/user_yusuf/profile');
  assert.equal(t.status, 200);
  assert.equal(t.data.student.name, 'Yusuf');
  assert.ok(t.data.attendance && Array.isArray(t.data.assignments));

  const parent = await loginAs('eltern@dbz.de');
  assert.equal((await parent('GET', '/students/user_yusuf/profile')).status, 200);
  // fremdes Kind: kein Zugriff
  assert.equal((await parent('GET', '/students/user_amina/profile')).status, 403);
});

test('Strafen: Klassensprecher erfasst (pending), Lehrer genehmigt, Schüler sieht, dann erledigt', async () => {
  const sprecher = await loginAs('sprecher@dbz.de');
  const create = await sprecher('POST', '/penalties', {
    classId: 'class_3', studentId: 'user_yusuf', type: 'pages', amount: 5, reason: 'Hausaufgabe vergessen',
  });
  assert.equal(create.status, 200);
  assert.equal(create.data.penalty.status, 'pending');
  const id = create.data.penalty.id;

  // Schüler darf keine Strafe erfassen und sieht die noch nicht genehmigte nicht.
  const student = await loginAs('schueler@dbz.de');
  assert.equal(
    (await student('POST', '/penalties', { classId: 'class_3', studentId: 'user_yusuf', type: 'pages', amount: 1, reason: 'x' })).status,
    403,
  );
  assert.ok(!(await student('GET', '/penalties')).data.penalties.some((p) => p.id === id));

  // Lehrer genehmigt -> offen.
  const teacher = await loginAs('lehrer@dbz.de');
  const appr = await teacher('POST', `/penalties/${id}/approve`);
  assert.equal(appr.status, 200);
  assert.equal(appr.data.penalty.status, 'approved');

  // Jetzt sieht der Schüler die offene Strafe.
  const s2 = await loginAs('schueler@dbz.de');
  assert.ok((await s2('GET', '/penalties')).data.penalties.some((p) => p.id === id && p.status === 'approved'));

  // Lehrer verbucht als erledigt.
  const settle = await teacher('POST', `/penalties/${id}/settle`);
  assert.equal(settle.status, 200);
  assert.equal(settle.data.penalty.status, 'settled');
});

test('Strafen: Lehrer erfasst direkt genehmigt; ungültiger Schüler wird abgelehnt', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const direct = await teacher('POST', '/penalties', {
    classId: 'class_3', studentId: 'user_yusuf', type: 'money', amount: 2, reason: 'Direkt',
  });
  assert.equal(direct.status, 200);
  assert.equal(direct.data.penalty.status, 'approved');

  const bad = await teacher('POST', '/penalties', {
    classId: 'class_3', studentId: 'user_nobody', type: 'money', amount: 2, reason: 'x',
  });
  assert.equal(bad.status, 400);
});

test('Eltern↔Kind: Verknüpfung per Familien-Code, falscher Code abgelehnt, Zugriff erst danach', async () => {
  // Lehrer holt den Familien-Code eines (noch nicht verknüpften) Schülers.
  const teacher = await loginAs('lehrer@dbz.de');
  const codeRes = await teacher('GET', '/students/user_amina/family-code');
  assert.equal(codeRes.status, 200);
  const code = codeRes.data.code;
  assert.ok(code && code.length >= 6);

  const parent = await loginAs('eltern@dbz.de');
  // Vor Verknüpfung: kein Zugriff auf Aminas Profil.
  assert.equal((await parent('GET', '/students/user_amina/profile')).status, 403);
  // Falscher Code wird abgelehnt.
  assert.equal((await parent('POST', '/family/link', { code: 'XXXXXX' })).status, 404);
  // Richtiger Code verknüpft.
  const link = await parent('POST', '/family/link', { code });
  assert.equal(link.status, 200);
  assert.equal(link.data.child.id, 'user_amina');
  // Doppelte Verknüpfung wird abgelehnt.
  assert.equal((await parent('POST', '/family/link', { code })).status, 400);
  // Jetzt Zugriff auf Aminas Profil und Kind erscheint in der Liste.
  assert.equal((await parent('GET', '/students/user_amina/profile')).status, 200);
  assert.ok((await parent('GET', '/family/children')).data.children.some((c) => c.id === 'user_amina'));

  // Wieder lösen -> erneut kein Zugriff.
  assert.equal((await parent('POST', '/family/unlink', { childId: 'user_amina' })).status, 200);
  assert.equal((await parent('GET', '/students/user_amina/profile')).status, 403);
});

test('Familien-Code: Fremde (anderes Elternteil) bekommt den Code eines Kindes nicht', async () => {
  const parent = await loginAs('eltern@dbz.de');
  // Eltern dürfen den Code nicht über die Verwalter-Route abrufen.
  assert.equal((await parent('GET', '/students/user_yusuf/family-code')).status, 403);
});

test('Nachrichten: Bild-Anhang senden & abrufen, Reaktion umschalten, Fremde gesperrt', async () => {
  const teacher = await loginAs('lehrer@dbz.de');

  // Thread mit Bild-Anhang starten (multipart).
  const form = new FormData();
  form.set('recipientId', 'user_yusuf');
  form.set('body', 'Schau dir das an');
  form.set('file', new Blob([Buffer.from('PNGDATA')], { type: 'image/png' }), 'bild.png');
  const res = await fetch(base + '/api/threads', {
    method: 'POST',
    headers: { cookie: await cookieFor('lehrer@dbz.de') },
    body: form,
  });
  assert.equal(res.status, 200);
  const { threadId } = await res.json();

  // Nachricht mit Datei erscheint; interner Dateiname wird NICHT mitgesendet.
  const th = await teacher('GET', `/threads/${threadId}`);
  const msg = th.data.thread.messages.find((m) => m.file);
  assert.ok(msg && msg.file.kind === 'image');
  assert.equal(msg.file.filename, undefined);

  // Anhang ist für Teilnehmer abrufbar …
  const dl = await fetch(base + `/api/threads/${threadId}/messages/${msg.id}/file`, {
    headers: { cookie: await cookieFor('lehrer@dbz.de') },
  });
  assert.equal(dl.status, 200);
  // … aber nicht für Fremde.
  const forbidden = await fetch(base + `/api/threads/${threadId}/messages/${msg.id}/file`, {
    headers: { cookie: await cookieFor('sprecher@dbz.de') },
  });
  assert.equal(forbidden.status, 403);

  // Reaktion setzen und wieder entfernen (umschalten).
  const r1 = await teacher('POST', `/threads/${threadId}/messages/${msg.id}/react`, { emoji: '👍' });
  assert.ok(Array.isArray(r1.data.reactions['👍']) && r1.data.reactions['👍'].length === 1);
  const r2 = await teacher('POST', `/threads/${threadId}/messages/${msg.id}/react`, { emoji: '👍' });
  assert.equal(r2.data.reactions['👍'], undefined);
  // Ungültige Reaktion wird abgelehnt.
  assert.equal((await teacher('POST', `/threads/${threadId}/messages/${msg.id}/react`, { emoji: '💣' })).status, 400);

  // Reine Textnachricht (JSON) funktioniert weiterhin.
  const textMsg = await teacher('POST', `/threads/${threadId}/messages`, { body: 'nur Text' });
  assert.equal(textMsg.status, 200);
  assert.equal(textMsg.data.message.body, 'nur Text');
});

test('Klassenliste: Kennzahlen je Schüler, nur für Verwalter', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const r = await teacher('GET', '/classes/class_3/roster');
  assert.equal(r.status, 200);
  assert.equal(r.data.class.id, 'class_3');
  const yusuf = r.data.rows.find((x) => x.id === 'user_yusuf');
  assert.ok(yusuf, 'Yusuf in der Liste');
  // erwartete Kennzahl-Felder vorhanden
  for (const key of ['attendanceRate', 'unexcused', 'openAssignments', 'overdueAssignments', 'penaltyMoney', 'penaltyPages', 'negativeBehavior']) {
    assert.ok(key in yusuf, `Feld ${key} fehlt`);
  }

  // Schüler dürfen die Klassenliste nicht abrufen.
  const student = await loginAs('schueler@dbz.de');
  assert.equal((await student('GET', '/classes/class_3/roster')).status, 403);
});

test('Leitungs-Überblick: Kennzahlen aggregiert, nur für Leitung/Admin', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  const r = await leitung('GET', '/leadership/overview');
  assert.equal(r.status, 200);
  assert.ok(r.data.counts.students >= 1, 'Schülerzahl');
  assert.ok(Array.isArray(r.data.classes) && r.data.classes.some((c) => c.id === 'class_3'));
  for (const key of ['pendingApprovals', 'openMoney', 'openPages', 'openCount']) {
    assert.ok(key in r.data.penalties, `Feld ${key} fehlt`);
  }

  // Lehrer (kein Admin) darf nicht.
  const teacher = await loginAs('lehrer@dbz.de');
  assert.equal((await teacher('GET', '/leadership/overview')).status, 403);
});

test('Dashboard: jede Rolle bekommt ihre eigene Startseiten-Kennung (nicht die des Lehrers)', async () => {
  const admin = await loginAs('admin@dbz.de');
  const dAdmin = await admin('GET', '/dashboard');
  assert.equal(dAdmin.data.role, 'admin', 'Admin sieht die Verwaltungs-Startseite, nicht die Lehrer-Startseite');
  assert.ok(dAdmin.data.stats, 'Admin-Kennzahlen vorhanden');

  const leitung = await loginAs('leitung@dbz.de');
  assert.equal((await leitung('GET', '/dashboard')).data.role, 'admin');

  const teacher = await loginAs('lehrer@dbz.de');
  const dTeacher = await teacher('GET', '/dashboard');
  assert.equal(dTeacher.data.role, 'lehrer');
  assert.ok(Array.isArray(dTeacher.data.todaySessions));

  const sprecher = await loginAs('sprecher@dbz.de');
  const dSprecher = await sprecher('GET', '/dashboard');
  assert.equal(dSprecher.data.role, 'klassensprecher', 'Klassensprecher bekommt eigene Kennung für die Zusatzkarte');
  assert.ok(Array.isArray(dSprecher.data.openAssignments), 'bekommt trotzdem die Schüler-Felder (Aufgaben)');

  const student = await loginAs('schueler@dbz.de');
  assert.equal((await student('GET', '/dashboard')).data.role, 'schueler');
});

test('Leitungs-Überblick: Schülerzahl org-weit vs. Klassenzuordnung -- unassignedStudents erklärt die Differenz', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  const admin = await loginAs('admin@dbz.de'); // super_admin: legt Nutzer sofort an (kein pending change_request)
  const before = (await leitung('GET', '/leadership/overview')).data.counts;

  // Schüler OHNE Klassenzuordnung anlegen -> zählt org-weit mit, aber in
  // keiner Klassenliste.
  const stamp = Date.now();
  const mk = await admin('POST', '/admin/users', { name: 'Unzugeordnet', email: `unzugeordnet-${stamp}@dbz.de`, password: 'passwort1', role: 'schueler', classIds: [] });
  assert.ok(mk.data.user, 'super_admin legt sofort an (kein pending)');

  const after = (await leitung('GET', '/leadership/overview')).data;
  assert.equal(after.counts.students, before.students + 1, 'org-weite Schülerzahl steigt um 1');
  assert.equal(after.counts.unassignedStudents, before.unassignedStudents + 1, 'unassignedStudents steigt um 1');

  const sumInClasses = after.classes.reduce((s, c) => s + c.students, 0);
  assert.equal(after.counts.students - after.counts.unassignedStudents, sumInClasses, '"zugeordnet" entspricht exakt der Summe der Klassenlisten');
});

test('Audit-Log: löst Akteur- und Objektnamen aus tatsächlich gespeicherten Daten auf', async () => {
  const admin = await loginAs('admin@dbz.de');
  const yusuf = (await admin('GET', '/admin/users')).data.users.find((u) => u.email === 'schueler@dbz.de');
  const patch = await admin('PATCH', `/admin/users/${yusuf.id}`, { status: 'active' });
  assert.equal(patch.status, 200);

  const logs = (await admin('GET', '/admin/audit')).data.logs;
  const entry = logs.find((l) => l.action === 'user.update' && l.entityId === yusuf.id);
  assert.ok(entry, 'Audit-Eintrag für die Änderung vorhanden');
  assert.equal(entry.actorName, 'System-Administrator', 'Akteur wird namentlich aufgelöst (kein Erfinden, nur Lookup)');
  assert.equal(entry.entityName, yusuf.name, 'betroffener Nutzer wird namentlich aufgelöst');
  assert.ok(entry.before && typeof entry.before === 'object', 'Vorher-Zustand bleibt wie gespeichert erhalten');
  assert.ok(!('passwordHash' in entry.before) && !('passwordHash' in (entry.after || {})), 'kein Passwort-Hash im Audit-Log');
});

test('Kalender: eigener Termin mit Wiederholung erscheint, ist privat, editier-/löschbar', async () => {
  const student = await loginAs('schueler@dbz.de');
  const create = await student('POST', '/events', {
    title: 'Fußball', date: '2026-09-01', allDay: false, startTime: '17:00', endTime: '18:30',
    category: 'sport', recurrence: { freq: 'weekly', until: '2026-09-30' },
  });
  assert.equal(create.status, 200);
  const id = create.data.event.id;

  // Im Kalender-Bereich als mehrere Vorkommen (wöchentlich) sichtbar.
  const cal = await student('GET', '/calendar?from=2026-09-01&to=2026-09-30');
  const mine = cal.data.events.filter((e) => e.type === 'personal' && e.id === id);
  assert.ok(mine.length >= 4, 'mind. 4 wöchentliche Vorkommen');
  assert.equal(mine[0].category, 'sport');

  // Privat: ein anderer Nutzer sieht den Termin nicht.
  const other = await loginAs('lehrer@dbz.de');
  const calOther = await other('GET', '/calendar?from=2026-09-01&to=2026-09-30');
  assert.ok(!calOther.data.events.some((e) => e.id === id));
  // … und darf ihn nicht löschen.
  assert.equal((await other('DELETE', `/events/${id}`)).status, 404);

  // Bearbeiten & löschen durch den Besitzer.
  const patched = await student('PATCH', `/events/${id}`, { title: 'Fußballtraining' });
  assert.equal(patched.data.event.title, 'Fußballtraining');
  assert.equal((await student('DELETE', `/events/${id}`)).status, 200);
});

test("Qur'an: Ayah-Notiz setzen legt Lesezeichen an und ist privat", async () => {
  const student = await loginAs('schueler@dbz.de');
  const set = await student('POST', '/quran/notes', { surah: 1, ayah: 2, note: 'Ghunnah beachten' });
  assert.equal(set.status, 200);
  assert.equal(set.data.bookmark.note, 'Ghunnah beachten');

  // Notiz erscheint in den eigenen Lesezeichen.
  const me = await student('GET', '/quran/me');
  assert.ok(me.data.bookmarks.some((b) => b.surah === 1 && b.ayah === 2 && b.note === 'Ghunnah beachten'));

  // Ein anderer Nutzer sieht die Notiz nicht.
  const other = await loginAs('lehrer@dbz.de');
  const meOther = await other('GET', '/quran/me');
  assert.ok(!meOther.data.bookmarks.some((b) => b.note === 'Ghunnah beachten'));
});

test("Qur'an: Tafsir-Ausgaben verfügbar, ungültige Ayah abgewiesen", async () => {
  const student = await loginAs('schueler@dbz.de');
  const eds = await student('GET', '/quran/tafsir-editions');
  assert.equal(eds.status, 200);
  assert.ok(eds.data.editions.some((e) => e.key === 'saadi'));
  assert.ok(eds.data.editions.some((e) => e.key === 'ibnkathir'));

  // Ungültige Sure -> 404 (ohne externen Abruf).
  const bad = await student('GET', '/quran/tafsir/999/1');
  assert.equal(bad.status, 404);
  // Tadschwid: ungültige Sure ebenfalls 404 (ohne externen Abruf).
  assert.equal((await student('GET', '/quran/tajweed/999')).status, 404);

  // Rezitatoren: nur solche mit durchgehender Datei + Zeitmarken.
  const recs = await student('GET', '/quran/reciters');
  assert.equal(recs.status, 200);
  assert.ok(recs.data.reciters.some((r) => r.id === 'ar.alafasy'));
  assert.ok(recs.data.reciters.length >= 5);
  // Durchgehendes Audio: ungültige Sure -> 404 (ohne externen Abruf).
  assert.equal((await student('GET', '/quran/audio/999')).status, 404);
});

test('Kalender: Schüler sieht Unterrichtstermine und Hausaufgaben-Frist', async () => {
  const student = await loginAs('schueler@dbz.de');
  // Fenster dynamisch (dieser + nächster Monat), da der Seed relativ zu heute plant.
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth() - 1, 1).toISOString().slice(0, 10);
  const to = new Date(now.getFullYear(), now.getMonth() + 2, 0).toISOString().slice(0, 10);
  const r = await student('GET', `/calendar?from=${from}&to=${to}`);
  assert.equal(r.status, 200);
  assert.ok(r.data.events.some((e) => e.type === 'lesson'), 'mind. ein Unterrichtstermin');
  assert.ok(r.data.events.some((e) => e.type === 'deadline'), 'mind. eine Frist');
});

test('Bericht: Lehrer erstellt und gibt frei, erst danach für Eltern sichtbar', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const gen = await teacher('POST', '/reports', { studentId: 'user_yusuf', periodId: 'period_probation' });
  assert.equal(gen.status, 200);
  const id = gen.data.report.id;
  assert.ok(gen.data.report.data.attendance, 'Kennzahlen vorhanden');

  // Vor Freigabe: Eltern sehen ihn nicht
  const parent = await loginAs('eltern@dbz.de');
  assert.ok(!(await parent('GET', '/reports')).data.reports.some((r) => r.id === id));

  // Kommentar + Freigabe
  await teacher('PATCH', `/reports/${id}`, { teacherComment: 'Guter Fortschritt.', status: 'released' });

  // Jetzt sehen Eltern den freigegebenen Bericht
  const parent2 = await loginAs('eltern@dbz.de');
  const seen = await parent2('GET', '/reports');
  assert.ok(seen.data.reports.some((r) => r.id === id && r.status === 'released'));
});

test('Prüfung: Auto-Korrektur, Freitext-Bewertung, Ergebnis erst nach Freigabe', async () => {
  const student = await loginAs('schueler@dbz.de');
  // Prüfung ohne Lösungen sichtbar
  const detail = await student('GET', '/exams/exam_demo');
  assert.equal(detail.status, 200);
  assert.ok(!JSON.stringify(detail.data.exam.questions).includes('correct'), 'keine Lösungen an Schüler');

  await student('POST', '/exams/exam_demo/attempt');
  const submit = await student('POST', '/exams/exam_demo/submit', {
    answers: [
      { questionId: 'q0', selected: ['o0_1'] }, // richtig (1 P)
      { questionId: 'q1', selected: ['o1_0', 'o1_1', 'o1_2'] }, // richtig (2 P)
      { questionId: 'q2', text: 'Tawhid ist die Einheit Allahs.' },
    ],
  });
  assert.equal(submit.status, 200);

  // Vor Freigabe kein Ergebnis
  const beforeRelease = await student('GET', '/exams');
  const ex = beforeRelease.data.exams.find((e) => e.id === 'exam_demo');
  assert.equal(ex.studentStatus, 'submitted');
  assert.equal(ex.result, null);

  // Lehrer bewertet Freitext (3 P) und gibt frei
  const teacher = await loginAs('lehrer@dbz.de');
  const attempts = await teacher('GET', '/exams/exam_demo/attempts');
  const att = attempts.data.attempts.find((a) => a.studentId === 'user_yusuf');
  assert.ok(att);
  const grade = await teacher('POST', `/attempts/${att.id}/grade`, { awarded: { q2: 3 }, release: true });
  assert.equal(grade.status, 200);
  assert.equal(grade.data.scores.total, 6); // 1 + 2 + 3
  assert.equal(grade.data.scores.max, 6);

  // Schüler sieht jetzt das freigegebene Ergebnis
  const after = await loginAs('schueler@dbz.de');
  const ex2 = (await after('GET', '/exams')).data.exams.find((e) => e.id === 'exam_demo');
  assert.equal(ex2.studentStatus, 'released');
  assert.equal(ex2.result.total, 6);
  assert.equal(ex2.result.passed, true);
});

test('Hifz: Lehrer erfasst bestandene Rezitation, Fortschritt zählt, Eltern sehen', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const rec = await teacher('POST', '/quran-goals/goal_demo/attempt', {
    tajwid: 8, pronunciation: 9, fluency: 7, memorization: 9, errorCount: 2, passed: true, note: 'MashaAllah',
  });
  assert.equal(rec.status, 200);
  assert.equal(rec.data.goal.status, 'passed');

  // Schüler sieht Fortschritt (15 Ayat der letzten 3 Suren)
  const student = await loginAs('schueler@dbz.de');
  const mine = await student('GET', '/quran-goals');
  assert.equal(mine.data.summary.memorizedAyat, 15);
  assert.ok(mine.data.goals.some((g) => g.id === 'goal_demo' && g.status === 'passed'));

  // Eltern dürfen nur eigenes Kind abfragen
  const parent = await loginAs('eltern@dbz.de');
  assert.equal((await parent('GET', '/quran-goals?studentId=user_amina')).status, 403);
  assert.equal((await parent('GET', '/quran-goals?studentId=user_yusuf')).status, 200);
});

test('Ankündigungen: Leitung an alle, Lehrer nur eigene Klasse', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  const all = await leitung('POST', '/announcements', {
    title: 'Ferienbeginn', body: 'Die Sommerferien beginnen nächste Woche.', audience: { type: 'all' },
  });
  assert.equal(all.status, 200);

  // Schüler sieht die Ankündigung an alle
  const student = await loginAs('schueler@dbz.de');
  const seen = await student('GET', '/announcements');
  assert.ok(seen.data.announcements.some((a) => a.title === 'Ferienbeginn'));

  // Lehrer darf NICHT an alle, aber an die eigene Klasse
  const teacher = await loginAs('lehrer@dbz.de');
  assert.equal((await teacher('POST', '/announcements', { title: 'X', body: 'Y', audience: { type: 'all' } })).status, 403);
  const cls = await teacher('POST', '/announcements', { title: 'Test morgen', body: 'Bitte lernen.', audience: { type: 'class', classId: 'class_3' } });
  assert.equal(cls.status, 200);

  // Schüler der Klasse sieht auch die Klassen-Ankündigung
  const student2 = await loginAs('schueler@dbz.de');
  assert.ok((await student2('GET', '/announcements')).data.announcements.some((a) => a.title === 'Test morgen'));
});

test('Admin: Nutzer verwalten – deaktivieren sperrt Login, Super-Admin geschützt', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  // Konto deaktivieren
  const dis = await leitung('PATCH', '/admin/users/user_amina', { status: 'disabled' });
  assert.equal(dis.status, 200);
  const login = client();
  assert.equal((await login('POST', '/auth/login', { email: 'amina@dbz.de', password: 'demo1234' })).status, 403);
  // Wieder aktivieren
  await leitung('PATCH', '/admin/users/user_amina', { status: 'active' });

  // Eltern mit Kind verknüpfen (idempotent)
  const link = await leitung('PATCH', '/admin/users/user_eltern', { childIds: ['user_yusuf', 'user_amina'] });
  assert.equal(link.status, 200);
  assert.deepEqual(link.data.user.childIds, ['user_yusuf', 'user_amina']);

  // Leitung darf den System-Administrator NICHT bearbeiten
  assert.equal((await leitung('PATCH', '/admin/users/user_admin', { name: 'X' })).status, 403);
});

test('Materialien: Lehrer teilt für Klasse, Schüler sieht; schulweit nur Leitung', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const m = await teacher('POST', '/materials', {
    title: 'Tajwid-Regeln (Notiz)', materialType: 'note', body: 'Bitte Merkblatt lesen.', classId: 'class_3', subjectId: 'tajwid',
  });
  assert.equal(m.status, 200);
  // Lehrer darf NICHT schulweit
  assert.equal((await teacher('POST', '/materials', { title: 'X', materialType: 'note', body: 'y' })).status, 403);

  // Schüler der Klasse sieht das Material
  const student = await loginAs('schueler@dbz.de');
  const seen = await student('GET', '/materials');
  assert.ok(seen.data.materials.some((x) => x.title === 'Tajwid-Regeln (Notiz)'));

  // Leitung darf schulweit
  const leitung = await loginAs('leitung@dbz.de');
  assert.equal((await leitung('POST', '/materials', { title: 'Schulordnung', materialType: 'link', url: 'https://example.org' })).status, 200);
  // Schüler sieht auch schulweites Material
  const student2 = await loginAs('schueler@dbz.de');
  assert.ok((await student2('GET', '/materials')).data.materials.some((x) => x.title === 'Schulordnung'));
});

test('Qur\'an: Surenliste liefert 114 Suren mit Ayah-Anzahl', async () => {
  const c = await loginAs('schueler@dbz.de');
  const r = await c('GET', '/quran/surahs');
  assert.equal(r.status, 200);
  assert.equal(r.data.surahs.length, 114);
  assert.equal(r.data.surahs[0].name, 'Al-Fatihah');
  assert.equal(r.data.surahs[0].ayat, 7);
});

test('Nachrichten: Eltern↔Lehrer erlaubt, Schüler↔Schüler verboten', async () => {
  // Eltern startet Thread mit Lehrer
  const parent = await loginAs('eltern@dbz.de');
  // Bei mehreren verknüpften Kindern muss der Eintrag für Yusuf gewählt werden.
  const yusuf = (await parent('GET', '/message-contacts')).data.contacts.find(x => x.childId === 'user_yusuf');
  assert.ok(yusuf);
  const start = await parent('POST', '/threads', { recipientId: yusuf.id, body: 'Wie geht es Yusuf?' });
  assert.equal(start.status, 200);
  const threadId = start.data.threadId;

  // Schüler darf NICHT einem anderen Schüler schreiben
  const student = await loginAs('schueler@dbz.de');
  assert.equal((await student('POST', '/threads', { recipientId: 'user_amina', body: 'hi' })).status, 403);
  // Schüler mit Klasse: nur Klassenleitung. Eltern dürfen zusätzlich die Leitung erreichen.
  assert.equal((await student('POST', '/threads', { recipientId: 'inbox:klasse', body: 'Frage zur Aufgabe' })).status, 200);
  assert.equal((await student('POST', '/threads', { recipientId: 'inbox:leitung', body: 'x' })).status, 403);
  assert.equal((await parent('POST', '/threads', { recipientId: 'inbox:leitung', body: 'Elternfrage' })).status, 200);
  // Schüler ohne Klasse: DBZ-Leitung und Systembetreuung (getrennte Postfächer).
  const adm = await loginAs('admin@dbz.de');
  const nEmail = `ohne2-${Date.now()}@dbz.de`;
  await adm('POST', '/admin/users', { name: 'Ohne Klasse 2', email: nEmail, password: 'demo1234', role: 'schueler' });
  const fresh = await loginAs(nEmail);
  const toLeitung = await fresh('POST', '/threads', { recipientId: 'inbox:leitung', body: 'Ich habe ein Problem' });
  assert.equal(toLeitung.status, 200);
  const toSystem = await fresh('POST', '/threads', { recipientId: 'inbox:system', body: 'App stürzt ab' });
  assert.equal(toSystem.status, 200);
  assert.notEqual(toLeitung.data.threadId, toSystem.data.threadId, 'Leitung und Systembetreuung sind getrennte Postfächer');
  const leitung = await loginAs('leitung@dbz.de');
  assert.ok((await leitung('GET', '/threads')).data.threads.some((t) => t.id === toLeitung.data.threadId));
  const sysAdmin = await loginAs('admin@dbz.de');
  assert.ok((await sysAdmin('GET', '/threads')).data.threads.some((t) => t.id === toSystem.data.threadId));
  assert.equal((await fresh('GET', `/threads/${toSystem.data.threadId}`)).data.thread.otherName, 'Systembetreuung');

  // Lehrer sieht den Thread und antwortet; Eltern sehen die Antwort
  const teacher = await loginAs('lehrer@dbz.de');
  assert.ok((await teacher('GET', '/threads')).data.threads.some((t) => t.id === threadId));
  const reply = await teacher('POST', `/threads/${threadId}/messages`, { body: 'Alhamdulillah, sehr gut.' });
  assert.equal(reply.status, 200);
  const parent2 = await loginAs('eltern@dbz.de');
  const view = await parent2('GET', `/threads/${threadId}`);
  assert.ok(view.data.thread.messages.some((m) => m.body === 'Alhamdulillah, sehr gut.'));
});

test('CSV-Export: Anwesenheit für Verwalter, gesperrt für Schüler', async () => {
  const cookie = await cookieFor('lehrer@dbz.de');
  const res = await fetch(`${base}/api/export/attendance.csv?classId=class_3`, { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/csv/);
  const text = await res.text();
  assert.ok(text.includes('Quote %'), 'CSV-Kopfzeile vorhanden');
  assert.ok(text.includes('Yusuf'), 'Schülerzeile vorhanden');

  // Schüler darf nicht exportieren
  const student = await loginAs('schueler@dbz.de');
  assert.equal((await student('GET', '/export/attendance.csv?classId=class_3')).status, 403);
});

test('Qur\'an: Lesezeichen umschalten und "zuletzt gelesen" merken', async () => {
  const c = await loginAs('schueler@dbz.de');
  await c('POST', '/quran/last-read', { surah: 114 });
  const add = await c('POST', '/quran/bookmarks', { surah: 114, ayah: 1, note: 'schön' });
  assert.ok(add.data.bookmark);
  let me = await c('GET', '/quran/me');
  assert.equal(me.data.lastRead.surah, 114);
  assert.ok(me.data.bookmarks.some((b) => b.surah === 114 && b.ayah === 1));
  // erneutes Setzen an gleicher Stelle entfernt es (Toggle)
  const toggle = await c('POST', '/quran/bookmarks', { surah: 114, ayah: 1 });
  assert.equal(toggle.data.removed, true);
  me = await c('GET', '/quran/me');
  assert.ok(!me.data.bookmarks.some((b) => b.surah === 114 && b.ayah === 1));
});

test('Sicherheit: Schutz-Header werden gesetzt', async () => {
  const res = await fetch(`${base}/api/auth/me`);
  const directives = res.headers.get('content-security-policy').split('; ');
  assert.deepEqual(directives.filter(d => d.includes('blob:')).map(d => d.split(' ')[0]), ['media-src']);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-powered-by'), null, 'x-powered-by ist entfernt');
});

test('Sicherheit: Login-Bruteforce wird nach mehreren Fehlversuchen gesperrt (429)', async () => {
  const c = client();
  for (let i = 0; i < 8; i++) {
    const r = await c('POST', '/auth/login', { email: 'bruteforce@x.de', password: 'falsch' });
    assert.equal(r.status, 401);
  }
  const blocked = await c('POST', '/auth/login', { email: 'bruteforce@x.de', password: 'falsch' });
  assert.equal(blocked.status, 429);
});

test('Einladung: erstellen, prüfen, registrieren; Rolle/Klasse aus Einladung', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  const created = await leitung('POST', '/admin/invites', { role: 'schueler', classId: 'class_3', maxUses: 1, expiresInDays: 7 });
  assert.equal(created.status, 200);
  assert.equal(created.data.invite.classId, 'class_3');
  const token = created.data.token;
  assert.ok(token);

  // Öffentliche Prüfung ohne Login
  const pub = client();
  const check = await pub('GET', `/invite/${token}`);
  assert.equal(check.status, 200);
  assert.equal(check.data.role, 'schueler');
  assert.equal(check.data.className, 'Klasse 3');

  // Selbst-Registrierung (Schüler: Kontaktdaten fürs Sekretariat sind Pflicht)
  const profile = {
    firstName: 'Neuer', lastName: 'Schüler', birthDate: '2012-05-01', gender: 'maennlich',
    street: 'Musterweg', houseNumber: '1', zip: '12345', city: 'Musterstadt', phone: '0170123456',
    guardians: [
      { name: 'Mama Muster', phones: ['0170654321', '0170654322'], email: 'mama@muster.de' },
      { name: 'Papa Muster', phones: ['0170654323'], email: 'papa@muster.de' },
    ],
  };
  const reg = client();
  // Unter 16: ohne Zustimmung der Erziehungsberechtigten keine Anmeldung.
  const noConsent = await reg('POST', '/auth/register', { token, name: 'Neuer Schüler', email: 'neu@dbz.de', password: 'passwort1', ...profile });
  assert.equal(noConsent.status, 400);
  assert.match(noConsent.data.error, /Erziehungsberechtigter/);
  const r = await reg('POST', '/auth/register', { token, name: 'Neuer Schüler', email: 'neu@dbz.de', password: 'passwort1', ...profile, guardianConsent: true });
  assert.equal(r.status, 200);
  assert.ok(r.data.user.guardianConsentAt, 'Zustimmung festgehalten');
  assert.equal(r.data.user.guardianConsentBy, 'Mama Muster');
  assert.equal(r.data.user.role, 'schueler');
  assert.deepEqual(r.data.user.classIds, ['class_3']);
  assert.equal(r.data.user.profile.city, 'Musterstadt');
  assert.equal(r.data.user.profile.guardians.length, 2, 'beide Elternteile gespeichert');
  assert.deepEqual(r.data.user.profile.guardians[0].phones, ['0170654321', '0170654322'], 'mehrere Nummern pro Erziehungsberechtigte/m');

  // Ohne Kontaktdaten scheitert die Registrierung
  const regNoProfile = client();
  const rNoProfile = await regNoProfile('POST', '/auth/register', { token, name: 'Ohne Daten', email: 'ohne@dbz.de', password: 'passwort1' });
  assert.equal(rNoProfile.status, 400);

  // maxUses aufgebraucht -> zweite Registrierung scheitert
  const reg2 = client();
  const r2 = await reg2('POST', '/auth/register', { token, name: 'X', email: 'x@dbz.de', password: 'passwort1', ...profile });
  assert.equal(r2.status, 400);
});

test('Einladung: Selbstzahler braucht keine Erziehungsberechtigten-Angaben', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  const created = await leitung('POST', '/admin/invites', { role: 'schueler', classId: 'class_3', maxUses: 1, expiresInDays: 7 });
  const token = created.data.token;

  const selfPayerProfile = {
    firstName: 'Selbst', lastName: 'Zahler', birthDate: '2000-01-01', gender: 'weiblich',
    street: 'Musterweg', houseNumber: '3', zip: '99999', city: 'Musterstadt', phone: '0170999888',
    selfPayer: true,
  };
  const reg = client();
  const r = await reg('POST', '/auth/register', { token, name: 'Selbst Zahler', email: `selfpayer-${Date.now()}@dbz.de`, password: 'passwort1', ...selfPayerProfile });
  assert.equal(r.status, 200, 'Selbstzahler kommt ohne Erziehungsberechtigte/n durch');
  assert.equal(r.data.user.profile.selfPayer, true);
  assert.deepEqual(r.data.user.profile.guardians, []);
});

test('Offene Registrierung ohne Klasse: pending -> Leitung beantragt Zuweisung -> Admin bestätigt -> Login geht', async () => {
  const profile = {
    firstName: 'Wartender', lastName: 'Schüler', birthDate: '2011-03-15', gender: 'weiblich',
    street: 'Musterweg', houseNumber: '1', zip: '12345', city: 'Musterstadt', phone: '0170123456',
    guardians: [{ name: 'Mama Muster', phones: ['0170654321'], email: 'mama@muster.de' }],
  };
  const reg = client();
  const r = await reg('POST', '/auth/register-open', { name: 'Wartender Schüler', email: 'wartend@dbz.de', password: 'passwort1', ...profile, guardianConsent: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);

  // Login schlägt fehl, solange keine Klasse zugewiesen ist.
  const loginAttempt = client();
  const failedLogin = await loginAttempt('POST', '/auth/login', { email: 'wartend@dbz.de', password: 'passwort1' });
  assert.equal(failedLogin.status, 403);

  const admin = await loginAs('admin@dbz.de');
  const pendingList = await admin('GET', '/admin/pending-registrations');
  assert.equal(pendingList.status, 200);
  const pendingUser = pendingList.data.users.find((u) => u.email === 'wartend@dbz.de');
  assert.ok(pendingUser);
  assert.equal(pendingUser.profile.city, 'Musterstadt');

  // Mit eingeschalteter Bestätigungspflicht: Leitung darf zuweisen, braucht aber Admin-Bestätigung.
  assert.equal((await admin('PATCH', '/org', { leitungNeedsApproval: true })).status, 200);
  const leitung = await loginAs('leitung@dbz.de');
  const proposed = await leitung('POST', `/admin/pending-registrations/${pendingUser.id}/assign`, { classId: 'class_3' });
  assert.equal(proposed.status, 200);
  assert.equal(proposed.data.pending, true);

  const stillBlocked = client();
  const stillFails = await stillBlocked('POST', '/auth/login', { email: 'wartend@dbz.de', password: 'passwort1' });
  assert.equal(stillFails.status, 403);

  const changeRequests = await admin('GET', '/admin/change-requests');
  const cr = changeRequests.data.requests.find((c) => c.type === 'assign_class' && c.payload.userId === pendingUser.id);
  assert.ok(cr);
  const approve = await admin('POST', `/admin/change-requests/${cr.id}/approve`, {});
  assert.equal(approve.status, 200);
  assert.equal((await admin('PATCH', '/org', { leitungNeedsApproval: false })).status, 200);

  const finalLogin = client();
  const success = await finalLogin('POST', '/auth/login', { email: 'wartend@dbz.de', password: 'passwort1' });
  assert.equal(success.status, 200);
  assert.deepEqual(success.data.user.classIds, ['class_3']);
});

test('Offene Registrierung: Admin weist direkt zu (ohne Umweg über Genehmigung)', async () => {
  const profile = {
    firstName: 'Direkt', lastName: 'Zugewiesen', birthDate: '2010-09-20', gender: 'maennlich',
    street: 'Musterweg', houseNumber: '2', zip: '54321', city: 'Beispielstadt', phone: '0170111222',
    guardians: [{ name: 'Papa Muster', phones: ['0170333444'], email: 'papa@muster.de' }],
  };
  const reg = client();
  await reg('POST', '/auth/register-open', { name: 'Direkt Zugewiesen', email: 'direkt@dbz.de', password: 'passwort1', ...profile });

  const admin = await loginAs('admin@dbz.de');
  const pendingList = await admin('GET', '/admin/pending-registrations');
  const pendingUser = pendingList.data.users.find((u) => u.email === 'direkt@dbz.de');
  const assign = await admin('POST', `/admin/pending-registrations/${pendingUser.id}/assign`, { classId: 'class_3' });
  assert.equal(assign.status, 200);
  assert.equal(assign.data.ok, true);

  const login = client();
  const success = await login('POST', '/auth/login', { email: 'direkt@dbz.de', password: 'passwort1' });
  assert.equal(success.status, 200);
  assert.deepEqual(success.data.user.classIds, ['class_3']);
});

test('Einladung: Lehrkraft darf keine Leitung einladen', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const r = await teacher('POST', '/admin/invites', { role: 'leitung', classId: 'class_3' });
  assert.equal(r.status, 403);
});

test('Passwort-Reset durch Leitung: neues Passwort funktioniert', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  const reset = await leitung('POST', '/admin/users/user_amina/reset-password', { newPassword: 'neuespw9' });
  assert.equal(reset.status, 200);
  const login = client();
  assert.equal((await login('POST', '/auth/login', { email: 'amina@dbz.de', password: 'neuespw9' })).status, 200);
  // zurücksetzen für andere Tests
  await leitung('POST', '/admin/users/user_amina/reset-password', { newPassword: 'demo1234' });
});

test('Passwort vergessen: Reset-Link erzeugen und Passwort neu setzen', async () => {
  const r = await client()('POST', '/auth/forgot-password', { email: 'amina@dbz.de' });
  assert.equal(r.status, 200);
  assert.ok(r.data.devLink, 'im log-Modus wird der Link geliefert');
  const token = r.data.devLink.split('token=')[1];

  const set = await client()('POST', '/auth/reset-password', { token, newPassword: 'resetpw1' });
  assert.equal(set.status, 200);
  assert.equal((await client()('POST', '/auth/login', { email: 'amina@dbz.de', password: 'resetpw1' })).status, 200);

  // gebrauchter Token funktioniert nicht erneut
  assert.equal((await client()('POST', '/auth/reset-password', { token, newPassword: 'x2' })).status, 400);
  // unbekannte E-Mail: 200 ohne Link (keine Enumeration)
  const unknown = await client()('POST', '/auth/forgot-password', { email: 'gibtsnicht@x.de' });
  assert.equal(unknown.status, 200);
  assert.ok(!unknown.data.devLink);

  // Passwort zurücksetzen für andere Tests
  const again = await client()('POST', '/auth/forgot-password', { email: 'amina@dbz.de' });
  await client()('POST', '/auth/reset-password', { token: again.data.devLink.split('token=')[1], newPassword: 'demo1234' });
});

test('Backup-Download nur für den System-Administrator; Retention-Einstellung speicherbar', async () => {
  const cookie = await cookieFor('admin@dbz.de');
  const res = await fetch(`${base}/api/admin/backup.json`, { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes('organizations'), 'Backup enthält Daten');

  const leitung = await loginAs('leitung@dbz.de');
  await leitung('PATCH', '/org', { audioRetentionDays: 45 });
  assert.equal((await leitung('GET', '/org')).data.org.audioRetentionDays, 45);
  await leitung('PATCH', '/org', { audioRetentionDays: 0 }); // wieder deaktivieren

  // Leitung und Schüler dürfen kein Backup laden (enthält alle privaten Daten)
  assert.equal((await leitung('GET', '/admin/backup.json')).status, 403);
  const student = await loginAs('schueler@dbz.de');
  assert.equal((await student('GET', '/admin/backup.json')).status, 403);
});

// Hilfsfunktion: einmaliges Login-Cookie besorgen (für FormData-Upload).
async function cookieFor(email) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'demo1234' }),
  });
  return res.headers.get('set-cookie').split(';')[0];
}
test('Materialien Massen-Upload: mehrere Dateien auf einmal, jede wird ein Material', async () => {
  const cookie = await cookieFor('lehrer@dbz.de');
  const form = new FormData();
  form.set('classId', 'class_3');
  form.append('files', new Blob([Buffer.from('%PDF-1.4 test a')], { type: 'application/pdf' }), 'Protokoll-A.pdf');
  form.append('files', new Blob([Buffer.from('%PDF-1.4 test b')], { type: 'application/pdf' }), 'Protokoll-B.pdf');
  const res = await fetch(base + '/api/materials/bulk', { method: 'POST', headers: { cookie }, body: form });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.count, 2, 'zwei Materialien angelegt');
  assert.ok(data.created.every((m) => m.materialType === 'file'));
  assert.ok(data.created.some((m) => m.title === 'Protokoll-A'), 'Titel = Dateiname ohne Endung');

  // Sie tauchen in der Materialliste der Klasse auf.
  const teacher = await loginAs('lehrer@dbz.de');
  const list = (await teacher('GET', '/materials?classId=class_3')).data.materials;
  assert.ok(list.filter((m) => ['Protokoll-A', 'Protokoll-B'].includes(m.title)).length === 2);

  // Schüler ohne Verwalterrolle darf den Massen-Upload NICHT.
  const sCookie = await cookieFor('schueler@dbz.de');
  const f2 = new FormData();
  f2.append('files', new Blob([Buffer.from('x')], { type: 'application/pdf' }), 'x.pdf');
  const forbidden = await fetch(base + '/api/materials/bulk', { method: 'POST', headers: { cookie: sCookie }, body: f2 });
  assert.equal(forbidden.status, 403);
});
test('Qurʼan-Rezitatoren: Liste enthält Chapter- und Ayah-Rezitatoren; Ayah-Audio liefert URLs', async () => {
  const student = await loginAs('schueler@dbz.de');
  const recs = (await student('GET', '/quran/reciters')).data.reciters;
  assert.ok(recs.some((r) => r.mode === 'chapter' && r.follow === true), 'Chapter-Rezitator mit Mitlesen vorhanden');
  const ayahRec = recs.find((r) => r.mode === 'ayah');
  assert.ok(ayahRec, 'mindestens ein Ayah-Rezitator');

  // Ayah-Audio für Al-Ichlas (112, 4 Ayat) -> 4 URLs auf cdn.islamic.network.
  const a = (await student('GET', `/quran/audio-ayahs/112?reciter=${ayahRec.id}`)).data.audio;
  assert.equal(a.mode, 'ayah');
  assert.equal(a.ayahs.length, 4);
  assert.match(a.ayahs[0].url, /^https:\/\/cdn\.islamic\.network\/quran\/audio\/\d+\/[a-z.]+\/\d+\.mp3$/);
  // Globale Ayah-Nummer von 112:1 muss 6222 sein.
  assert.ok(a.ayahs[0].url.endsWith('/6222.mp3'), 'korrekte globale Ayah-Nummer');

  // Keine Mujawwad-Rezitatoren mehr; Husary-Muʿallim bleibt erhalten.
  assert.ok(!recs.some((r) => /mujawwad/i.test(r.id) || /mujawwad/i.test(r.name)), 'keine Mujawwad-Rezitatoren');
  assert.ok(recs.some((r) => r.id === 'ar.husarymuallim'), 'Husary Muʿallim bleibt');
});
test('Qurʼan: Basmala wird aus Ayah 1 herausgelöst (außer Al-Fatiha)', async () => {
  const { stripLeadingBasmala } = await import('../providers/quranProvider.js');
  // An-Nisa 4:1 aus der Uthmani-Quelle (mit vorangestellter Basmala, Wasla ٱ).
  const nisa1 = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ يَٰٓأَيُّهَا ٱلنَّاسُ ٱتَّقُوا۟ رَبَّكُمُ';
  const out = stripLeadingBasmala(nisa1);
  assert.ok(out.startsWith('يَٰٓأَيُّهَا'), 'Basmala entfernt, Ayah beginnt mit dem echten Text');
  assert.ok(!out.includes('ٱلرَّحِيمِ'), 'kein Basmala-Rest');
  // Ohne vorangestellte Basmala bleibt der Text unverändert.
  const plain = 'يَٰٓأَيُّهَا ٱلنَّاسُ ٱتَّقُوا۟ رَبَّكُمُ';
  assert.equal(stripLeadingBasmala(plain), plain, 'ohne Basmala unverändert');
});
test('Muṣḥaf: Sprung Sure -> Seite und frühere Seiten-API aus den eingebauten Seiten', async () => {
  const c = await loginAs('schueler@dbz.de');
  assert.equal((await c('GET', '/quran/surah-page/1')).data.page, 1);
  assert.equal((await c('GET', '/quran/surah-page/2')).data.page, 2);
  assert.equal((await c('GET', '/quran/surah-page/5')).data.page, 106);
  assert.equal((await c('GET', '/quran/surah-page/114')).data.page, 604);
  assert.equal((await c('GET', '/quran/surah-page/115')).status, 404);
  const r = await c('GET', '/quran/page/105');
  assert.equal(r.status, 200);
  assert.equal(r.data.page.font, null, 'ältere App-Versionen: ohne Seitenschrift, nur richtiger Text');
  assert.equal(r.data.page.firstVerse, '4:171');
  assert.equal(r.data.page.lastVerse, '4:175');
  assert.equal(r.data.page.lines.length, 15);
  assert.equal((await c('GET', '/quran/page/0')).status, 404);
});

// Konsistenz aller 604 Seiten (Muṣḥaf al-Madīnah 1421H, scripts/build-mushaf.mjs):
// Zeilen je Seite, jedes Wort genau einmal in Qur'an-Reihenfolge, Endzeichen,
// Sure-Köpfe, Glyphen in Lesereihenfolge, Seitenschrift vorhanden.
test('Muṣḥaf: alle 604 Seiten vollständig und in Reihenfolge', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = path.join(process.cwd(), 'client/public/mushaf/qpc-v2');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  let words = 0;
  let ends = 0;
  let heads = 0;
  let last = [1, 0, 0];
  const endSeen = new Set(['1:0']); // vor dem ersten Wort
  for (let p = 1; p <= 604; p++) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, 'pages', `${String(p).padStart(3, '0')}.json`), 'utf8'));
    assert.equal(d.page, p);
    assert.equal(d.lines.length, p <= 2 ? 8 : 15, `Seite ${p}: Zeilenzahl`);
    assert.ok(fs.statSync(path.join(dir, 'fonts', `p${String(p).padStart(3, '0')}.woff2`)).size > 1000, `Seite ${p}: Schrift`);
    d.lines.forEach((l, i) => assert.equal(l.n, i + 1, `Seite ${p}: Zeile ${i + 1}`));
    let cp = 0;
    for (const l of d.lines) {
      if (l.type === 'surah') { heads++; assert.equal(l.surah, heads, `Sure-Kopf ${heads}`); continue; }
      if (l.type !== 'text') continue;
      assert.ok(l.words.length > 0, `Seite ${p} Zeile ${l.n} leer`);
      for (const w of l.words) {
        for (const ch of w.g.replace(/\s/g, '')) { assert.ok(ch.codePointAt(0) > cp, `Seite ${p}: Glyph-Reihenfolge bei ${w.v}`); cp = ch.codePointAt(0); }
        const [s, a] = w.v.split(':').map(Number);
        if (w.e) { assert.ok(!endSeen.has(w.v), `Endzeichen ${w.v} doppelt`); endSeen.add(w.v); ends++; continue; }
        if (w.part === 2) continue; // zweite Hälfte eines im Druck geteilten Worts
        const [ls, la, lk] = last;
        const ok = (s === ls && a === la && w.p === lk + 1) || (w.p === 1 && endSeen.has(`${ls}:${la}`) && ((s === ls && a === la + 1) || (s === ls + 1 && a === 1)));
        assert.ok(ok, `Seite ${p}: ${w.v}:${w.p} folgt nicht auf ${last.join(':')}`);
        last = [s, a, w.p];
        words++;
      }
    }
  }
  assert.equal(words, meta.counts.words);
  assert.equal(words, 77429, 'Wörter (Zählung quran.com)');
  assert.equal(ends, 6236, 'Endzeichen');
  assert.equal(heads, 114, 'Sure-Köpfe');
  assert.equal(meta.pageStart.length, 604);
  const ix = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'client/public/quran/index-v2.json'), 'utf8'));
  assert.deepEqual(ix.pageStart, meta.pageStart, 'Qur\'an-Index kennt dieselben Seiten');
});

// --- Helfer für Multipart-Tests ---------------------------------------------
async function loginCookie(email) {
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'demo1234' }) });
  return res.headers.get('set-cookie').split(';')[0];
}
async function jreq(cookie, method, path, body) {
  const res = await fetch(base + '/api' + path, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  return { status: res.status, data };
}
async function upload(cookie, path, fd) {
  const res = await fetch(base + '/api' + path, { method: 'POST', headers: { cookie }, body: fd });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  return { status: res.status, data };
}

test('Hifz: einfache Bewertung (Punkte+Extra), Mitarbeit-Summe, Audio-Abgabe', async () => {
  const t = await loginCookie('lehrer@dbz.de');
  const created = await jreq(t, 'POST', '/quran-goals', { studentId: 'user_yusuf', goalType: 'murajaah', surahFrom: 114, ayahFrom: 1, surahTo: 114, ayahTo: 6 });
  assert.equal(created.status, 200);
  const goalId = created.data.goal.id;
  const graded = await jreq(t, 'POST', `/quran-goals/${goalId}/attempt`, { points: 8, bonus: 2, feedback: 'Mashallah', passed: true });
  assert.equal(graded.status, 200);
  assert.equal(graded.data.attempt.points, 8);
  assert.equal(graded.data.attempt.bonus, 2);
  const list = await jreq(t, 'GET', '/quran-goals?studentId=user_yusuf');
  assert.ok(list.data.summary.mitarbeit.total >= 10, 'Mitarbeit-Summe enthält Punkte+Extra');

  // Schüler lädt eine Audio-Rezitation hoch (nur Audio erlaubt).
  const s = await loginCookie('schueler@dbz.de');
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from('ID3audio')], { type: 'audio/mpeg' }), 'rez.mp3');
  const up = await upload(s, `/quran-goals/${goalId}/recording`, fd);
  assert.equal(up.status, 200);
  assert.ok(up.data.goal.recording, 'Aufnahme gespeichert');
  const fd2 = new FormData();
  fd2.append('file', new Blob([Buffer.from('x')], { type: 'application/pdf' }), 'x.pdf');
  assert.equal((await upload(s, `/quran-goals/${goalId}/recording`, fd2)).status, 400, 'nur Audio erlaubt');
});

test('Prüfung: Datei-/Audio-Prüfung ohne Fragen + Antwort + korrigiert zurück', async () => {
  const t = await loginCookie('lehrer@dbz.de');
  const ex = await jreq(t, 'POST', '/exams', { classId: 'class_3', title: 'Datei-Prüfung', questions: [] });
  assert.equal(ex.status, 200, 'Prüfung ohne Fragen/Link erlaubt');
  const examId = ex.data.exam.id;
  const fd = new FormData();
  fd.append('files', new Blob([Buffer.from('%PDF-1.4')], { type: 'application/pdf' }), 'klausur.pdf');
  assert.equal((await upload(t, `/exams/${examId}/files`, fd)).status, 200);
  assert.equal((await jreq(t, 'POST', `/exams/${examId}/publish`)).status, 200);

  const s = await loginCookie('schueler@dbz.de');
  const fr = new FormData();
  fr.append('files', new Blob([Buffer.from('ID3')], { type: 'audio/mpeg' }), 'antwort.mp3');
  assert.equal((await upload(s, `/exams/${examId}/response`, fr)).status, 200);

  const atts = await jreq(t, 'GET', `/exams/${examId}/attempts`);
  const att = atts.data.attempts.find((a) => a.examId === examId);
  assert.ok(att && att.responseFiles?.length, 'Antwortdatei vorhanden');
  const rf = new FormData();
  rf.append('points', '8'); rf.append('maxPoints', '10'); rf.append('feedback', 'achte auf Madd');
  assert.equal((await upload(t, `/attempts/${att.id}/return`, rf)).status, 200);

  const view = await jreq(s, 'GET', `/exams/${examId}`);
  assert.equal(view.data.attempt.status, 'released');
  assert.equal(view.data.attempt.total, 8);
  assert.equal(view.data.attempt.feedback, 'achte auf Madd');
});

test('Ankündigungen: Leitung kann gezielt nur Präsenz- bzw. nur Online-Klassen ansprechen', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  assert.equal((await leitung('POST', '/announcements', { title: 'Präsenz-Info', body: 'Nur Präsenzklassen', audience: { type: 'classType', classType: 'presence' } })).status, 200);
  assert.equal((await leitung('POST', '/announcements', { title: 'Online-Info', body: 'Nur Online', audience: { type: 'classType', classType: 'online' } })).status, 200);
  const student = await loginAs('schueler@dbz.de'); // class_3 = Präsenz
  const list = (await student('GET', '/announcements')).data.announcements;
  assert.ok(list.some((a) => a.title === 'Präsenz-Info'), 'Präsenzschüler sieht Präsenz-Ankündigung');
  assert.ok(!list.some((a) => a.title === 'Online-Info'), 'Präsenzschüler sieht Online-Ankündigung NICHT');

  // Lehrkraft darf keine schulweiten/Typ-Ankündigungen machen.
  const teacher = await loginAs('lehrer@dbz.de');
  assert.equal((await teacher('POST', '/announcements', { title: 'X', body: 'Y', audience: { type: 'classType', classType: 'presence' } })).status, 403);
  assert.equal((await teacher('POST', '/announcements', { title: 'X', body: 'Y', audience: { type: 'all' } })).status, 403);
});

test('Regeln & Strafenkatalog: sichtbar, pro Klasse anpassbar, Schüler read-only', async () => {
  const student = await loginCookie('schueler@dbz.de');
  const r = await jreq(student, 'GET', '/rules');
  assert.equal(r.status, 200);
  assert.ok(r.data.catalog.length >= 5, 'Katalog hat Kategorien');
  assert.ok(r.data.rules.text.length > 20, 'Regeltext vorhanden');
  assert.equal(r.data.catalog.flatMap((c) => c.items).find((i) => i.id === 'v_30').consequence, '2 € oder 1 Seite');

  // Lehrkraft passt Konsequenz NUR für die eigene Klasse an.
  const teacher = await loginCookie('lehrer@dbz.de');
  assert.equal((await jreq(teacher, 'PUT', '/rules/catalog/class_3', { overrides: { v_30: '2 Euro' } })).status, 200);
  const r2 = await jreq(student, 'GET', '/rules');
  const it = r2.data.catalog.flatMap((c) => c.items).find((i) => i.id === 'v_30');
  assert.equal(it.consequence, '2 Euro');
  assert.equal(it.classConsequence, '2 Euro');

  // Schüler darf nicht bearbeiten.
  assert.equal((await jreq(student, 'PUT', '/rules/catalog/class_3', { overrides: { v_30: '0' } })).status, 403);
  assert.equal((await jreq(student, 'PUT', '/rules/text/class_3', { text: 'hack' })).status, 403);
});

test('Strafenkatalog: structured bildet Alternative, Kombination und "sonstige" Maßnahme maschinenlesbar ab', async () => {
  const student = await loginCookie('schueler@dbz.de');
  const r = await jreq(student, 'GET', '/rules?classId=class_3');
  const items = r.data.catalog.flatMap((c) => c.items);

  // Reine Alternative ("oder"): 2 € oder 1 Seite.
  const m_heft = items.find((i) => i.id === 'm_heft');
  assert.equal(m_heft.consequence, '2 € oder 1 Seite');
  assert.deepEqual(m_heft.structured, { mode: 'alt', options: [{ kind: 'money', amount: 2 }, { kind: 'pages', amount: 1 }] });

  // Kombination ("und"): (10 € oder 4 Seiten) UND Gespräch.
  const s_regelmaessig = items.find((i) => i.id === 's_regelmaessig');
  assert.equal(s_regelmaessig.structured.mode, 'all');
  assert.equal(s_regelmaessig.structured.parts.length, 2);
  assert.deepEqual(s_regelmaessig.structured.parts[0], { mode: 'alt', options: [{ kind: 'money', amount: 10 }, { kind: 'pages', amount: 4 }] });
  assert.deepEqual(s_regelmaessig.structured.parts[1], { kind: 'other', description: 'Gespräch mit Direktoren und/oder Eltern' });

  // Reine "sonstige" Maßnahme ohne Geld/Seiten.
  const h_quiz = items.find((i) => i.id === 'h_quiz');
  assert.deepEqual(h_quiz.structured, { kind: 'other', description: 'Essen für die gesamte Klasse bringen' });

  // Ein überschriebener Freitext hat KEINE bekannte Struktur mehr (kein Raten/Parsen).
  const teacher = await loginCookie('lehrer@dbz.de');
  assert.equal((await jreq(teacher, 'PUT', '/rules/catalog/class_3', { overrides: { m_koran: 'Individuell mit dem Lehrer klären' } })).status, 200);
  const r2 = await jreq(student, 'GET', '/rules?classId=class_3');
  const m_koran = r2.data.catalog.flatMap((c) => c.items).find((i) => i.id === 'm_koran');
  assert.equal(m_koran.consequence, 'Individuell mit dem Lehrer klären');
  assert.equal(m_koran.structured, null, 'überschriebener Freitext liefert structured:null statt geraten zu werden');
});

test('Strafen erfassen: "sonstige Maßnahme" (Beschreibung + Status) und Kombination (Pflicht-Zusatz)', async () => {
  const teacher = await loginCookie('lehrer@dbz.de');
  const student = (await jreq(teacher, 'GET', '/classes/class_3/students')).data.students.find((s) => s.email === 'schueler@dbz.de');
  assert.ok(student, 'Testschüler vorhanden');

  // "Sonstige Maßnahme": kein Betrag, sondern Beschreibung + normaler Erledigungsstatus.
  const other = await jreq(teacher, 'POST', '/penalties', {
    classId: 'class_3', studentId: student.id, type: 'other', description: 'Räumlichkeiten säubern', reason: 'Komplettes unentschuldigtes Fehlen',
  });
  assert.equal(other.status, 200);
  assert.equal(other.data.penalty.type, 'other');
  assert.equal(other.data.penalty.description, 'Räumlichkeiten säubern');
  assert.equal(other.data.penalty.amount, null);
  assert.equal(other.data.penalty.status, 'approved', 'von der Lehrkraft erfasst -> sofort genehmigt (Erledigungsstatus startet bei "Offen")');

  // Ohne Beschreibung schlägt "sonstige Maßnahme" fehl (kein leerer Platzhalter).
  const otherNoDescr = await jreq(teacher, 'POST', '/penalties', { classId: 'class_3', studentId: student.id, type: 'other', reason: 'x' });
  assert.equal(otherNoDescr.status, 400);

  // Kombination: Geldstrafe/Seiten UND eine verpflichtende Zusatzmaßnahme (extra).
  const combo = await jreq(teacher, 'POST', '/penalties', {
    classId: 'class_3', studentId: student.id, type: 'money', amount: 10, extra: 'Gespräch mit Direktoren und/oder Eltern', reason: 'Regelmäßige Störungen',
  });
  assert.equal(combo.status, 200);
  assert.equal(combo.data.penalty.extra, 'Gespräch mit Direktoren und/oder Eltern');

  // Als erledigt verbuchen funktioniert für "sonstige Maßnahme" genau wie für Geld/Seiten.
  const settle = await jreq(teacher, 'POST', `/penalties/${other.data.penalty.id}/settle`, {});
  assert.equal(settle.status, 200);
  const list = await jreq(teacher, 'GET', '/penalties?classId=class_3');
  const settled = list.data.penalties.find((p) => p.id === other.data.penalty.id);
  assert.equal(settled.status, 'settled');
});

test('Check-in öffnen: bleibt bis zur Auto-Schließzeit offen', async () => {
  const teacher = await loginCookie('lehrer@dbz.de');
  const qr = await jreq(teacher, 'GET', '/classes/class_3/checkin-qr');
  assert.equal(qr.status, 200);
  const sid = qr.data.sessionId;
  assert.ok(sid, 'Sitzung vorhanden');
  assert.equal((await jreq(teacher, 'POST', `/sessions/${sid}/checkin-open`, {})).status, 200);
  const qr2 = await jreq(teacher, 'GET', '/classes/class_3/checkin-qr');
  assert.ok(qr2.data.checkinOpenUntil, 'Öffnungszeit gesetzt');
  assert.equal(qr2.data.window.open, true, 'Check-in ist danach offen');
});

test('Klassen-Zuordnung: Admin fügt Lehrkraft (Vertretung) hinzu und entfernt sie', async () => {
  const admin = await loginCookie('admin@dbz.de');
  const stamp = Date.now();
  const v = (await jreq(admin, 'POST', '/admin/users', { name: 'Vertretung X', email: `vx-${stamp}@dbz.de`, password: 'demo1234', role: 'vertretung', classIds: [] })).data.user;
  assert.equal((await jreq(admin, 'POST', '/admin/classes/class_3/teachers', { userId: v.id })).status, 200);
  const t = await jreq(admin, 'GET', '/admin/classes/class_3/teachers');
  assert.ok(t.data.assigned.some((x) => x.id === v.id), 'zugewiesen');
  assert.equal((await jreq(admin, 'DELETE', `/admin/classes/class_3/teachers/${v.id}`)).status, 200);
  const t2 = await jreq(admin, 'GET', '/admin/classes/class_3/teachers');
  assert.ok(!t2.data.assigned.some((x) => x.id === v.id), 'entfernt');
});

test('Nutzer löschen: Sammel-Löschung nur für deaktivierte Konten, schützt eigenes Konto und letzten Admin', async () => {
  const admin = await loginAs('admin@dbz.de');
  const stamp = Date.now();
  const mkA = await admin('POST', '/admin/users', { name: 'Bulk A', email: `bulk-a-${stamp}@dbz.de`, password: 'demo1234', role: 'schueler' });
  const mkB = await admin('POST', '/admin/users', { name: 'Bulk B', email: `bulk-b-${stamp}@dbz.de`, password: 'demo1234', role: 'schueler' });
  assert.equal(mkA.status, 200);
  assert.equal(mkB.status, 200);
  const idA = mkA.data.user.id;
  const idB = mkB.data.user.id;
  assert.equal(mkA.data.user.status, 'active');

  // Aktive Konten werden nicht gelöscht -- erst deaktivieren (Schutz vor Fehlgriffen).
  const early = await admin('POST', '/admin/users/bulk-delete', { ids: [idA, idB] });
  assert.equal(early.status, 200);
  assert.ok(early.data.results.every((r) => !r.ok && /deaktivieren/.test(r.error)));
  for (const id of [idA, idB]) assert.equal((await admin('PATCH', `/admin/users/${id}`, { status: 'disabled' })).status, 200);

  const del = await admin('POST', '/admin/users/bulk-delete', { ids: [idA, idB] });
  assert.equal(del.status, 200);
  assert.equal(del.data.results.length, 2);
  assert.ok(del.data.results.every((r) => r.ok), 'beide Konten erfolgreich gelöscht');

  const list = (await admin('GET', '/admin/users')).data.users;
  assert.ok(!list.some((u) => u.id === idA), 'Konto A ist vollständig entfernt');
  assert.ok(!list.some((u) => u.id === idB), 'Konto B ist vollständig entfernt');

  // Eigenes Konto und der letzte System-Administrator sind geschützt.
  const me = list.find((u) => u.email === 'admin@dbz.de');
  const guard = await admin('POST', '/admin/users/bulk-delete', { ids: [me.id] });
  assert.equal(guard.status, 200);
  assert.equal(guard.data.results[0].ok, false, 'eigenes Konto wird nicht gelöscht');
});

test('Kalender: Klassentermin nur für die Klasse, Leitung sieht ihn nur lesend; Schultermin für alle; Klassensprecher-Vorschlag erst nach Bestätigung', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const leitung = await loginAs('leitung@dbz.de');
  const admin = await loginAs('admin@dbz.de');
  const date = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const q = `/calendar?from=${date}&to=${date}`;

  // Andere Klasse + Schüler darin
  const other = (await admin('POST', '/admin/classes', { name: `Klasse Kal ${Date.now()}` })).data.class;
  const otherEmail = `kal-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Kal Schüler', email: otherEmail, password: 'demo1234', role: 'schueler', classIds: [other.id] });
  const otherStudent = await loginAs(otherEmail);

  const created = await teacher('POST', '/events', { scope: 'class', classId: 'class_3', title: 'Prüfung Klasse 3', category: 'exam', date, allDay: true });
  assert.equal(created.status, 200);
  const evId = created.data.event.id;
  assert.ok((await student('GET', q)).data.events.some((e) => e.id === evId && e.scope === 'class' && e.category === 'exam'), 'Schüler der Klasse sieht ihn');
  assert.ok(!(await otherStudent('GET', q)).data.events.some((e) => e.id === evId), 'andere Klasse sieht ihn nicht');
  const lView = (await leitung('GET', q)).data.events.find((e) => e.id === evId);
  assert.ok(lView && lView.className && lView.color, 'Leitung sieht ihn mit Klassenname und Farbe');
  assert.equal(lView.editable, false);
  assert.equal((await leitung('DELETE', `/events/${evId}`)).status, 403, 'Leitung mischt sich nicht ein');
  assert.equal((await leitung('POST', '/events', { scope: 'class', classId: 'class_3', title: 'x', date })).status, 403);
  assert.equal((await student('POST', '/events', { scope: 'school', title: 'x', date })).status, 403);

  const school = await leitung('POST', '/events', { scope: 'school', title: 'Ferienbeginn', category: 'holiday', date, allDay: true });
  assert.equal(school.status, 200);
  assert.ok((await otherStudent('GET', q)).data.events.some((e) => e.id === school.data.event.id && e.category === 'holiday'), 'Schultermin für alle');
  assert.ok((await otherStudent('GET', '/notifications')).data.items.some((n) => n.type === 'event' && n.refId === school.data.event.id), 'Benachrichtigung verschickt');

  // Klassensprecher schlägt vor -> erst nach Bestätigung sichtbar
  const sprecher = await loginAs('sprecher@dbz.de');
  const prop = await sprecher('POST', '/events', { scope: 'class', classId: 'class_3', title: 'Vorschlag Lernabend', date, allDay: true });
  assert.equal(prop.status, 200);
  assert.equal(prop.data.event.status, 'pending');
  assert.ok(!(await student('GET', q)).data.events.some((e) => e.id === prop.data.event.id), 'vor Bestätigung unsichtbar');
  const tView = (await teacher('GET', q)).data.events.find((e) => e.id === prop.data.event.id);
  assert.equal(tView.canApprove, true);
  assert.equal((await teacher('POST', `/events/${prop.data.event.id}/decide`, { approve: true })).status, 200);
  assert.ok((await student('GET', q)).data.events.some((e) => e.id === prop.data.event.id), 'nach Bestätigung sichtbar');

  assert.equal((await teacher('DELETE', `/events/${evId}`)).status, 200, 'Lehrkraft der Klasse darf löschen');
});

test('Aufgaben: Lehrkraft der Klasse darf auch fremd erstellte löschen; archivieren behält Daten, blendet in Liste & Korrektur aus', async () => {
  const admin = await loginAs('admin@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  // Von einer ANDEREN Lehrkraft derselben Klasse erstellt
  const coEmail = `co-asg-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Co Lehrer', email: coEmail, password: 'demo1234', role: 'vertretung', classIds: ['class_3'] });
  const co = await loginAs(coEmail);
  const a1 = (await co('POST', '/assignments', { classId: 'class_3', title: 'Fremde Aufgabe', type: 'text' })).data.assignment;
  const a2 = (await co('POST', '/assignments', { classId: 'class_3', title: 'Archiv-Aufgabe', type: 'text' })).data.assignment;
  const form = new FormData(); form.set('text', 'Antwort');
  await fetch(`${base}/api/assignments/${a2.id}/submit`, { method: 'POST', headers: { cookie: await cookieFor('schueler@dbz.de') }, body: form });

  const arch = await teacher('POST', '/assignments/bulk', { ids: [a2.id], action: 'archive' });
  assert.equal(arch.status, 200);
  assert.ok(!(await teacher('GET', '/assignments')).data.assignments.some((a) => a.id === a2.id), 'aus aktueller Liste ausgeblendet');
  assert.ok((await teacher('GET', '/assignments?archived=1')).data.assignments.some((a) => a.id === a2.id), 'im Archiv sichtbar');
  assert.ok(!(await teacher('GET', '/review-queue')).data.submissions.some((s) => s.assignmentId === a2.id), 'nicht mehr in der Korrektur');
  assert.equal((await teacher('GET', `/assignments/${a2.id}`)).status, 200, 'Daten bleiben erhalten');

  const del = await teacher('POST', '/assignments/bulk', { ids: [a1.id, a2.id], action: 'delete' });
  assert.ok(del.data.results.every((r) => r.ok), 'beide gelöscht, auch die fremd erstellte');
  assert.equal((await teacher('GET', `/assignments/${a1.id}`)).status, 404);
});

test('Mehrfachauswahl: Schüler markieren nur als gelesen (kein Löschen), Lehrkraft löscht Chat nur für sich', async () => {
  const student = await loginAs('schueler@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  const t = (await student('POST', '/threads', { recipientId: 'inbox:klasse', body: 'Bulk-Test' })).data.threadId;
  await teacher('POST', `/threads/${t}/messages`, { body: 'Antwort Bulk' });
  const notes = (await student('GET', '/notifications')).data.items.filter((n) => !n.read);
  assert.ok(notes.length > 0);
  const ids = notes.slice(0, 2).map((n) => n.id);
  assert.equal((await student('POST', '/notifications/bulk', { ids, action: 'read' })).status, 200);
  assert.ok((await student('GET', '/notifications')).data.items.filter((n) => ids.includes(n.id)).every((n) => n.read));
  // Schüler dürfen nichts löschen -- weder Benachrichtigungen noch Chats.
  assert.equal((await student('POST', '/notifications/bulk', { ids, action: 'delete' })).status, 403);
  assert.ok((await student('GET', '/notifications')).data.items.some((n) => ids.includes(n.id)), 'bleibt erhalten');
  assert.equal((await student('POST', '/threads/bulk', { ids: [t], action: 'delete' })).status, 403);
  assert.ok((await student('GET', '/threads')).data.threads.some((x) => x.id === t), 'Chat bleibt beim Schüler');

  // Lehrkraft darf für sich löschen; der Schüler behält den Verlauf.
  assert.equal((await teacher('POST', '/threads/bulk', { ids: [t], action: 'delete' })).status, 200);
  assert.ok(!(await teacher('GET', '/threads')).data.threads.some((x) => x.id === t), 'Chat für Lehrkraft weg');
  assert.ok((await student('GET', '/threads')).data.threads.some((x) => x.id === t), 'Schüler behält den Verlauf');
  await student('POST', `/threads/${t}/messages`, { body: 'Neue Nachricht' });
  const back = (await teacher('GET', `/threads/${t}`)).data.thread;
  assert.deepEqual(back.messages.map((m) => m.body), ['Neue Nachricht'], 'Chat taucht mit nur der neuen Nachricht wieder auf');
});

test('Unterricht: einzelnen Anwesenheitseintrag löschen, Sitzung zurücksetzen, Klasse neu starten (mit Namensbestätigung)', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const today = (await teacher('GET', '/sessions/today')).data.sessions.find((s) => s.classId === 'class_3');
  if (today) {
    await teacher('POST', `/sessions/${today.id}/attendance`, { studentId: 'user_yusuf', status: 'late' });
    assert.equal((await teacher('DELETE', `/sessions/${today.id}/attendance/user_yusuf`)).status, 200);
    const att = (await teacher('GET', `/sessions/${today.id}/attendance`)).data.attendance.find((r) => r.studentId === 'user_yusuf');
    assert.ok(!att.source, 'Eintrag ist weg');
    await teacher('POST', `/sessions/${today.id}/start`);
    const reset = await teacher('POST', `/sessions/${today.id}/reset`);
    assert.equal(reset.data.session.status, 'scheduled');
  }
  const admin = await loginAs('admin@dbz.de');
  const cls = (await admin('POST', '/admin/classes', { name: `Reset ${Date.now()}` })).data.class;
  const tEmail = `reset-t-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Reset Lehrer', email: tEmail, password: 'demo1234', role: 'klassenlehrer', classIds: [cls.id] });
  const rt = await loginAs(tEmail);
  await rt('POST', '/assignments', { classId: cls.id, title: 'Probe', type: 'text' });
  assert.equal((await rt('POST', `/classes/${cls.id}/reset-data`, { scopes: ['assignments'], confirmName: 'falsch' })).status, 400);
  assert.equal((await teacher('POST', `/classes/${cls.id}/reset-data`, { scopes: ['assignments'], confirmName: cls.name })).status, 403, 'fremde Klasse');
  const ok = await rt('POST', `/classes/${cls.id}/reset-data`, { scopes: ['assignments', 'attendance'], confirmName: cls.name });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.counts.assignments, 1);
  assert.equal((await rt('GET', '/assignments')).data.assignments.length, 0);
});

test('Klassensprecher: Aufgabenvorschlag zählt erst nach Freigabe durch die Lehrkraft', async () => {
  const admin = await loginAs('admin@dbz.de');
  const cls = (await admin('POST', '/admin/classes', { name: `Vorschlag ${Date.now()}` })).data.class;
  const st = Date.now();
  await admin('POST', '/admin/users', { name: 'V Lehrer', email: `vl-${st}@dbz.de`, password: 'demo1234', role: 'klassenlehrer', classIds: [cls.id] });
  await admin('POST', '/admin/users', { name: 'V Sprecher', email: `vs-${st}@dbz.de`, password: 'demo1234', role: 'klassensprecher', classIds: [cls.id] });
  await admin('POST', '/admin/users', { name: 'V Schüler', email: `vsch-${st}@dbz.de`, password: 'demo1234', role: 'schueler', classIds: [cls.id] });
  const teacher = await loginAs(`vl-${st}@dbz.de`);
  const sprecher = await loginAs(`vs-${st}@dbz.de`);
  const student = await loginAs(`vsch-${st}@dbz.de`);

  const prop = await sprecher('POST', '/assignment-proposals', { classId: cls.id, title: 'Sure Al-Mulk lernen', type: 'quran' });
  assert.equal(prop.status, 200);
  assert.equal((await student('GET', '/assignments')).data.assignments.length, 0, 'unbestätigt: zählt nicht');
  assert.equal((await student('POST', '/assignment-proposals', { classId: cls.id, title: 'x' })).status, 403, 'normale Schüler dürfen nicht vorschlagen');
  const inbox = (await teacher('GET', '/assignment-proposals')).data.proposals;
  assert.equal(inbox.length, 1);
  // Lehrkraft passt den Vorschlag beim Freigeben an.
  const ok = await teacher('POST', `/assignment-proposals/${inbox[0].id}/decide`, { approve: true, edits: { title: 'Sure Al-Mulk 1–5 lernen', description: 'Mit Tajwid' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.assignment.title, 'Sure Al-Mulk 1–5 lernen');
  const list = (await student('GET', '/assignments')).data.assignments;
  assert.ok(list.some((a) => a.title === 'Sure Al-Mulk 1–5 lernen' && a.description === 'Mit Tajwid'), 'nach Freigabe sichtbar, mit Änderungen');
  assert.ok((await student('GET', '/notifications')).data.items.some((n) => n.type === 'assignment_new'), 'Schüler benachrichtigt');
});

test('Mehrere Rollen pro Person: nur Systemadmin vergibt Zusatzrollen, Person wechselt ohne zweites Passwort', async () => {
  const admin = await loginAs('admin@dbz.de');
  const leitung = await loginAs('leitung@dbz.de');
  const email = `partner-${Date.now()}@dbz.de`;
  const created = (await admin('POST', '/admin/users', { name: 'Partner', email, password: 'demo1234', role: 'klassenlehrer', classIds: ['class_3'] })).data.user;
  assert.equal((await leitung('POST', `/admin/users/${created.id}/roles`, { role: 'leitung' })).status,403);
  assert.equal((await leitung('POST', `/admin/users/${created.id}/roles`, { role: 'super_admin' })).status, 403);
  const l = await admin('POST', `/admin/users/${created.id}/roles`, { role: 'leitung' });
  assert.equal(l.status, 200);
  const st = await admin('POST', `/admin/users/${created.id}/roles`, { role: 'schueler', classIds: [] });
  assert.equal(st.status, 200);
  assert.equal((await admin('POST', `/admin/users/${created.id}/roles`, { role: 'leitung' })).status, 409, 'doppelt');
  const roles = (await admin('GET', `/admin/users/${created.id}/roles`)).data;
  assert.deepEqual(roles.accounts.map((a) => a.role).sort(), ['klassenlehrer', 'leitung', 'schueler']);
  assert.equal(roles.accounts.filter((a) => a.login).length, 1, 'nur ein Anmelde-Konto');

  // Person meldet sich einmal an und wechselt in die Leitungs-Rolle.
  const p = await loginAs(email);
  const linked = (await p('GET', '/me/linked-accounts')).data.accounts;
  assert.equal(linked.length, 2);
  const toLeitung = linked.find((a) => a.role === 'leitung');
  const sw = await p('POST', `/me/switch/${toLeitung.id}`);
  assert.equal(sw.data.user.role, 'leitung');
  assert.equal(sw.data.user.name, 'Partner', 'eigener Name auch in der Leitungs-Rolle');
  // Nächster Login startet in der zuletzt genutzten Rolle.
  const again = client();
  const lg = await again('POST', '/auth/login', { email, password: 'demo1234' });
  assert.equal(lg.data.user.role, 'leitung');
  // Passwort ändern aus der Rolle heraus gilt für das Anmelde-Konto.
  assert.equal((await again('PATCH', '/me/password', { currentPassword: 'demo1234', newPassword: 'neu12345' })).status, 200);
  assert.equal((await client()('POST', '/auth/login', { email, password: 'neu12345' })).status, 200);

  // Rolle entziehen -> Rollenkonto deaktiviert, Wechsel nicht mehr möglich.
  const stAcc = roles.accounts.find((a) => a.role === 'schueler');
  assert.equal((await admin('DELETE', `/admin/users/${created.id}/roles/${stAcc.id}`)).status, 200);
  assert.equal((await again('POST', `/me/switch/${stAcc.id}`)).status, 404);
  // Anmelde-Konto kann dort nicht entzogen werden.
  const main = roles.accounts.find((a) => a.login);
  assert.equal((await admin('DELETE', `/admin/users/${created.id}/roles/${main.id}`)).status, 400);
});

test('Entschuldigungen: Leitung/Admin sehen nur (ohne Freitext), entscheiden darf nur die Klassenlehrkraft', async () => {
  const student = await loginAs('schueler@dbz.de');
  const r = await student('POST', '/absence-requests', { requestType: 'absent', reasonCategory: 'krank', sessionDate: '2025-01-25', comment: 'Ich habe Fieber und muss heute leider zuhause bleiben' });
  assert.equal(r.status, 200);
  const admin = await loginAs('admin@dbz.de');
  const list = (await admin('GET', '/absence-requests')).data.requests;
  const mine = list.find((x) => x.id === r.data.request.id);
  assert.equal(mine.readOnly, true);
  assert.equal(mine.comment, '', 'Freitext bleibt zwischen Familie und Lehrkraft');
  assert.equal((await admin('POST', `/absence-requests/${mine.id}/decide`, { decision: 'approve' })).status, 403);
  const leitung = await loginAs('leitung@dbz.de');
  assert.equal((await leitung('POST', `/absence-requests/${mine.id}/decide`, { decision: 'approve' })).status, 403);
  const teacher = await loginAs('lehrer@dbz.de');
  assert.equal((await teacher('POST', `/absence-requests/${mine.id}/decide`, { decision: 'approve' })).status, 200);
});

test('Unterricht je Klasse: eigene Zeiten/Regeln, QR nur für die eigene Klasse, Schultag mit gemeinsamem Code, Tage löschen', async () => {
  const admin = await loginAs('admin@dbz.de');
  const leitung = await loginAs('leitung@dbz.de');
  const mk = async (name) => (await admin('POST', '/admin/classes', { name })).data.class;
  const c5 = await mk(`K5-${Date.now()}`);
  const c6 = await mk(`K6-${Date.now()}`);
  const tEmail = `t6-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Lehrer 6', email: tEmail, password: 'demo1234', role: 'klassenlehrer', classIds: [c6.id] });
  const sEmail = `s5-${Date.now()}@dbz.de`;
  await admin('POST', '/admin/users', { name: 'Schüler 5', email: sEmail, password: 'demo1234', role: 'schueler', classIds: [c5.id] });
  const t6 = await loginAs(tEmail);
  const s5 = await loginAs(sEmail);

  // Lehrkraft stellt eigene Zeiten ein; fremde Klasse -> 403; unsinnige Regeln -> 400.
  const wd = new Date().getDay();
  assert.equal((await t6('PATCH', `/classes/${c6.id}/settings`, { weekday: wd, startTime: '00:00', endTime: '23:59', lateAfterMinutes: 10, unexcusedLateAfterMinutes: 30 })).status, 200);
  assert.equal((await t6('PATCH', `/classes/${c5.id}/settings`, { startTime: '10:00' })).status, 403);
  assert.equal((await t6('PATCH', `/classes/${c6.id}/settings`, { lateAfterMinutes: 40, unexcusedLateAfterMinutes: 30 })).status, 400);
  const cls = (await t6('GET', '/classes')).data.classes.find((c) => c.id === c6.id);
  assert.equal(cls.rules.lateAfterMinutes, 10);
  assert.equal(cls.rules.unexcusedLateAfterMinutes, 30);

  // Tür-Code von Klasse 6 gilt nicht für Schüler aus Klasse 5.
  const door = (await t6('GET', `/classes/${c6.id}/checkin-qr`)).data;
  const wrong = await s5('POST', '/checkin', { token: door.code });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /nicht zu deiner Klasse/);

  // Schultag: nur Leitung/Admin, gemeinsamer Code gilt für alle Klassen, landet in der eigenen Klasse.
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.equal((await t6('POST', '/school-days', { date: today, startTime: '00:00', endTime: '23:59' })).status, 403);
  const existing = (await leitung('GET', '/school-days')).data.days.find((x) => x.date === today);
  if (existing) await leitung('DELETE', `/school-days/${existing.id}`);
  const sd = await leitung('POST', '/school-days', { date: today, startTime: '00:00', endTime: '23:59', title: 'Test-Schultag', lateAfterMinutes: 1440 });
  assert.equal(sd.status, 200);
  assert.ok(sd.data.day.code.startsWith('SCH-'));
  const ok = await s5('POST', '/checkin', { token: sd.data.day.code });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.className, c5.name);
  const hist = (await admin('GET', `/classes/${c5.id}/sessions`)).data.sessions;
  assert.equal(hist[0].schoolDay, true);
  assert.equal(hist[0].entries, 1);
  const overview = (await leitung('GET', '/school/today')).data;
  assert.ok(overview.classes.find((c) => c.id === c5.id).present + overview.classes.find((c) => c.id === c5.id).late >= 1);
  assert.equal((await t6('GET', '/school/today')).status, 403);

  // Unterrichtstag samt Einträgen löschen.
  const del = await admin('POST', '/sessions/bulk-delete', { ids: [hist[0].id] });
  assert.equal(del.data.sessions, 1);
  assert.equal(del.data.entries, 1);
  assert.equal((await leitung('DELETE', `/school-days/${sd.data.day.id}`)).status, 200);
});

test('Nachrichten: Mitarbeitende schreiben als Postfach, Rundnachricht, Lesebestätigung und "zuletzt online" nur für Mitarbeitende', async () => {
  const leitung = await loginAs('leitung@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');

  // Kontaktliste der Leitung: Postfächer (keine Personennamen von Mitarbeitenden), Schüler/Eltern, Rundnachrichten.
  const c = (await leitung('GET', '/message-contacts')).data;
  assert.ok(c.boxes.some((b) => b.id === 'box:klasse:class_3' && b.name === 'Klassenleitung Klasse 3'));
  assert.ok(c.boxes.some((b) => b.id === 'box:system'));
  assert.ok(!c.boxes.some((b) => b.id === 'box:leitung'), 'nicht an sich selbst');
  assert.ok(!c.people.some((p) => p.name === 'Ustadh Yunus'), 'Lehrkräfte nicht als Person anschreibbar');
  assert.ok(c.people.some((p) => p.id === 'user_yusuf'));
  assert.ok(c.broadcasts.some((b) => b.id === 'bc:all:students'));
  assert.deepEqual(c.sendAs.map((x) => x.label), ['DBZ-Leitung']);

  // Leitung -> Klassenleitung Klasse 3 (Postfach an Postfach).
  const s1 = await leitung('POST', '/threads', { recipientId: 'box:klasse:class_3', body: 'Bitte Protokolle nachreichen.' });
  assert.equal(s1.status, 200);
  const tList = (await teacher('GET', '/threads')).data.threads.find((t) => t.id === s1.data.threadId);
  assert.equal(tList.otherName, 'DBZ-Leitung');
  const tView = (await teacher('GET', `/threads/${s1.data.threadId}`)).data.thread;
  assert.equal(tView.messages[0].senderName, 'DBZ-Leitung', 'Lehrkraft sieht nur das Postfach, nicht den Namen');
  // Lesebestätigung für die Leitung: die Lehrkraft hat geöffnet.
  const lView = (await leitung('GET', `/threads/${s1.data.threadId}`)).data.thread;
  assert.equal(lView.otherName, 'Klassenleitung Klasse 3');
  assert.equal(lView.messages[0].read.seen, true);
  assert.equal(lView.messages[0].senderName, 'DBZ-Leitung');

  // Schüler kann keine Mitarbeiter-Postfächer (box:) anschreiben.
  assert.equal((await student('POST', '/threads', { recipientId: 'box:leitung', body: 'x' })).status, 403);

  // Leitung -> einzelner Schüler: Schüler sieht "DBZ-Leitung", keine Lesebestätigung; Leitung sieht zuletzt online.
  const s2 = await leitung('POST', '/threads', { recipientId: 'user_yusuf', body: 'Assalamu alaikum Yusuf' });
  assert.equal(s2.status, 200);
  const before = (await leitung('GET', `/threads/${s2.data.threadId}`)).data.thread;
  assert.equal(before.messages.at(-1).read.seen, false);
  assert.ok('lastSeenAt' in before);
  const sv = (await student('GET', `/threads/${s2.data.threadId}`)).data.thread;
  assert.equal(sv.otherName, 'DBZ-Leitung');
  assert.equal(sv.messages.at(-1).senderName, 'DBZ-Leitung');
  assert.ok(!('read' in sv.messages.at(-1)), 'Schüler sehen keine Lesebestätigungen');
  assert.ok(!('lastSeenAt' in sv), 'Schüler sehen nicht, wann Mitarbeitende online waren');
  const after = (await leitung('GET', `/threads/${s2.data.threadId}`)).data.thread;
  assert.equal(after.messages.at(-1).read.seen, true);
  // Schüler kann antworten (auch wenn er die Leitung nicht selbst anschreiben dürfte).
  assert.equal((await student('POST', `/threads/${s2.data.threadId}/messages`, { body: 'Wa alaikum salam' })).status, 200);

  // Rundnachricht an Klasse 3 (Lehrkraft) -> jede(r) bekommt eigenen Chat, Zähler "gelesen".
  const tc = (await teacher('GET', '/message-contacts')).data;
  assert.ok(!tc.broadcasts.some((b) => b.id === 'bc:all:students'), 'Lehrkraft: keine schulweite Rundnachricht');
  const bc = await teacher('POST', '/broadcasts', { target: 'bc:class:class_3:students', body: 'Morgen bitte Mushaf mitbringen.' });
  assert.equal(bc.status, 200);
  assert.ok(bc.data.broadcast.total >= 2);
  assert.equal(bc.data.broadcast.read, 0);
  const st = (await student('GET', '/threads')).data.threads.find((t) => t.lastBody.startsWith('Morgen bitte'));
  assert.ok(st, 'Schüler hat die Rundnachricht');
  assert.equal(st.otherName, 'Klassenleitung Klasse 3');
  await student('GET', `/threads/${st.id}`);
  const detail = (await teacher('GET', `/broadcasts/${bc.data.broadcast.id}`)).data;
  assert.equal(detail.broadcast.read, 1);
  assert.ok(detail.recipients.some((r) => r.id === 'user_yusuf' && r.readAt));
  // Rundnachricht füllt die Chatliste der Lehrkraft nicht mit Einzelchats ohne Antwort.
  const teacherThreads = (await teacher('GET', '/threads')).data.threads;
  assert.ok(!teacherThreads.some((t) => t.lastBody.startsWith('Morgen bitte') && t.otherName === 'Amina'));
  assert.equal((await student('POST', '/broadcasts', { target: 'bc:class:class_3:students', body: 'x' })).status, 403);
});

test('Ankündigungen: Absender als Postfach, Reaktionen für alle, "gelesen von" nur für Mitarbeitende', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const created = await teacher('POST', '/announcements', { title: 'Reaktionstest', body: 'Bitte lesen', audience: { type: 'class', classId: 'class_3' } });
  assert.equal(created.status, 200);
  const id = created.data.announcement.id;
  assert.equal(created.data.announcement.readStats.read, 0);
  const sv = (await student('GET', '/announcements')).data.announcements.find((a) => a.id === id);
  assert.equal(sv.fromLabel, 'Klassenleitung Klasse 3');
  assert.ok(!sv.authorName, 'Schüler sehen keinen Lehrernamen');
  assert.ok(!sv.readStats, 'Schüler sehen keine Lesestatistik');
  const r = await student('POST', `/announcements/${id}/react`, { emoji: '❤️' });
  assert.equal(r.data.announcement.reactions['❤️'].count, 1);
  assert.equal(r.data.announcement.reactions['❤️'].mine, true);
  // Andere Reaktion ersetzt die alte (eine pro Person).
  const r2 = await student('POST', `/announcements/${id}/react`, { emoji: '👍' });
  assert.ok(!r2.data.announcement.reactions['❤️']);
  assert.equal((await student('POST', `/announcements/${id}/react`, { emoji: '💩' })).status, 400);
  const tv = (await teacher('GET', '/announcements')).data.announcements.find((a) => a.id === id);
  assert.equal(tv.readStats.read, 1);
  const readers = (await teacher('GET', `/announcements/${id}/readers`)).data.readers;
  const yusuf = readers.find((x) => x.id === 'user_yusuf');
  assert.ok(yusuf.readAt);
  assert.equal(yusuf.reaction, '👍');
  assert.equal((await student('GET', `/announcements/${id}/readers`)).status, 403);
});

test('Push: Meldung an die Lehrer-Rolle erreicht auch das Gerät, das als Schüler-Rolle angemeldet ist', async () => {
  const { pushToUser } = await import('../webpush.js');
  const admin = await loginAs('admin@dbz.de');
  const email = `push-${Date.now()}@dbz.de`;
  const t = (await admin('POST', '/admin/users', { name: 'Push Lehrer', email, password: 'demo1234', role: 'klassenlehrer', classIds: ['class_3'] })).data.user;
  const st = (await admin('POST', `/admin/users/${t.id}/roles`, { role: 'schueler' })).data.account;
  // Gerät meldet sich als Schüler-Rolle an.
  const p = await loginAs(email);
  await p('POST', `/me/switch/${st.id}`);
  const crypto = await import('node:crypto');
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const b64 = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sub = { endpoint: `https://push.example.invalid/${Date.now()}`, keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(crypto.randomBytes(16)) } };
  assert.equal((await p('POST', '/push/subscribe', { subscription: sub })).status, 200);
  // Meldung an die LEHRER-Rolle -> wird an dieses Gerät adressiert (Zustellung scheitert hier nur am Testserver).
  const r = await pushToUser(t.id, { title: 'Neue Entschuldigung', body: 'x' });
  assert.equal(r.sent, 1, 'Gerät der anderen Rolle wird mit angeschrieben');
  const test = await p('POST', '/push/test', {});
  assert.equal(test.status, 200);
  assert.equal(test.data.sent, 1);
});

test('Push: iPhone-App meldet Apple-Token an, Meldungen gehen über Apple, ungültige Tokens werden entfernt', async () => {
  const crypto = await import('node:crypto');
  const { setApnsTransport } = await import('../apns.js');
  const { pushToUser } = await import('../webpush.js');
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  Object.assign(process.env, { APNS_KEY_ID: 'KEY1234567', APNS_TEAM_ID: 'TEAM123456', APNS_KEY_P8: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  const sent = [];
  setApnsTransport(async (cfg, token, payload) => { sent.push({ token, payload, topic: cfg.bundleId }); return token.startsWith('0') ? { status: 410, reason: 'Unregistered' } : { status: 200 }; });
  try {
    const admin = await loginAs('admin@dbz.de');
    const email = `apns-${Date.now()}@dbz.de`;
    const u = (await admin('POST', '/admin/users', { name: 'Apple Push', email, password: 'demo1234', role: 'klassenlehrer', classIds: ['class_3'] })).data.user;
    const p = await loginAs(email);
    assert.equal((await p('POST', '/push/apns', { token: 'nicht-hex' })).status, 400);
    const good = 'ab'.repeat(32); const old = '0'.repeat(64);
    assert.equal((await p('POST', '/push/apns', { token: good })).status, 200);
    assert.equal((await p('POST', '/push/apns', { token: old })).status, 200);
    assert.equal((await p('GET', '/push/status')).data.apns, true);
    const probe = await p('POST', '/push/test', { token: good.toUpperCase() });
    assert.equal(probe.data.sent, 1);
    assert.deepEqual(sent.map(s => s.token), [good]);
    sent.length = 0;
    const r = await pushToUser(u.id, { title: 'Neue Nachricht', body: 'Hallo', url: '/nachrichten' });
    assert.equal(r.sent, 2);
    assert.equal(r.ok, 1);
    const m = sent.find((x) => x.token === good);
    assert.equal(m.topic, 'org.deenbildungszentrum.dbz');
    assert.equal(m.payload.aps.alert.title, 'Neue Nachricht');
    assert.equal(m.payload.url, '/nachrichten');
    // Abgelaufenes Token (410) ist danach weg.
    sent.length = 0;
    assert.equal((await pushToUser(u.id, { title: 'x', body: 'y' })).sent, 1);
    assert.deepEqual(sent.map((x) => x.token), [good]);
    // Abmelden.
    assert.equal((await p('POST', '/push/apns/remove', { token: good })).status, 200);
    assert.equal((await pushToUser(u.id, { title: 'x', body: 'y' })).sent, 0);
  } finally {
    for (const k of ['APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_KEY_P8']) delete process.env[k];
  }
});

test('App-Version: /api/version liefert eine Build-Kennung (ohne Cache)', async () => {
  const res = await fetch(base + '/api/version');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.ok((await res.json()).build);
});

test('Materialien-Block: mehrere Dateien, freies Fach, älteste zuerst, nachträglich ergänzen', async () => {
  const cookie = await cookieFor('lehrer@dbz.de');
  const form = new FormData();
  form.set('title', 'Biografie Abu Bakr');
  form.set('classId', 'class_3');
  form.set('subjectName', '  Adab  ');
  form.append('files', new Blob([Buffer.from('%PDF-1.4 bio')], { type: 'application/pdf' }), 'Biografie.pdf');
  form.append('files', new Blob([Buffer.from('%PDF-1.4 ha')], { type: 'application/pdf' }), 'Hausaufgabe.pdf');
  const res = await fetch(base + '/api/materials', { method: 'POST', headers: { cookie }, body: form });
  assert.equal(res.status, 200);
  const m = (await res.json()).material;
  assert.equal(m.subjectName, 'Adab');
  assert.equal(m.files.length, 2);
  assert.equal(m.canEdit, true);

  // Datei herunterladen über die neue Datei-URL
  const f0 = await fetch(base + m.files[1].url, { headers: { cookie } });
  assert.equal(f0.status, 200);
  assert.equal(Buffer.from(await f0.arrayBuffer()).toString(), '%PDF-1.4 ha');

  // Lösung nachreichen
  const add = new FormData();
  add.append('files', new Blob([Buffer.from('%PDF-1.4 loes')], { type: 'application/pdf' }), 'Loesung.pdf');
  const r2 = await fetch(base + `/api/materials/${m.id}/files`, { method: 'POST', headers: { cookie }, body: add });
  assert.equal(r2.status, 200);
  const m2 = (await r2.json()).material;
  assert.deepEqual(m2.files.map((f) => f.name), ['Biografie.pdf', 'Hausaufgabe.pdf', 'Loesung.pdf']);

  const teacher = await loginAs('lehrer@dbz.de');
  // Titel/Fach ändern, Datei entfernen
  const p = await teacher('PATCH', `/materials/${m.id}`, { title: 'Abu Bakr', subjectName: 'Sirah' });
  assert.equal(p.data.material.title, 'Abu Bakr');
  assert.equal(p.data.material.subjectName, 'Sirah');
  const d = await teacher('DELETE', `/materials/${m.id}/files/${m.files[1].id}`);
  assert.equal(d.data.material.files.length, 2);

  // Schüler: sieht den Block, darf aber nichts ändern
  const student = await loginAs('schueler@dbz.de');
  const list = (await student('GET', '/materials')).data.materials;
  const mine = list.find((x) => x.id === m.id);
  assert.ok(mine && mine.canEdit === false);
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].createdAt <= list[i].createdAt, 'älteste zuerst');
  assert.equal((await student('PATCH', `/materials/${m.id}`, { title: 'x' })).status, 403);
  assert.equal((await student('DELETE', `/materials/${m.id}/files/${m.files[0].id}`)).status, 403);
  assert.equal((await student('DELETE', `/materials/${m.id}`)).status, 403);
});

test('Materialien: Notizen der Lehrkraft auf PDF – live für Schüler, Original bleibt', async () => {
  const cookie = await cookieFor('lehrer@dbz.de');
  const form = new FormData();
  form.set('title', 'Arbeitsblatt');
  form.set('classId', 'class_3');
  form.append('files', new Blob([Buffer.from('%PDF-1.4 orig')], { type: 'application/pdf' }), 'Blatt.pdf');
  const m = (await (await fetch(base + '/api/materials', { method: 'POST', headers: { cookie }, body: form })).json()).material;
  const path = `/materials/${m.id}/files/${m.files[0].id}/annotations`;
  const teacher = await loginAs('lehrer@dbz.de');
  const student = await loginAs('schueler@dbz.de');

  assert.deepEqual((await student('GET', path)).data, { version: 0, strokes: [], updatedAt: null });
  const stroke = { id: 'stroke_abc1', page: 1, tool: 'pen', color: '#E11D48', width: 3.2, pts: [100, 200, 300, 400, 500, 600] };
  const w = await teacher('POST', path, { ops: [{ op: 'add', stroke }] });
  assert.equal(w.status, 200);
  assert.equal(w.data.version, 1);
  // doppelt gesendet -> keine Verdopplung
  await teacher('POST', path, { ops: [{ op: 'add', stroke }] });
  const s1 = (await student('GET', `${path}?since=0`)).data;
  assert.equal(s1.strokes.length, 1);
  assert.equal(s1.strokes[0].color, '#e11d48');
  assert.equal((await student('GET', `${path}?since=${s1.version}`)).data.unchanged, true);

  // Schüler darf nicht schreiben, ungültige Striche werden abgelehnt
  assert.equal((await student('POST', path, { ops: [{ op: 'add', stroke: { ...stroke, id: 'stroke_x2' } }] })).status, 403);
  assert.equal((await teacher('POST', path, { ops: [{ op: 'add', stroke: { ...stroke, id: 'stroke_bad', pts: [1, 2, 3] } }] })).status, 400);
  assert.equal((await teacher('POST', path, { ops: [{ op: 'add', stroke: { ...stroke, id: 'stroke_bad', pts: [1.5, 2] } }] })).status, 400);

  // Original-Datei unverändert
  const orig = await fetch(base + m.files[0].url, { headers: { cookie } });
  assert.equal(Buffer.from(await orig.arrayBuffer()).toString(), '%PDF-1.4 orig');
  // Liste zeigt Anzahl der Notizen
  const listed = (await student('GET', '/materials')).data.materials.find((x) => x.id === m.id);
  assert.equal(listed.files[0].annotations, 1);

  // Entfernen + Seite leeren
  await teacher('POST', path, { ops: [{ op: 'add', stroke: { ...stroke, id: 'stroke_p2', page: 2 } }, { op: 'remove', id: 'stroke_abc1' }] });
  let s = (await student('GET', path)).data;
  assert.deepEqual(s.strokes.map((x) => x.id), ['stroke_p2']);
  await teacher('POST', path, { ops: [{ op: 'clear', page: 2 }] });
  s = (await student('GET', path)).data;
  assert.equal(s.strokes.length, 0);

  // Block löschen entfernt auch die Notizen
  await teacher('POST', path, { ops: [{ op: 'add', stroke }] });
  assert.equal((await teacher('DELETE', `/materials/${m.id}`)).status, 200);
  assert.equal((await teacher('GET', path)).status, 404);
});

test('Protokolle: Lehrkraft schreibt rückwirkend (sofort freigegeben), Klassensprecher reicht ein', async () => {
  const d = new Date(); d.setDate(d.getDate() - 21);
  const past = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const teacher = await loginAs('lehrer@dbz.de');
  const r = await teacher('POST', '/classes/class_3/protocols', { date: past, content: { topics: 'Sure Al-Mulk 1-10', homework: 'Ayat 1-5 lernen' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.protocol.status, 'approved');
  assert.equal(r.data.protocol.date, past);
  // gleicher Tag -> wird aktualisiert, nicht verdoppelt
  const r2 = await teacher('POST', '/classes/class_3/protocols', { date: past, content: { topics: 'Sure Al-Mulk 1-12' } });
  assert.equal(r2.data.protocol.id, r.data.protocol.id);
  const student = await loginAs('schueler@dbz.de');
  const seen = (await student('GET', '/protocols')).data.protocols.find((p) => p.id === r.data.protocol.id);
  assert.equal(seen.content.topics, 'Sure Al-Mulk 1-12');
  assert.equal(seen.date, past);
  assert.equal((await student('POST', '/classes/class_3/protocols', { date: past, content: { topics: 'x' } })).status, 403);
  // Zukunft / Unsinn abgelehnt
  assert.equal((await teacher('POST', '/classes/class_3/protocols', { date: '2999-01-01', content: { topics: 'x' } })).status, 400);
  assert.equal((await teacher('POST', '/classes/class_3/protocols', { date: past, content: {} })).status, 400);

  // Klassensprecher: anderer Tag, einreichen -> Lehrkraft gibt frei
  const d2 = new Date(); d2.setDate(d2.getDate() - 14);
  const past2 = `${d2.getFullYear()}-${String(d2.getMonth() + 1).padStart(2, '0')}-${String(d2.getDate()).padStart(2, '0')}`;
  const rep = await loginAs('sprecher@dbz.de');
  const rp = await rep('POST', '/classes/class_3/protocols', { date: past2, content: { topics: 'Tajwid: Idgham' }, submit: true });
  assert.equal(rp.status, 200);
  assert.equal(rp.data.protocol.status, 'submitted');
  assert.ok(!(await student('GET', '/protocols')).data.protocols.some((p) => p.id === rp.data.protocol.id), 'Schüler sieht Unbestätigtes nicht');
  // Freigegebenes darf der Klassensprecher nachträglich korrigieren – es bleibt freigegeben
  const fix = await rep('POST', '/classes/class_3/protocols', { date: past, content: { topics: 'Sure Al-Mulk 1-12 (korrigiert)' } });
  assert.equal(fix.status, 200);
  assert.equal(fix.data.protocol.status, 'approved');
  // Lehrkraft löscht
  assert.equal((await teacher('DELETE', `/protocols/${rp.data.protocol.id}`)).status, 200);
});

test('Anwesenheit: vergangenen Tag nachtragen und korrigieren (krank, verspätet mit Minuten)', async () => {
  const d = new Date(); d.setDate(d.getDate() - 10);
  const past = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const teacher = await loginAs('lehrer@dbz.de');
  const day = await teacher('POST', '/classes/class_3/days', { date: past });
  assert.equal(day.status, 200);
  const sid = day.data.session.id;
  assert.equal((await teacher('POST', '/classes/class_3/days', { date: past })).data.session.id, sid, 'gleicher Tag -> gleiche Sitzung');
  assert.equal((await teacher('POST', `/sessions/${sid}/attendance`, { studentId: 'user_yusuf', status: 'late', minutesLate: 12 })).status, 200);
  assert.equal((await teacher('POST', `/sessions/${sid}/attendance`, { studentId: 'user_amina', status: 'excused', note: 'Krank' })).status, 200);
  let att = (await teacher('GET', `/sessions/${sid}/attendance`)).data.attendance;
  assert.equal(att.find((a) => a.studentId === 'user_yusuf').minutesLate, 12);
  assert.equal(att.find((a) => a.studentId === 'user_amina').note, 'Krank');
  // korrigieren: doch pünktlich
  await teacher('POST', `/sessions/${sid}/attendance`, { studentId: 'user_yusuf', status: 'present' });
  att = (await teacher('GET', `/sessions/${sid}/attendance`)).data.attendance;
  assert.equal(att.find((a) => a.studentId === 'user_yusuf').status, 'present');
  assert.ok((await teacher('GET', '/classes/class_3/sessions')).data.sessions.some((x) => x.id === sid));
  assert.equal((await teacher('POST', '/classes/class_3/days', { date: '2999-01-01' })).status, 400);
  const student = await loginAs('schueler@dbz.de');
  assert.equal((await student('POST', '/classes/class_3/days', { date: past })).status, 403);
});

test('Neue Anmeldung direkt als Lehrkraft freischalten (Admin); Leitung kann keinen Admin vergeben', async () => {
  const email = `reg-${Date.now()}@dbz.de`;
  const reg = await fetch(base + '/api/auth/register-open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Freund Test', email, password: 'demo1234', consent: true, firstName: 'Freund', lastName: 'Test', birthDate: '2000-01-01', gender: 'm', street: 'A', houseNumber: '1', zip: '12345', city: 'B', phone: '0123', selfPayer: true }) });
  assert.equal(reg.status, 200);
  const admin = await loginAs('admin@dbz.de');
  const pend = (await admin('GET', '/admin/pending-registrations')).data.users.find((u) => u.email === email);
  assert.ok(pend);
  const leitung = await loginAs('leitung@dbz.de');
  assert.equal((await leitung('POST', `/admin/pending-registrations/${pend.id}/assign`, { role: 'super_admin' })).status, 403);
  assert.equal((await admin('POST', `/admin/pending-registrations/${pend.id}/assign`, { role: 'schueler', classIds: [] })).status, 400);
  const r = await admin('POST', `/admin/pending-registrations/${pend.id}/assign`, { role: 'klassenlehrer', classIds: ['class_3'] });
  assert.equal(r.status, 200);
  const u = (await admin('GET', '/admin/users')).data.users.find((x) => x.email === email);
  assert.equal(u.role, 'klassenlehrer');
  assert.equal(u.status, 'active');
  assert.deepEqual(u.classIds, ['class_3']);
});

test('Steckbrief: Admin/Leitung sehen alle Stammdaten einer Person, andere nicht', async () => {
  const admin = await loginAs('admin@dbz.de');
  const r = await admin('GET', '/admin/users/user_yusuf');
  assert.equal(r.status, 200);
  assert.equal(r.data.user.name, 'Yusuf');
  assert.ok(Array.isArray(r.data.user.classNames));
  assert.ok(!('passwordHash' in r.data.user));
  assert.equal(r.data.user.canEditRole, true);
  const leitung = await loginAs('leitung@dbz.de');
  assert.equal((await leitung('GET', '/admin/users/user_admin')).data.user.canEditRole, false);
  const teacher = await loginAs('lehrer@dbz.de');
  assert.equal((await teacher('GET', '/admin/users/user_yusuf')).status, 403);
});

test('Audio-Hausaufgaben: mehrere Audios pro Aufgabe am selben Tag ok; zweite Aufgabe am selben Tag markiert bzw. gesperrt', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const mk = async (title) => (await teacher('POST', '/assignments', { classId: 'class_3', title, type: 'audio', dueAt: new Date(Date.now() + 5 * 86400000).toISOString() })).data.assignment;
  const a1 = await mk(`HA1 ${Date.now()}`);
  const a2 = await mk(`HA2 ${Date.now()}`);
  const a3 = await mk(`HA3 ${Date.now()}`);
  const cookie = await cookieFor('schueler@dbz.de');
  const send = async (a) => {
    const fd = new FormData();
    fd.append('files', new Blob([Buffer.from('audio')], { type: 'audio/mp4' }), 'aufnahme.m4a');
    return fetch(base + `/api/assignments/${a.id}/submit`, { method: 'POST', headers: { cookie }, body: fd });
  };
  assert.equal((await send(a1)).status, 200);
  assert.equal((await send(a1)).status, 200, 'zweites Audio zur selben Aufgabe am selben Tag erlaubt');
  // Standard: markieren
  assert.equal((await send(a2)).status, 200);
  const queue = (await teacher('GET', '/review-queue')).data.submissions;
  const s2 = queue.find((x) => x.assignmentId === a2.id);
  assert.ok(s2.sameDay.length && s2.sameDay[0].with.includes(a1.title), 'rot markiert mit HA1');
  assert.equal(queue.find((x) => x.assignmentId === a1.id).files.length, 2);
  // Lehrkraft sperrt für diesen Schüler
  assert.equal((await teacher('PATCH', '/classes/class_3/homework-rules', { overrides: { user_yusuf: 'block' } })).status, 200);
  const r3 = await send(a3);
  assert.equal(r3.status, 400);
  assert.match((await r3.json()).error, /Pro Tag nur eine Hausaufgabe/);
  const rules = (await teacher('GET', '/classes/class_3/homework-rules')).data;
  assert.equal(rules.rule, 'mark');
  assert.equal(rules.students.find((x) => x.id === 'user_yusuf').rule, 'block');
  // Schüler sieht den Hinweis vorab
  const student = await loginAs('schueler@dbz.de');
  const d3 = (await student('GET', `/assignments/${a3.id}`)).data.assignment;
  assert.equal(d3.audioDayRule, 'block');
  assert.ok(d3.otherAudioToday.length >= 1);
  await teacher('PATCH', '/classes/class_3/homework-rules', { overrides: { user_yusuf: null } });
  const st = (await loginAs('schueler@dbz.de'));
  assert.equal((await st('POST', '/classes/class_3/homework-rules', {})).status, 404);
});

test('Konto selbst löschen: nur mit Passwort, danach kein Login mehr, Lehrkraft wird informiert', async () => {
  const admin = await loginAs('admin@dbz.de');
  const email = `selbst-${Date.now()}@dbz.de`;
  const created = (await admin('POST', '/admin/users', { name: 'Selbst Löscher', email, password: 'demo1234', role: 'schueler', classIds: ['class_3'] })).data.user;
  const me = await loginAs(email);
  assert.equal((await me('DELETE', '/me', { password: 'falsch' })).status, 400, 'falsches Passwort');
  assert.equal((await me('DELETE', '/me', { password: 'demo1234' })).status, 200);
  assert.equal((await me('GET', '/auth/me')).data.user, null, 'Sitzung beendet');
  const c = client();
  assert.equal((await c('POST', '/auth/login', { email, password: 'demo1234' })).status, 401, 'Login nicht mehr möglich');
  const users = (await admin('GET', '/admin/users')).data.users;
  assert.ok(!users.some((u) => u.id === created.id), 'Konto entfernt');
  const teacher = await loginAs('lehrer@dbz.de');
  const notes = (await teacher('GET', '/notifications')).data.items;
  assert.ok(notes.some((n) => n.type === 'user_self_deleted' && n.body.includes('Selbst Löscher')));
});

test('Hausaufgaben-Übersicht: x von y pro Schüler und Woche; Audio + schriftlich am selben Tag erlaubt, zweimal schriftlich gesperrt', async () => {
  const admin = await loginAs('admin@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  const email = `woche-${Date.now()}@dbz.de`;
  const st = (await admin('POST', '/admin/users', { name: 'Wochen Schüler', email, password: 'demo1234', role: 'schueler', classIds: ['class_3'] })).data.user;
  const due = new Date(Date.now() + 2 * 86400000).toISOString();
  const mk = async (title, type) => (await teacher('POST', '/assignments', { classId: 'class_3', title, type, dueAt: due })).data.assignment;
  const audio = await mk(`W-Audio ${Date.now()}`, 'audio');
  const text1 = await mk(`W-Text1 ${Date.now()}`, 'text');
  const text2 = await mk(`W-Text2 ${Date.now()}`, 'text');
  assert.equal((await teacher('PATCH', '/classes/class_3/homework-rules', { overrides: { [st.id]: 'block' } })).status, 200);
  const cookie = await cookieFor(email);
  const fd = new FormData();
  fd.append('files', new Blob([Buffer.from('a')], { type: 'audio/mp4' }), 'a.m4a');
  assert.equal((await fetch(base + `/api/assignments/${audio.id}/submit`, { method: 'POST', headers: { cookie }, body: fd })).status, 200);
  const me = await loginAs(email);
  assert.equal((await me('POST', `/assignments/${text1.id}/submit`, { text: 'Antwort 1' })).status, 200, 'schriftlich + Audio am selben Tag ok');
  const r = await me('POST', `/assignments/${text2.id}/submit`, { text: 'Antwort 2' });
  assert.equal(r.status, 400, 'zweite schriftliche am selben Tag gesperrt');
  // Woche der Frist abfragen (Frist kann am Wochenende schon in der nächsten Woche liegen).
  // Die API gruppiert nach lokaler Schulzeit. Sonntagabend UTC kann schon Montag sein.
  const dueLocal = new Date(due);
  const day = new Date(+dueLocal - dueLocal.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const ov = (await teacher('GET', `/homework-overview?classId=class_3&week=${day}`)).data;
  const row = ov.students.find((x) => x.id === st.id);
  assert.ok(row.total >= 3);
  assert.equal(row.done, 2);
  assert.ok(ov.summary.expected >= ov.summary.done);
  assert.ok(ov.assignments.some((a) => a.id === text2.id));
  const student = await loginAs('schueler@dbz.de');
  assert.equal((await student('GET', '/homework-overview')).status, 403);
});

test('Frist abgelaufen: Schüler kann nichts mehr hochladen, Lehrkraft sieht ihn rot (missed)', async () => {
  const admin = await loginAs('admin@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  const email = `frist-${Date.now()}@dbz.de`;
  const st = (await admin('POST', '/admin/users', { name: 'Frist Schüler', email, password: 'demo1234', role: 'schueler', classIds: ['class_3'] })).data.user;
  const a = (await teacher('POST', '/assignments', { classId: 'class_3', title: `Frist ${Date.now()}`, type: 'text', dueAt: new Date(Date.now() - 60000).toISOString() })).data.assignment;
  const me = await loginAs(email);
  const r = await me('POST', `/assignments/${a.id}/submit`, { text: 'zu spät' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /frist ist abgelaufen/i);
  assert.equal((await me('GET', `/assignments/${a.id}`)).data.assignment.canSubmit, false);
  const ov = (await teacher('GET', `/homework-overview?classId=class_3&week=${new Date(Date.now() - 60000).toISOString().slice(0, 10)}`)).data;
  const row = ov.students.find((x) => x.id === st.id);
  assert.equal(row.items.find((i) => i.assignmentId === a.id).state, 'missed');
  assert.ok(row.missed >= 1, 'rot markiert');
});

test('Hausaufgabe nachträglich bearbeiten: Lehrkraft direkt, Klassensprecher nur per Vorschlag mit Bestätigung', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const a = (await teacher('POST', '/assignments', { classId: 'class_3', title: 'Sure Al-Mlk', type: 'audio', dueAt: new Date(Date.now() - 60000).toISOString() })).data.assignment;
  // Lehrkraft korrigiert Titel und verlängert die Frist -> Schüler kann wieder abgeben.
  const newDue = new Date(Date.now() + 3 * 86400000).toISOString();
  const r = await teacher('PATCH', `/assignments/${a.id}`, { title: 'Sure Al-Mulk', dueAt: newDue });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.changed.sort(), ['dueAt', 'title']);
  const student = await loginAs('schueler@dbz.de');
  const view = (await student('GET', `/assignments/${a.id}`)).data.assignment;
  assert.equal(view.title, 'Sure Al-Mulk');
  assert.equal(view.canSubmit, true, 'nach Fristverlängerung wieder offen');
  const notes = (await student('GET', '/notifications')).data.items;
  assert.ok(notes.some((n) => n.type === 'assignment_updated' && n.refId === a.id));
  assert.equal((await teacher('PATCH', `/assignments/${a.id}`, { title: '  ' })).status, 400);
  // Schüler darf nicht direkt bearbeiten.
  assert.equal((await student('PATCH', `/assignments/${a.id}`, { title: 'x' })).status, 403);
  // Klassensprecher schlägt eine Korrektur vor; erst nach Bestätigung wirksam.
  const rep = await loginAs('sprecher@dbz.de');
  assert.equal((await rep('PATCH', `/assignments/${a.id}`, { title: 'x' })).status, 403);
  const prop = await rep('POST', `/assignments/${a.id}/change-proposal`, { description: 'Seite 562–564', note: 'Seiten fehlten' });
  assert.equal(prop.status, 200);
  assert.equal((await student('GET', `/assignments/${a.id}`)).data.assignment.description, '', 'noch nicht übernommen');
  const inbox = (await teacher('GET', '/assignment-proposals')).data.proposals.find((p) => p.id === prop.data.proposal.id);
  assert.equal(inbox.kind, 'edit');
  assert.equal(inbox.current.title, 'Sure Al-Mulk');
  const d = await teacher('POST', `/assignment-proposals/${inbox.id}/decide`, { approve: true });
  assert.equal(d.status, 200);
  assert.equal((await student('GET', `/assignments/${a.id}`)).data.assignment.description, 'Seite 562–564');
});

test('Audio-Upload aus Dateien/Sprachnachrichten: .opus/.m4a/.amr ohne oder mit falschem Typ werden als Audio erkannt', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const a = (await teacher('POST', '/assignments', { classId: 'class_3', title: `Datei-Audio ${Date.now()}`, type: 'audio', dueAt: new Date(Date.now() + 86400000).toISOString() })).data.assignment;
  const cookie = await cookieFor('schueler@dbz.de');
  const fd = new FormData();
  fd.append('files', new Blob([Buffer.from('opus')], { type: 'application/octet-stream' }), 'WhatsApp Audio 2026.opus');
  fd.append('files', new Blob([Buffer.from('m4a')], { type: 'video/mp4' }), 'Sprachmemo.m4a');
  fd.append('files', new Blob([Buffer.from('amr')], { type: '' }), 'Aufnahme.amr');
  const r = await fetch(base + `/api/assignments/${a.id}/submit`, { method: 'POST', headers: { cookie }, body: fd });
  assert.equal(r.status, 200);
  const types = (await r.json()).submission.files.map((f) => f.mediaType);
  assert.deepEqual(types, ['audio/ogg', 'audio/mp4', 'audio/amr']);
  const bad = new FormData();
  bad.append('files', new Blob([Buffer.from('x')], { type: 'application/octet-stream' }), 'virus.exe');
  assert.notEqual((await fetch(base + `/api/assignments/${a.id}/submit`, { method: 'POST', headers: { cookie }, body: bad })).status, 200);
});

test('Protokoll: Klassensprecher kann freigegebenes Protokoll nachträglich ändern, Klasse wird benachrichtigt; Badges je Bereich', async () => {
  const teacher = await loginAs('lehrer@dbz.de');
  const rep = await loginAs('sprecher@dbz.de');
  const student = await loginAs('schueler@dbz.de');
  const date = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  const w = await teacher('POST', '/classes/class_3/protocols', { date, content: { topics: 'Al-Mulk 1–5', homework: 'Seite 562' } });
  assert.equal(w.status, 200);
  assert.equal(w.data.protocol.status, 'approved');
  // Klassensprecher korrigiert die Hausaufgabe im freigegebenen Protokoll.
  const e = await rep('POST', '/classes/class_3/protocols', { date, content: { topics: 'Al-Mulk 1–5', homework: 'Seite 562–563' } });
  assert.equal(e.status, 200);
  assert.equal(e.data.protocol.status, 'approved', 'bleibt für die Klasse sichtbar');
  const seen = (await student('GET', '/protocols')).data.protocols.find((p) => p.id === w.data.protocol.id);
  assert.equal(seen.content.homework, 'Seite 562–563');
  const sNotes = (await student('GET', '/notifications')).data.items;
  assert.ok(sNotes.some((n) => n.type === 'protocol_updated' && n.refId === w.data.protocol.id), 'Schüler informiert');
  const tNotes = (await teacher('GET', '/notifications')).data.items;
  assert.ok(tNotes.some((n) => n.type === 'protocol_updated' && /Klassensprecher/.test(n.title)), 'Lehrkraft informiert');
  // Badges je Bereich + beim Öffnen des Bereichs gelesen.
  const b = (await student('GET', '/badges')).data;
  assert.ok(b.byRoute['/protokolle'] >= 1);
  await student('POST', '/notifications/read-route', { route: '/protokolle' });
  assert.equal((await student('GET', '/badges')).data.byRoute['/protokolle'] || 0, 0);
  // Ohne Änderung keine neue Benachrichtigung.
  const before = (await student('GET', '/notifications')).data.items.length;
  await rep('POST', '/classes/class_3/protocols', { date, content: { topics: 'Al-Mulk 1–5', homework: 'Seite 562–563' } });
  assert.equal((await student('GET', '/notifications')).data.items.length, before);
});

test('App-Guide: gesehen wird je Rolle gemerkt', async () => {
  const student = await loginAs('schueler@dbz.de');
  const r = await student('POST', '/me/guide', { version: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.guideSeen.schueler, 1);
  assert.equal((await student('GET', '/auth/me')).data.user.guideSeen.schueler, 1);
});

test('Sprache: Englisch wird am Konto gespeichert; Wörterbuch übersetzt Texte und Muster', async () => {
  const { translateFor } = await import('../i18n.js');
  assert.equal(translateFor('en', 'Hausaufgaben'), 'Homework');
  assert.equal(translateFor('en', 'Hausaufgabe geändert: Sure Al-Mulk'), 'Homework changed: Sure Al-Mulk');
  assert.equal(translateFor('en', '  Abgeben '), '  Submit ');
  assert.equal(translateFor('de', 'Hausaufgaben'), 'Hausaufgaben');
  assert.equal(translateFor('en', 'Amina'), 'Amina', 'Namen bleiben');
  const student = await loginAs('schueler@dbz.de');
  assert.equal((await student('PATCH', '/me', { lang: 'en' })).data.user.lang, 'en');
  assert.equal((await student('PATCH', '/me', { lang: 'xx' })).data.user.lang, 'en', 'ungültig ignoriert');
  await student('PATCH', '/me', { lang: 'de' });
});

test('Sprache: Groß-/Kleinschreibung am Wortanfang wird ausgeglichen', async () => {
  const { translateFor } = await import('../i18n.js');
  assert.equal(translateFor('en', ' abgegeben'), ' submitted');
});

test('Sprache: Französisch für Push und Konto', async () => {
  const { translateFor } = await import('../i18n.js');
  assert.equal(translateFor('fr', 'Hausaufgaben'), 'Devoirs');
  assert.equal(translateFor('fr', 'Hausaufgabe geändert: Sure Al-Mulk'), 'Devoir modifié : Sure Al-Mulk');
  const student = await loginAs('schueler@dbz.de');
  assert.equal((await student('PATCH', '/me', { lang: 'fr' })).data.user.lang, 'fr');
  await student('PATCH', '/me', { lang: 'de' });
});

test('KI-Rezitation: Übungsverlauf speichern (nur Zahlen), eigene + Lehrkraft der Klasse sehen ihn, andere nicht', async () => {
  const student = await loginAs('schueler@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  const other = await loginAs('sprecher@dbz.de');
  const parent = await loginAs('eltern@dbz.de');
  const body = {
    id: 'rs_testabcdef12', startedAt: '2026-10-20T10:00:00.000Z', endedAt: '2026-10-20T10:05:00.000Z',
    activeSec: 280, hiddenSec: 200, visibleSec: 80, scope: { kind: 'free' }, from: '67:1', to: '67:4', pages: [562],
    counts: { memory: 39, read: 6, assisted: 1, missed: 1 }, hints: 1, ayahHints: 0, peeks: 0, relocations: 0, suspected: 1,
    wordIssues: [{ word:'67:1:8', kind:'wrong_word', audio:'verwerfen' }, {word:'67:1:9',kind:'unzulässig'}, null],
    approximateWords: ['67:2:1', 'invalid'], missedWords: ['67:1:8', '<script>'], complete: false, audio: 'darf nicht gespeichert werden',
  };
  assert.equal((await student('POST', '/recitation-sessions', body)).status, 200);
  // Gleiche ID = dieselbe Übung (z. B. nach Pause) -> aktualisiert statt doppelt
  assert.equal((await student('POST', '/recitation-sessions', { ...body, counts: { ...body.counts, memory: 45 } })).status, 200);
  const mine = await student('GET', '/recitation-sessions');
  const s = mine.data.sessions.filter((x) => x.id === body.id);
  assert.equal(s.length, 1);
  assert.equal(s[0].counts.memory, 45);
  assert.deepEqual(s[0].wordIssues, [{word:'67:1:8',kind:'wrong_word'}]);
  assert.deepEqual(s[0].approximateWords, ['67:2:1']);
  assert.deepEqual(s[0].missedWords, ['67:1:8']); // Ungültiges verworfen
  assert.equal(s[0].audio, undefined); // Nur erlaubte Felder
  // Lehrkraft der Klasse: je Schüler und je Klasse
  assert.ok((await teacher('GET', '/recitation-sessions?studentId=user_yusuf')).data.sessions.some((x) => x.id === body.id));
  assert.ok((await teacher('GET', '/recitation-sessions?classId=class_3')).data.sessions.some((x) => x.id === body.id));
  // Mitschüler und Eltern: kein Zugriff auf fremde Übungen
  assert.equal((await other('GET', '/recitation-sessions?studentId=user_yusuf')).status, 403);
  assert.equal((await parent('GET', '/recitation-sessions?classId=class_3')).status, 403);
  assert.ok(!(await other('GET', '/recitation-sessions')).data.sessions.some((x) => x.id === body.id));
  // Fremde Übung überschreiben/löschen geht nicht
  assert.equal((await other('POST', '/recitation-sessions', body)).status, 403);
  assert.equal((await other('DELETE', `/recitation-sessions/${body.id}`)).status, 404);
  // Ungültige Daten
  assert.equal((await student('POST', '/recitation-sessions', { ...body, id: 'x' })).status, 400);
  assert.equal((await student('POST', '/recitation-sessions', { ...body, endedAt: '2026-10-19T00:00:00.000Z' })).status, 400);
  // Eigene Übung löschen
  assert.equal((await student('DELETE', `/recitation-sessions/${body.id}`)).status, 200);
});

test('Qur\'an: farbige Lesezeichen und Markierungen (je Person, gültige Farben/Ayat)', async () => {
  const student = await loginAs('schueler@dbz.de');
  const other = await loginAs('sprecher@dbz.de');
  // Lesezeichen mit Farbe, Farbe ändern, gleiche Farbe = entfernen
  assert.equal((await student('POST', '/quran/bookmarks', { surah: 67, ayah: 1, color: 'blue' })).status, 200);
  let me = (await student('GET', '/quran/me')).data;
  assert.equal(me.bookmarks.find((b) => b.surah === 67 && b.ayah === 1).color, 'blue');
  await student('POST', '/quran/bookmarks', { surah: 67, ayah: 1, color: 'red' });
  me = (await student('GET', '/quran/me')).data;
  assert.equal(me.bookmarks.filter((b) => b.surah === 67 && b.ayah === 1).length, 1);
  assert.equal(me.bookmarks.find((b) => b.surah === 67 && b.ayah === 1).color, 'red');
  assert.equal((await student('POST', '/quran/bookmarks', { surah: 67, ayah: 1, color: 'red' })).data.removed, true);
  // Ungültige Farbe/Ayah
  assert.equal((await student('POST', '/quran/bookmarks', { surah: 67, ayah: 1, color: 'pink' })).status, 400);
  assert.equal((await student('POST', '/quran/highlights', { surah: 67, ayah: 31, color: 'yellow' })).status, 400); // Al-Mulk hat 30 Ayat
  // Markierung setzen, ändern, entfernen
  assert.equal((await student('POST', '/quran/highlights', { surah: 2, ayah: 255, color: 'yellow' })).status, 200);
  await student('POST', '/quran/highlights', { surah: 2, ayah: 255, color: 'green' });
  me = (await student('GET', '/quran/me')).data;
  assert.deepEqual(me.highlights.map((h) => [h.surah, h.ayah, h.color]), [[2, 255, 'green']]);
  assert.equal((await other('GET', '/quran/me')).data.highlights.length, 0, 'Markierungen sind persönlich');
  await student('POST', '/quran/highlights', { surah: 2, ayah: 255, color: null });
  assert.equal((await student('GET', '/quran/me')).data.highlights.length, 0);
});

test('Chat: Klasse in der Liste für Lehrkräfte, Rolle je Nachricht, Vorschau markiert nichts als gelesen', async () => {
  const student = await loginAs('schueler@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  const t = (await student('POST', '/threads', { recipientId: 'inbox:klasse', body: 'Frage zur Hausaufgabe' })).data.threadId;
  const row = (await teacher('GET', '/threads')).data.threads.find((x) => x.id === t);
  assert.ok(row.classNames?.length > 0, 'Klasse des Schülers steht dabei');
  assert.ok(row.unread > 0);
  assert.equal((await student('GET', '/threads')).data.threads.find((x) => x.id === t).classNames, undefined, 'Schüler sehen keine Klassenzuordnung');

  // Vorschau: Inhalt sichtbar, aber weiterhin ungelesen.
  const peek = (await teacher('GET', `/threads/${t}?peek=1`)).data.thread;
  const asked = peek.messages.find((m) => m.body === 'Frage zur Hausaufgabe');
  assert.ok(asked, 'Inhalt in der Vorschau');
  assert.equal(asked.senderRole, 'student');
  assert.ok((await teacher('GET', '/threads')).data.threads.find((x) => x.id === t).unread > 0, 'nach Vorschau noch ungelesen');

  await teacher('POST', `/threads/${t}/messages`, { body: 'Gern, schau ins Heft' });
  const full = (await student('GET', `/threads/${t}`)).data.thread;
  assert.equal(full.messages.at(-1).senderRole, 'staff');
  assert.equal((await teacher('GET', '/threads')).data.threads.find((x) => x.id === t).unread, 0, 'eigene Antwort: gelesen');
});

test('Mitteilungen: Überschrift = wer, darunter was – ohne „Neue Nachricht von“', async () => {
  const student = await loginAs('schueler@dbz.de');
  const teacher = await loginAs('lehrer@dbz.de');
  const t = (await student('POST', '/threads', { recipientId: 'inbox:klasse', body: 'Kurze Frage' })).data.threadId;
  await teacher('POST', `/threads/${t}/messages`, { body: 'Gern, frag ruhig' });
  const n = (await student('GET', '/notifications')).data.items.find((x) => x.type === 'message' && x.body === 'Gern, frag ruhig');
  assert.ok(n, 'Mitteilung zur Antwort');
  assert.doesNotMatch(n.title, /Neue Nachricht|from|von/);
  assert.ok(n.title.length > 0);
  const teacherNote = (await teacher('GET', '/notifications')).data.items.find((x) => x.type === 'message' && x.body === 'Kurze Frage');
  assert.ok(teacherNote && !/Neue Nachricht/.test(teacherNote.title), 'Lehrkraft sieht den Namen als Überschrift');
});
