import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-flows-'));
process.env.DBZ_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';

let server;
let base;

before(async () => {
  const { seed } = await import('../seed.js');
  const { createApp } = await import('../app.js');
  await seed();
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

function client() {
  let cookie = '';
  return async (method, p, body) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + '/api' + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    return { status: res.status, data };
  };
}
async function loginAs(email) {
  const c = client();
  const r = await c('POST', '/auth/login', { email, password: 'demo1234' });
  assert.equal(r.status, 200, `Login ${email}`);
  return c;
}

const user = (name) => loginAs(name + '@dbz.de');
const schoolDay = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

test('Ein Antrag je Tag und Kind, richtige Empfänger und genau eine Entscheidung', async () => {
  const [student, parent, teacher, second] = await Promise.all(['schueler', 'eltern', 'lehrer', 'lehrer'].map(user));
  const body = { requestType: 'absent', comment: 'لن يستطيع ابني الحضور اليوم بسبب المرض الشديد' };
  const path = '/absence-requests';
  const create = await student('POST', path, body);
  assert.equal(create.status, 200);
  const item = create.data.request;
  assert.equal(item.studentName, 'Yusuf');
  assert.equal((await parent('POST', path, { ...body, studentId: item.studentId, sessionDate: schoolDay() })).status, 409);
  assert.equal((await student('POST', path, body)).status, 409);
  const url = path + '/' + item.id;
  assert.equal((await teacher('POST', url + '/decide', { decision: 'needs_info' })).status, 200);
  assert.equal((await teacher('POST', url + '/comments', { body: 'Private Rückfrage' })).status, 200);
  const reply = await parent('POST', url + '/comments', { body: 'Privater Grund' });
  assert.equal(reply.data.request.status, 'pending');
  const notes = async (as) => (await as('GET', '/notifications')).data.items;
  const note = (await notes(teacher)).find((n) => n.title === 'Antwort auf Rückfrage');
  assert.equal(note.deepLink, '/entschuldigungen?antrag=' + item.id);
  assert.doesNotMatch(note.body, /Privater Grund/);
  assert.equal((await second('POST', url + '/decide', { decision: 'reject', revision: 0 })).status, 409);
  const revision = reply.data.request.revision;
  assert.equal((await teacher('POST', url + '/decide', { decision: 'approve', revision })).status, 200);
  assert.equal((await second('POST', url + '/decide', { decision: 'reject', revision })).status, 409);
  for (const as of [parent, student]) {
    const feedback = (await notes(as)).filter((n) => n.type === 'absence_decided');
    assert.equal(feedback.length, 3);
    assert.ok(feedback.every((n) => n.deepLink === '/abwesenheit' && !n.body.includes('Private Rückfrage')));
    assert.equal((await as('GET', path)).data.requests.find((r) => r.id === item.id).status, 'approved');
  }
});

test('Nicht abgegebener Versuch bleibt auch nach leerer oder ungültiger Abgabe offen', async () => {
  const s = await user('schueler');
  const exam = '/exams/exam_demo';
  const start = await s('POST', exam + '/attempt');
  for (const answers of [[], [{ questionId: 'q0', selected: ['unknown'] }], [{ questionId: 'q2', text: '   ' }]]) {
    assert.equal((await s('POST', exam + '/submit', { answers })).status, 400);
  }
  assert.deepEqual((await s('POST', exam + '/attempt')).data, start.data);
  assert.equal(start.data.attempt.status, 'in_progress');
  assert.equal((await s('POST', exam + '/submit', { answers: [{ questionId: 'q0', selected: ['o0_1'] }] })).status, 200);
});

test('Korrektur bleibt an die gelesene Abgabe gebunden, Nachtrag erhält Hifz und Nullwerte', async () => {
  const [s, t] = await Promise.all(['schueler', 'lehrer'].map(user));
  const a = (await t('POST', '/assignments', { classId: 'class_3', title: 'Versionen', type: 'text' })).data.assignment;
  const path = '/assignments/' + a.id;
  const sub = (await s('POST', path + '/submit', { text: 'A' })).data.submission;
  const rev = (data) => t('POST', '/submissions/' + sub.id + '/review', { outcome: 'passed', ...data });
  assert.equal((await s('POST', path + '/submit', { text: 'B' })).status, 200);
  assert.equal((await rev({ revision: 0 })).status, 409);
  const queue = (await t('GET', '/review-queue')).data.submissions.find((q) => q.id === sub.id);
  assert.equal(queue.text, 'B');
  const result = await rev({ revision: queue.revision, memorization: 85, errorCount: 0, pronunciation: 0 });
  assert.equal(result.status, 200);
  assert.equal((await rev({ revision: result.data.revision, feedbackText: 'Nachtrag', outcome: 'revision' })).status, 200);
  const { review } = (await s('GET', path)).data;
  assert.equal(review.feedbackText, 'Nachtrag');
  assert.equal(review.memorization, 85);
  assert.equal(review.errorCount, 0);
  assert.equal(review.pronunciation, 0);
  assert.equal((await s('POST', path + '/submit', { text: 'C' })).status, 200);
  assert.equal((await s('GET', path)).data.review, null);
});

test('Erst die neu eingereichte und geprüfte Protokollfassung erreicht die Klasse', async () => {
  const [rep, t, s] = await Promise.all(['sprecher', 'lehrer', 'amina'].map(user));
  const write = (topics, submit, old) => rep('POST', '/classes/class_3/protocols', {
    date: schoolDay(), submit, content: { topics }, protocolId: old?.id, revision: old?.revision ?? 0,
  });
  const a = (await write('Version A', true)).data.protocol;
  const approve = (revision) => t('POST', '/protocols/' + a.id + '/approve', { decision: 'approve', revision });
  const draft = (await write('Privat', false, a)).data.protocol;
  assert.equal(draft.status, 'draft');
  assert.equal((await approve(draft.revision)).status, 409);
  const b = (await write('Version B', true, draft)).data.protocol;
  assert.equal((await approve(0)).status, 409);
  const visible = async () => (await s('GET', '/protocols')).data.protocols.find((p) => p.id === a.id);
  assert.equal(await visible(), undefined);
  assert.equal((await approve(b.revision)).status, 200);
  assert.equal((await visible()).content.topics, 'Version B');
});

test('Frist um 00:15 Berliner Zeit bleibt in Kalender, Startseite und iCal am selben Tag', async () => {
  const [teacher, student, parent] = await Promise.all(['lehrer', 'schueler', 'eltern'].map(user));
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = schoolDay(tomorrow);
  const dueAt = new Date(day + 'T00:15:00').toISOString();
  const task = { classId: 'class_3', title: 'Mitternacht', type: 'text', dueAt };
  const { assignment } = (await teacher('POST', '/assignments', task)).data;
  const row = (await parent('GET', '/assignments')).data.assignments.find((a) => a.id === assignment.id);
  assert.equal(row.childName, 'Yusuf');
  assert.equal(row.readOnly, true);
  assert.equal((await parent('GET', '/assignments/' + row.id)).status, 403);
  const events = (await student('GET', '/calendar?from=' + day + '&to=' + day)).data.events;
  for (const list of [events, (await student('GET', '/dashboard')).data.upcoming]) {
    const d = list.find((e) => e.title === task.title);
    assert.equal(d.date, day);
    assert.equal(d.time, '00:15');
  }
  const token = (await student('GET', '/me/calendar-token')).data;
  const ics = await (await fetch(base + new URL(token.url).pathname)).text();
  const block = ics.split('BEGIN:VEVENT').find((e) => e.includes('Mitternacht'));
  assert.ok(block.includes('DTSTART;VALUE=DATE:' + day.replaceAll('-', '')));
  assert.ok(block.includes('00:15'));
});

test('Anstehend respektiert die Sichtbarkeit bestätigter Termine', async () => {
  const [s, t, rep, other] = await Promise.all(['schueler', 'lehrer', 'sprecher', 'amina'].map(user));
  const event = { date: schoolDay(), allDay: true, category: 'other' };
  const shared = { ...event, scope: 'class', classId: 'class_3' };
  assert.equal((await s('POST', '/events', { ...event, title: 'Privat' })).status, 200);
  assert.equal((await t('POST', '/events', { ...shared, title: 'Klassenfest' })).status, 200);
  assert.equal((await rep('POST', '/events', { ...shared, title: 'Vorschlag' })).status, 200);
  const titles = async (as) => (await as('GET', '/dashboard')).data.upcoming.map((e) => e.title);
  assert.ok((await titles(s)).includes('Privat'));
  assert.ok((await titles(other)).includes('Klassenfest'));
  assert.ok(!(await titles(other)).includes('Privat'));
  assert.ok(!(await titles(t)).includes('Vorschlag'));
});

test('Zeitgrenzen von Kursen, Überschneidungen und Freigabehinweis', async () => {
  const [admin, lead] = await Promise.all(['admin', 'leitung'].map(user));
  const create = (startTime, endTime) => admin('POST', '/admin/classes', { name: 'Kurs', kind: 'extra', weekday: 6, startTime, endTime });
  for (const pair of [['16:00', '13:00'], ['17:00', '17:00'], ['20:00', '25:01']]) assert.equal((await create(...pair)).status, 400);
  for (const [time, n] of [['14:30', 1], ['18:00', 0]]) {
    const course = (await create(time, '19:00')).data.class;
    const { available } = (await admin('GET', '/classes/' + course.id + '/members')).data;
    assert.equal(available.find((m) => m.name === 'Yusuf').conflicts.length, n);
  }
  const pending = () => lead('GET', '/admin/pending-registrations');
  assert.equal((await pending()).data.needsApproval, false);
  assert.equal((await admin('PATCH', '/org', { leitungNeedsApproval: true })).status, 200);
  assert.equal((await pending()).data.needsApproval, true);
});

test('Schreibaufgaben gehen zur Klassenleitung und werden als Erledigung bestätigt', async () => {
  const [admin, teacher, student, rep] = await Promise.all(['admin', 'lehrer', 'schueler', 'sprecher'].map(user));
  const created = await admin('POST', '/admin/users', {
    name: 'Testvertretung', email: 'ersatz@dbz.de', role: 'vertretung', classIds: ['class_3'], password: 'demo1234',
  });
  assert.equal(created.status, 200);
  const substitute = await user('ersatz');
  const pages = { classId: 'class_3', studentId: 'user_yusuf', type: 'pages', amount: 1, reason: 'Wiederholung' };
  const proposal = await rep('POST', '/penalties', pages);
  assert.equal(proposal.status, 200);
  const penalty = (await teacher('POST', '/penalties', pages)).data.penalty;
  const path = '/penalties/' + penalty.id;
  assert.equal((await student('POST', path + '/request-payment', {})).status, 200);
  const messages = async (c) => (await c('GET', '/notifications')).data.items;
  assert.ok(!(await messages(substitute)).some((n) => ['penalty_pending', 'penalty_payment_request'].includes(n.type)));
  assert.ok((await messages(teacher)).some((n) => n.title === 'Erledigung zu bestätigen'));
  assert.equal((await teacher('POST', path + '/confirm-payment', {})).status, 200);
  assert.ok((await messages(student)).some((n) => n.title === 'Erledigung bestätigt'));
});

test('Die Push-Anzeige unterscheidet zwei Geräte und getrennte Familienkonten', async () => {
  const teacher = await user('lehrer');
  const pupil = await user('schueler');
  const token = 'b'.repeat(64);
  const state = (c, value) => c('POST', '/push/device-status', { token: value }).then((r) => r.data.subscribed);
  assert.equal((await teacher('POST', '/push/apns', { token })).status, 200);
  assert.equal(await state(teacher, token.toUpperCase()), true);
  assert.equal(await state(teacher, 'c'.repeat(64)), false);
  assert.equal(await state(pupil, token), false);
  assert.equal((await teacher('POST', '/push/apns/remove', { token })).status, 200);
  assert.equal(await state(teacher, token), false);
});

test('Gleichzeitige Passwortprüfungen bleiben ihren Anfragen zugeordnet', async () => {
  const { verifyPassword, hashPassword } = await import('../auth.js');
  const labels = ['Schule Test Eins', 'Schule Test Zwei'];
  const hashes = await Promise.all(labels.map(hashPassword));
  assert.deepEqual(await Promise.all([
    verifyPassword(labels[0], hashes[0]), verifyPassword(labels[0], hashes[1]),
    verifyPassword(labels[1], hashes[1]), verifyPassword(null, hashes[1]),
  ]), [true, false, true, false]);
});

test('Gleichzeitige Sicherungen behalten den jeweiligen Stand. Unvollständige Kopien ersetzen keine echten Daten', async () => {
  const { backupNow, loadBackup, ensureDailyBackup } = await import('../backup.js');
  const { db } = await import('../store.js');
  const admin = await user('admin');
  const daily = await Promise.all([ensureDailyBackup(), ensureDailyBackup()]);
  assert.ok(daily.every((r) => r.ok && r.name === daily[0].name));
  const before = db.all('users').length;
  const first = backupNow('event', 'test');
  db.all('users').push({ id: 'temporary' });
  const second = backupNow('event', 'test');
  db.all('users').pop();
  const [a, b] = await Promise.all([first, second]);
  assert.ok(a.ok && b.ok);
  assert.notEqual(a.name, b.name);
  assert.equal((await loadBackup(a.name)).users.length, before);
  assert.equal((await loadBackup(b.name)).users.length, before + 1);
  const invalid = await loadBackup(a.name);
  invalid.assignments = null;
  const { gzipSync } = await import('node:zlib');
  fs.writeFileSync(path.join(TMP, 'backups', a.name), gzipSync(JSON.stringify(invalid)));
  const url = '/admin/backups/' + a.name;
  assert.equal((await admin('POST', url + '/verify')).data.ok, false);
  assert.equal((await admin('POST', url + '/restore', { confirm: 'WIEDERHERSTELLEN' })).status, 400);
  assert.equal(db.all('users').length, before);
  assert.ok(Array.isArray(db.all('assignments')));
});
