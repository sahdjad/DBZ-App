// Lokaler Schultag mit 100 Lernenden, 40 Familien, fünf Klassen und einem Zusatzkurs.
// Keine Produktivdaten, alle Konten und Dateien leben nur im Testverzeichnis.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-schultag-'));
Object.assign(process.env, {
  DBZ_DATA_DIR: tmp, JWT_SECRET: 'schultag-test', PUSH_DISABLED: '1', SUPABASE_URL: '', R2_BUCKET: '',
});
const range = n => Array.from({ length: n }, (_, i) => i);
const schoolDay = iso => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const future = days => new Date(Date.now() + days * 86400000).toISOString();
const cookies = new Map();
let server, base, db;

async function send(who, url, body, method = body === undefined ? 'GET' : 'POST', headers = {}) {
  const form = body instanceof FormData;
  const r = await fetch(base + url, {
    method, headers: { cookie: cookies.get(who) || '', ...(!form && body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: form ? body : JSON.stringify(body),
  });
  const cookie = r.headers.get('set-cookie');
  if (cookie) cookies.set(who, cookie.split(';')[0]);
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
  return { status: r.status, data };
}

async function ok(who, ...args) {
  const { status, data } = await send(who, ...args);
  assert.equal(status, 200, who + ' ' + args[0] + ' ' + (data.error || ''));
  return data;
}

before(async () => {
  const { createApp } = await import('../app.js');
  const { DEFAULT_ORG } = await import('../content.js');
  const { hashPassword } = await import('../auth.js');
  ({ db } = await import('../store.js'));
  db.insert('organizations', { ...DEFAULT_ORG });
  const passwordHash = await hashPassword('Test-Schultag');
  const createdAt = new Date().toISOString();
  const add = (id, role, classIds = [], extra = {}) => db.all('users').push({
    id, name: id, email: id + '@test.invalid', role, status: 'active', passwordHash,
    classIds, childIds: [], createdAt, consentAt: createdAt, ...extra,
  });
  add('leitung', 'leitung');
  add('verwaltung1', 'super_admin');
  add('verwaltung2', 'super_admin');
  for (const id of ['k0','k1','k2','k3','k4','kurs']) {
    db.all('classes').push({ id, name: id, active: true, weekday: new Date().getDay(), startTime: '12:00', endTime: '16:00', kind: id === 'kurs' ? 'extra' : 'regular', createdAt });
  }
  for (const i of range(10)) add('l' + i, 'klassenlehrer',
    ['k' + Math.floor(i / 2), ...(i === 9 ? ['kurs'] : [])], i === 8 ? { linkedAccountIds: ['e0'] } : {});
  add('hilfe', 'vertretung', ['k1'], { validUntil: schoolDay(future(1)) });
  add('ehemalig', 'vertretung', ['k1'], { validUntil: schoolDay(future(-2)) });
  for (const i of range(100)) add('s' + i, i % 20 ? 'schueler' : 'klassensprecher',
    ['k' + Math.floor(i / 20), ...(i % 10 === 1 ? ['kurs'] : [])]);
  for (const i of range(40)) add('e' + i, 'eltern', [], {
    childIds: range(100).filter(x => x % 40 === i).map(x => 's' + x),
    ...(i === 0 ? { roleOf: 'l8', linkedAccountIds: ['l8'], email: null } : {}),
  });
  db.commit();
  server = createApp().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  const people = db.all('users').filter(u => u.email);
  for (let i = 0; i < people.length; i += 10) {
    await Promise.all(people.slice(i, i + 10).map(({ id, email }) =>
      ok(id, '/auth/login', { email, password: 'Test-Schultag' })));
  }
});
after(() => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const task = async (n, fields = {}) => (await ok('l' + (2 * n), '/assignments', {
  classId: 'k' + n, title: 'Lesen', type: 'text', ...fields,
})).assignment;
const submit = async (who, a) => (await ok(who, '/assignments/' + a.id + '/submit', { text: 'Antwort ' + who })).submission;

test('Fünf Klassen mit gleichem Titel, 100 Abgaben und 40 Familien bleiben getrennt', async () => {
  const tasks = await Promise.all(range(5).map(i => task(i)));
  // Je ein Kind bei fünf verschiedenen Lehrkräften, alle Aufgaben heißen „Lesen“.
  const family = db.all('users').find(u => u.id === 'e4');
  const original = family.childIds;
  try {
    family.childIds = range(5).map(i => 's' + (i * 20 + 4));
    const { children } = await ok('e4', '/dashboard');
    const { assignments } = await ok('e4', '/assignments');
    assert.equal(children.length, 5);
    assert.equal(assignments.length, 5);
    for (const [i, id] of family.childIds.entries()) {
      assert.equal(children.find(c => c.id === id).openCount, 1);
      assert.equal(assignments.find(a => a.childId === id).id, tasks[i].id);
    }
  } finally { family.childIds = original; }
  for (let i = 0; i < 100; i += 20) {
    await Promise.all(range(20).map(async j => {
      const who = 's' + (i + j);
      const a = tasks[i / 20];
      assert.deepEqual((await ok(who, '/assignments')).assignments.map(x => x.id), [a.id]);
      await submit(who, a);
    }));
  }
  for (const i of range(10)) {
    const queue = (await ok('l' + i, '/review-queue')).submissions;
    assert.equal(queue.length, 20);
    assert.ok(queue.every(s => s.assignmentId === tasks[Math.floor(i / 2)].id));
  }
  for (const who of ['leitung', 'verwaltung1', 'verwaltung2']) assert.equal((await ok(who, '/review-queue')).submissions.length, 100);
  assert.equal((await ok('hilfe', '/review-queue')).submissions.length, 20);
  assert.equal((await send('hilfe', '/classes/k1/homework-rules', { rule: 'block' }, 'PATCH')).status, 403);
  assert.equal((await send('ehemalig', '/review-queue')).status, 403);
  assert.equal((await ok('l8', '/me/switch/e0', {})).user.role, 'eltern');
  assert.equal((await send('l8', '/review-queue')).status, 403);
  for (const i of range(40)) {
    const rows = (await ok(i ? 'e' + i : 'l8', '/assignments')).assignments;
    assert.deepEqual(rows.map(x => x.childId).sort(), range(100).filter(j => j % 40 === i).map(j => 's' + j).sort());
    assert.ok(rows.every(x => x.studentStatus === 'submitted' && !x.text));
  }
  assert.equal((await ok('l8', '/me/switch/l8', {})).user.role, 'klassenlehrer');
  assert.equal((await ok('l8', '/review-queue')).submissions.length, 20);
});

test('Zwei gleichzeitige Korrekturen und erneute Abgabe erst nach Rückgabe', async () => {
  const a = await task(0, { targetStudentIds: ['s2'] });
  const sub = await submit('s2', a);
  const review = '/submissions/' + sub.id + '/review';
  const results = await Promise.all(['l0','l1'].map(id => send(id, review, { outcome: 'passed', revision: 0, feedbackText: id })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const url = '/assignments/' + a.id;
  const graded = await ok('s2', url);
  assert.equal(graded.assignment.canSubmit, false);
  assert.equal((await send('s2', url + '/submit', { text: 'Alter Entwurf' })).status, 409);
  assert.equal((await ok('s2', url)).review.feedbackText, graded.review.feedbackText);
  await ok('l0', review, { outcome: 'revision', revision: 1 });
  assert.equal((await submit('s2', a)).status, 'submitted');
  assert.equal((await ok('s2', url)).review, null);
});

test('Abgelaufene Vertretung erhält keine neuen Abgabehinweise', async () => {
  const a = await task(1, { targetStudentIds: ['s23'] });
  await submit('s23', a);
  for (const who of ['hilfe', 'ehemalig']) {
    const notes = (await ok(who, '/notifications')).items;
    assert.equal(notes.some(n => n.type === 'submission_new' && n.title === 's23'), who === 'hilfe');
  }
});

test('Persönliche Frist verschiebt nur ein Kind in die nächste Woche und zählt in der Korrektur', async () => {
  const dueAt = future(-3), newDueAt = future(7);
  const a = await task(1, { dueAt, targetStudentIds: ['s21', 's22'] });
  await ok('l2', '/assignments/' + a.id + '/extend', { studentId: 's21', newDueAt });
  const sub = await submit('s21', a);
  const queue = (await ok('l2', '/review-queue')).submissions;
  assert.equal(queue.find(s => s.id === sub.id).assignmentDueAt, newDueAt);
  for (const day of [dueAt, newDueAt]) {
    const week = await ok('l2', '/homework-overview?classId=k1&week=' + schoolDay(day));
    const rows = week.students.filter(s => s.items.some(i => i.assignmentId === a.id));
    assert.deepEqual(rows.map(s => s.id), [day === dueAt ? 's22' : 's21']);
    assert.ok(week.weeks.some(w => w.start === week.weekStart && w.count > 0));
  }
});

test('Eine Verlängerung darf keine bestehende Frist verkürzen', async () => {
  const a = await task(1, { dueAt: future(1), targetStudentIds: ['s25'] });
  const url = '/assignments/' + a.id;
  const ext = date => send('l2', url + '/extend', { studentId: 's25', newDueAt: date });
  assert.equal((await ext('ungültig')).status, 400);
  assert.equal((await ext(future(2))).status, 200);
  assert.equal((await ext(future(1))).status, 400);
  const later = future(4);
  await ok('l2', url, { dueAt: later }, 'PATCH');
  assert.equal((await ok('s25', url)).assignment.dueAt, later);
  const family = (await ok('e25', '/assignments')).assignments;
  assert.equal(family.find(x => x.id === a.id).dueAt, later);
});

test('Stammklasse und Zusatzkurs haben eigene Tagesregeln und Hinweise', async () => {
  const who = 's31';
  const a = await task(1, { targetStudentIds: [who], title: 'Elefant' });
  await submit(who, a);
  await ok('l9', '/classes/kurs/homework-rules', { rule: 'block' }, 'PATCH');
  const course = async title => (await ok('l9', '/assignments', { classId: 'kurs', title, targetStudentIds: [who] })).assignment;
  const b = await course('Zusatz A');
  const c = await course('Zusatz B');
  assert.deepEqual((await ok(who, '/assignments/' + b.id)).assignment.otherWrittenToday, []);
  await submit(who, b);
  assert.equal((await send(who, '/assignments/' + c.id + '/submit', { text: 'Zweite Aufgabe' })).status, 400);
  const own = (await ok('l9', '/review-queue')).submissions.find(x => x.assignmentId === b.id);
  assert.deepEqual(own.sameDay, []);
  await ok('l9', '/assignments/bulk', { action: 'archive', ids: [b.id] });
  await submit(who, c);
});

test('Beim Klassenwechsel enden auch Einzelaufgaben und ihre Hinweise, alte Abgabe bleibt bei der Klasse', async () => {
  const a = await task(3, { targetStudentIds: ['s65'], dueAt: future(1) });
  const url = '/assignments/' + a.id;
  const sub = await submit('s65', a);
  await ok('leitung', '/admin/users/s65', { classIds: ['k4'] }, 'PATCH');
  assert.equal((await ok('s65', '/assignments')).assignments.some(x => x.id === a.id), false);
  assert.equal((await ok('e25', '/assignments')).assignments.some(x => x.id === a.id), false);
  assert.equal((await ok('s65', '/notifications')).items.some(x => x.refId === a.id), false);
  assert.equal((await send('s65', url + '/submit', { text: 'alt' })).status, 403);
  assert.equal((await send('l6', url + '/extend', { studentId: 's65', newDueAt: future(4) })).status, 400);
  const list = (await ok('l6', '/assignments')).assignments.find(x => x.id === a.id);
  assert.equal(list.targetCount, 0);
  assert.equal(list.submittedCount, 0);
  assert.equal((await send('l6', '/submissions/' + sub.id + '/review', { outcome: 'passed' })).status, 409);
  assert.ok(db.all('submissions').some(x => x.id === sub.id && x.classId === 'k3'));
  for (const id of ['l6','l8']) assert.ok(!(await ok(id, '/review-queue')).submissions.some(x => x.id === sub.id));
});

test('Rundbrief an 100 Schüler, Vorschau, 100 einzelne Antworten und Lesestände', async () => {
  const bc = (await ok('leitung', '/broadcasts', { target: 'all:students', expectedCount: 100, body: 'Schultermin' })).broadcast;
  const info = () => ok('leitung', '/broadcasts/' + bc.id);
  const list = (await info()).recipients;
  assert.equal(new Set(list.map(r => r.threadId)).size, 100);
  await ok(list[0].id, '/threads/' + list[0].threadId + '?peek=1');
  assert.equal((await info()).broadcast.read, 0);
  for (let i = 0; i < 100; i += 10) {
    await Promise.all(list.slice(i, i + 10).map(async r => {
      const url = '/threads/' + r.threadId;
      await ok(r.id, url);
      await ok(r.id, url + '/messages', { body: r.id, replyToBroadcast: bc.id });
      const { thread } = await ok(r.id, url + '?peek=1');
      assert.deepEqual(thread.messages.map(m => m.body), ['Schultermin', r.id]);
    }));
  }
  const done = (await info()).broadcast;
  assert.equal(done.read, 100);
  assert.equal(done.replies, 100);
  assert.equal((await ok('leitung', '/threads')).unread, 100);
});

test('Für mich gelöschter Verlauf trennt alte Anhänge und Reaktionen vom neuen Gespräch', async () => {
  const form = new FormData();
  form.set('recipientId', 's49');
  form.set('file', new Blob(['Testton'], { type: 'audio/mp4' }), 'Ton.m4a');
  const { threadId } = await ok('l4', '/threads', form);
  const url = '/threads/' + threadId;
  const m = (await ok('s49', url)).thread.messages.at(-1);
  assert.equal(m.file.kind, 'audio');
  const part = url + '/messages/' + m.id;
  const slice = await send('s49', part + '/file', undefined, 'GET', { Range: 'bytes=0-3' });
  assert.equal(slice.status, 206);
  assert.equal(slice.data.toString(), 'Test');
  await ok('l4', '/threads/bulk', { ids: [threadId], action: 'delete' });
  await ok('s49', url + '/messages', { body: 'Neuer Termin' });
  assert.deepEqual((await ok('l4', url)).thread.messages.map(x => x.body), ['Neuer Termin']);
  assert.equal((await send('l4', part + '/file')).status, 404);
  assert.equal((await send('l4', part + '/react', { emoji: '👍' })).status, 404);
  assert.equal((await send('l5', part + '/file')).status, 200);
  assert.equal((await send('s49', part + '/file')).status, 200);
});

test('Zurückgerufene Nachrichten nehmen keine nachträglichen Reaktionen an', async () => {
  const { threadId } = await ok('l4', '/threads', { recipientId: 's48', body: 'Vorläufig' });
  const url = '/threads/' + threadId;
  const m = (await ok('l4', url)).thread.messages.at(-1);
  const part = url + '/messages/' + m.id;
  await ok('l4', part + '/recall', {});
  assert.equal((await send('s48', part + '/react', { emoji: '👍' })).status, 404);
  assert.deepEqual((await ok('s48', url)).thread.messages.at(-1).reactions, {});
});


test('Abgabedatei bleibt bei Schüler und Korrekturteam, Eltern sehen den Status', async () => {
  const a = await task(3, { type: 'file', targetStudentIds: ['s62'] });
  const form = new FormData();
  form.set('files', new Blob(['Testdatei'], { type: 'application/pdf' }), 'Uebung.pdf');
  const { submission } = await ok('s62', '/assignments/' + a.id + '/submit', form);
  const url = '/submissions/' + submission.id + '/file/' + submission.files[0].id;
  for (const id of ['s62', 'l6', 'l7']) assert.equal((await send(id, url)).status, 200);
  assert.equal((await ok('e22', '/assignments')).assignments.find(x => x.id === a.id).studentStatus, 'submitted');
  assert.equal((await send('e22', url)).status, 403);
});

test('Dashboard und Korrekturliste zählen dieselben sichtbaren Abgaben', async () => {
  const a = await task(2, { targetStudentIds: ['s44'] });
  const sub = await submit('s44', a);
  await ok('l4', '/review-queue/hide', { ids: [sub.id] });
  const queue = (await ok('l4', '/review-queue')).submissions;
  assert.equal((await ok('l4', '/dashboard')).pending.reviews, queue.filter(s => s.status === 'submitted').length);
});

test('Wiederanmeldung überspringt eine inzwischen abgelaufene Zusatzrolle', async () => {
  const primary = db.all('users').find(u => u.id === 'l7');
  primary.linkedAccountIds = ['ehemalig'];
  primary.lastActiveAccountId = 'ehemalig';
  const { user } = await ok('l7', '/auth/login', { email: primary.email, password: 'Test-Schultag' });
  assert.equal(user.id, 'l7');
  assert.equal((await send('l7', '/me/switch/ehemalig', {})).status, 403);
});

test('Leitung und Verwaltung sehen Abgaben, die zugewiesene Lehrkraft entscheidet', async () => {
  const a = await task(1, { targetStudentIds: ['s24'], dueAt: future(1) });
  const sub = await submit('s24', a);
  const review = '/submissions/' + sub.id + '/review';
  for (const id of ['leitung', 'verwaltung1']) {
    assert.ok((await ok(id, '/review-queue')).submissions.some(x => x.id === sub.id));
    assert.equal((await send(id, review, { outcome: 'passed' })).status, 403);
    assert.equal((await send(id, '/assignments/' + a.id + '/extend', { studentId: 's24', newDueAt: future(3) })).status, 403);
  }
  assert.equal((await ok('hilfe', review, { outcome: 'passed' })).status, 'passed');
});

test('Entwurf aus einem zweiten Fenster überschreibt keine neuere Antwort', async () => {
  const a = await task(2, { targetStudentIds: ['s45'], dueAt: future(1) });
  const url = '/assignments/' + a.id;
  await submit('s45', a);
  const update = text => send('s45', url + '/submit', { text, revision: 0 });
  const replies = await Promise.all(['A','B'].map(update));
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  assert.equal((await ok('s45', url)).submission.text, replies.find(r => r.status === 200).data.submission.text);
});

test('Bei einer Aufgabe mit zwei Fristen zählt jede Person nur einmal pro Woche', async () => {
  const date = new Date(Date.now() + 3 * 86400000);
  date.setHours(11, 0, 0, 0);
  const a = await task(4, { targetStudentIds: ['s89','s90'], dueAt: date.toISOString() });
  const newDueAt = new Date(+date + 3600000).toISOString();
  await ok('l8', '/assignments/' + a.id + '/extend', { studentId: 's89', newDueAt });
  const ov = await ok('l8', '/homework-overview?classId=k4&week=' + schoolDay(date));
  assert.equal(ov.assignments.filter(x => x.id === a.id).length, 1);
  assert.ok(ov.assignments.find(x => x.id === a.id).multipleDeadlines);
  const items = ov.students.flatMap(s => s.items).filter(i => i.assignmentId === a.id);
  assert.deepEqual(items.map(i => i.dueAt).sort(), [date.toISOString(), newDueAt]);
});

test('Eine Einzelaufgabe zählt in der Wochenquote nur für die zwei gemeinten Schüler', async () => {
  const dueAt = future(36);
  const a = await task(3, { targetStudentIds: ['s67','s68'], dueAt });
  await submit('s67', a);
  const week = await ok('l6', '/homework-overview?classId=k3&week=' + schoolDay(dueAt));
  assert.equal(week.summary.studentsTotal, 2);
  assert.equal(week.summary.studentsComplete, 1);
  assert.equal(week.summary.expected, 2);
  assert.deepEqual(week.students.map(u => u.id), ['s67','s68']);
});

const today = () => schoolDay(new Date());
const sessionUrl = async (n, date = today()) =>
  '/sessions/' + (await ok('l' + (2 * n), '/classes/k' + n + '/days', { date })).session.id;
const notices = (userId, type) => db.all('notifications').filter(n => n.userId === userId && n.type === type).length;

test('Gemeinsamer Schultag ersetzt alle regulären Termine der Familie genau einmal', async () => {
  for (const days of [1, 7]) {
    const date = schoolDay(future(days));
    const { day } = await ok('leitung', '/school-days', { date, title: 'Schulversammlung', startTime: '10:30', endTime: '12:30' });
    for (const who of ['s1', 'e1', 'leitung', 'l9']) {
      const events = (await ok(who, '/calendar?from=' + date + '&to=' + date)).events.filter(e => e.type === 'lesson');
      assert.deepEqual(events.map(e => [e.title, e.time]), [['Schulversammlung', '10:30–12:30']]);
    }
    await ok('leitung', '/school-days/' + day.id, undefined, 'DELETE');
  }
});

test('Schul-QR mit 100 Lernenden und Doppelscan zählt nur die jeweilige Stammklasse', async () => {
  const pupil = db.all('users').find(u => u.id === 's1');
  pupil.classIds = ['kurs', 'k0'];
  const { day } = await ok('leitung', '/school-days', { date: today(), startTime: '00:00', endTime: '23:59' });
  try {
    const check = id => ok('s' + id, '/checkin', { token: day.code });
    const [first, second] = await Promise.all([check(1), check(1)]);
    for (let i = 0; i < 100; i += 20) await Promise.all(range(20).map(j => check(i + j)));
    assert.equal([first, second].filter(r => r.already).length, 1);
    assert.deepEqual([first.className, second.className], ['k0', 'k0']);
    const { classes } = await ok('leitung', '/school/today');
    for (const c of classes) {
      assert.equal(c.present + c.late, c.id === 'kurs' ? 0 : c.students);
      assert.equal(c.startTime, '00:00');
    }
    assert.equal(db.all('attendance').length, 100);
  } finally {
    pupil.classIds = ['k0','kurs'];
    await ok('leitung', '/school-days/' + day.id, undefined, 'DELETE');
  }
});

test('Anwesenheit lehnt Lehrkräfte und inaktive Konten ab, zwei Lehrkräfte korrigieren nicht gleichzeitig', async () => {
  const url = await sessionUrl(1, schoolDay(future(-2))) + '/attendance';
  const pupil = db.all('users').find(u => u.id === 's23');
  pupil.status = 'disabled';
  try {
    for (const studentId of ['l2', 'hilfe', 's23', 's82']) {
      assert.equal((await send('l2', url, { studentId, status: 'present' })).status, studentId === "l2" ? 403 : 400);
    }
    assert.ok(!(await ok('l2', url)).attendance.some(row => row.studentId === 's23'));
  } finally { pupil.status = 'active'; }
  const { version } = (await ok('l2', url)).attendance.find(r => r.studentId === 's22');
  const results = await Promise.all(['l2','l3'].map(who => send(who, url, { studentId: 's22', status: 'present', version })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
});

test('Manuelle Verspätungen und Korrekturen stimmen in Liste und Tagesübersicht überein', async () => {
  await ok('l4', '/classes/k2/settings', { unexcusedLateAfterMinutes: 15 }, 'PATCH');
  const url = await sessionUrl(2) + '/attendance';
  const row = async () => (await ok('l4', url)).attendance.find(r => r.studentId === 's49');
  for (const [status, minutesLate, expected] of [['late', 16, true], ['late', 15, false], ['late', 23, true], ['present', 0, false]]) {
    await ok('l4', url, { studentId: 's49', status, minutesLate, version: (await row()).version });
    assert.equal((await row()).lateUnexcused, expected);
    assert.equal((await ok('leitung', '/school/today')).classes.find(c => c.id === 'k2').lateUnexcused, Number(expected));
  }
});

test('Unterricht beenden schließt Fernöffnung und QR, bewusstes Wiederöffnen entfernt die Endzeit', async () => {
  const url = await sessionUrl(3);
  await ok('l6', url + '/checkin-open', {});
  await ok('l6', url + '/start', {});
  await ok('l6', url + '/qr', {});
  const { session } = await ok('l6', url + '/end', {});
  assert.equal(session.doorOpen, false);
  assert.equal(session.hasActiveQr, false);
  assert.equal(session.checkinOpenUntil, null);
  const reopened = (await ok('l6', url + '/checkin-open', {})).session;
  assert.equal(reopened.endedAt, null);
  assert.equal(reopened.doorOpen, true);
});

test('Bei einer Fernöffnung werden anwesende Schüler und doppelte Hinweise ausgelassen', async () => {
  const url = await sessionUrl(4);
  await ok('l8', url + '/attendance', { status: 'present', studentId: 's88' });
  if ((await ok('l8', url + '/attendance')).attendance.some(r => r.studentId === 's89' && r.status !== 'open')) await ok('l8', url + '/attendance/s89', undefined, 'DELETE');
  await Promise.all(['l8','l9'].map(who => ok(who, url + '/checkin-open', {})));
  assert.equal(notices('s88', 'checkin_open'), 0);
  assert.equal(notices('s89', 'checkin_open'), 1);
});

test('Vergangene Stunden sind korrigierbar, aber kein Live-Unterricht, ungültige Kalendertage sind gesperrt', async () => {
  const url = await sessionUrl(2, schoolDay(future(-3)));
  for (const action of ['start','checkin-open','end','qr']) assert.equal((await send('l4', url + '/' + action, {})).status, 409);
  const y = new Date().getFullYear();
  assert.equal((await send('l4', '/classes/k2/days', { date: (y - 1) + '-02-30' })).status, 400);
  assert.equal((await send('leitung', '/school-days', { date: (y + 1) + '-02-30', startTime: '08:00', endTime: '09:00' })).status, 400);
});

const period = async fields => (await ok('leitung', '/report-periods', { name: 'Halbjahr', ...fields })).period.id;
const report = async (studentId, periodId, teacher = 'l2') => (await ok(teacher, '/reports', { studentId, periodId })).report;

test('Zeugnisse und Leistungsstand gehören nur zur Stammklasse, auch bei mehreren Kursen', async () => {
  const periodId = await period();
  const r = await report('s21', periodId);
  const rows = (await ok('leitung', '/reports/overview?periodId=' + periodId)).rows;
  assert.deepEqual(rows.filter(x => x.studentId === 's21').map(x => x.classId), ['k1']);
  assert.equal((await send('l9', '/students/s21/standing')).status, 403);
  assert.equal((await send('l9', '/reports', { studentId: 's21', periodId })).status, 403);
  assert.equal((await send('l9', '/reports/' + r.id)).status, 403);
});

test('Vertretung kann Entwürfe schreiben, ein abgelehnter Freigabeversuch verändert nichts', async () => {
  const periodId = await period();
  const { id } = await report('s22', periodId);
  const url = '/reports/' + id;
  await ok('hilfe', url, { teacherComment: 'Entwurf' }, 'PATCH');
  assert.equal((await send('hilfe', url, { status: 'released', teacherComment: 'Anders', averageOverride: 5 }, 'PATCH')).status, 403);
  const { report: saved } = await ok('l2', url);
  assert.equal(saved.teacherComment, 'Entwurf');
  assert.equal(saved.averageOverride, null);
  const { report: released } = await ok('l2', url, { status: 'released' }, 'PATCH');
  assert.equal((await send('hilfe', url, { teacherComment: 'Neu' }, 'PATCH')).status, 403);
  await task(1, { targetStudentIds: ['s22'] });
  assert.deepEqual(await report('s22', periodId), released);
  assert.deepEqual((await ok('e22', url)).report, released);
  assert.equal((await send('e21', url)).status, 403);
  assert.equal((await send('l3', url, { teacherComment: 'Neu' }, 'PATCH')).status, 409);
  const { report: draft } = await ok('l2', url, { status: 'draft', revision: released.revision }, 'PATCH');
  assert.equal(draft.releasedAt, null);
  assert.equal((await send('s22', url)).status, 403);
});

test('Zeugnis lässt weder falsche Noten noch zeitgleiches Überschreiben zu', async () => {
  const r = await report('s23', await period());
  const url = '/reports/' + r.id;
  for (const body of [{ grades: [{ subject: 'quran', grade: 9 }] }, { averageOverride: 'abc' }]) {
    assert.equal((await send('l2', url, body, 'PATCH')).status, 400);
  }
  const writes = await Promise.all(['l2','l3'].map(who => send(who, url, { teacherComment: who, revision: r.revision }, 'PATCH')));
  assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
  assert.equal((await ok('l2', url)).report.teacherComment, writes.find(r => r.status === 200).data.report.teacherComment);
});

test('Beim Klassenwechsel bleiben Zeugnisse und frühere Fehlzeiten getrennt', async () => {
  const periodId = await period();
  await ok('l2', await sessionUrl(1, schoolDay(future(-1))) + '/attendance', { studentId: 's25', status: 'unexcused' });
  const old = await report('s25', periodId);
  await ok('l2', '/reports/' + old.id, { teacherComment: 'Frühere Klasse' }, 'PATCH');
  await ok('leitung', '/admin/users/s25', { classIds: ['k2'] }, 'PATCH');
  const next = await report('s25', periodId, 'l4');
  assert.notEqual(old.id, next.id);
  assert.equal(next.teacherComment, '');
  assert.equal(next.data.attendance.sessions, 0);
  assert.equal((await send('l4', '/reports/' + old.id)).status, 403);
  assert.equal((await send('l2', '/reports/' + old.id, { status: 'released' }, 'PATCH')).status, 409);
  assert.equal((await ok('l4', '/reports/overview?periodId=' + periodId)).rows.find(r => r.studentId === 's25').reportId, next.id);
});

test('Hausaufgabe ohne Frist zählt am Berliner Erstellungstag, abgegrenzte Periode gilt auch für Übersicht', async () => {
  const a = await task(1, { targetStudentIds: ['s27'] });
  db.all('assignments').find(x => x.id === a.id).createdAt = '2024-08-31T22:15:00Z';
  await submit('s27', a);
  const periodId = await period({ startsOn: '2024-09-01', endsOn: '2024-09-01' });
  assert.equal((await report('s27', periodId)).data.homework.submitted, 1);
  const empty = await period({ startsOn: '2019-01-10', endsOn: '2019-01-10' });
  const rows = (await ok('l2', '/reports/overview?periodId=' + empty)).rows;
  assert.equal(rows.find(r => r.studentId === 's27').suggestedGrade, null);
  assert.equal((await send('leitung', '/report-periods', { name: 'Test', startsOn: '2026-03-01', endsOn: '2026-02-01' })).status, 400);
});

test('Vergangene Schuljahre sind in Berichtslisten und Einzelansicht gleich behandelt', async () => {
  const { id } = await report('s24', await period());
  await ok('l2', '/reports/' + id, { status: 'released' }, 'PATCH');
  db.all('student_reports').find(r => r.id === id).createdAt = '2019-04-04T10:00:00Z';
  for (const who of ['s24','e24']) {
    assert.ok(!(await ok(who, '/reports')).reports.some(r => r.id === id));
    assert.equal((await send(who, '/reports/' + id)).status, 403);
  }
  await ok('l2', '/reports/' + id);
});

const paper = { classId: 'k1', title: 'Freitext', questions: ['Erstens', 'Zweitens'].map(prompt => ({ prompt, type: 'text', points: 3 })) };
const createExam = async (target, fields = {}) => {
  const { exam } = await ok('l2', '/exams', { ...paper, targetStudentIds: [target], ...fields });
  const url = '/exams/' + exam.id;
  await ok('l2', url + '/publish', {});
  return url;
};
const takeExam = async (who, url) => {
  const { attempt } = await ok(who, url + '/attempt', {});
  await ok(who, url + '/submit', { answers: [{ questionId: 'q0', text: 'Eins' }] });
  return '/attempts/' + attempt.id;
};

test('Eine falsche oder veraltete Prüfungszuweisung darf nie die ganze Klasse erreichen', async () => {
  for (const targetStudentIds of [['s82'], ['s22','s82'], 's22']) {
    assert.equal((await send('l2', '/exams', { ...paper, targetStudentIds })).status, 400);
  }
  const { exam } = await ok('l2', '/exams', { ...paper, targetStudentIds: ['s33'] });
  await ok('leitung', '/admin/users/s33', { classIds: ['k3'] }, 'PATCH');
  assert.equal((await send('l2', '/exams/' + exam.id + '/publish', {})).status, 409);
});

test('Entwurfspunkte bleiben für das Kind unsichtbar und zwei Korrekturen führen nur zu einer Freigabe', async () => {
  const url = await createExam('s28');
  await ok('l2', url + '/publish', {});
  assert.equal(notices('s28', 'exam_published'), 1);
  const grade = await takeExam('s28', url) + '/grade';
  await ok('l2', grade, { awarded: { q0: 2 }, revision: 0 });
  assert.equal((await ok('s28', url)).attempt.answers[0].awardedPoints, undefined);
  const saved = (await ok('l2', url + '/attempts')).attempts[0];
  assert.equal((await send('l3', grade, { awarded: { q0: 3 }, revision: 0 })).status, 409);
  const writes = await Promise.all(['l2','l3'].map(who => send(who, grade, { awarded: { q1: 0 }, release: true, revision: saved.revision })));
  assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
  assert.equal(notices('s28', 'exam_result'), 1);
  assert.equal((await ok('s28', url)).attempt.total, 2);
  assert.equal((await ok('e28', '/exams')).exams.find(x => x.id === url.split('/').pop()).result.total, 2);
});

test('Offene Freitexte, fehlende Abgabe und ungültige Punkte sind keine Freigabe', async () => {
  const url = await createExam('s29');
  const { attempt } = await ok('s29', url + '/attempt', {});
  const grade = '/attempts/' + attempt.id + '/grade';
  assert.equal((await send('l2', grade, { release: true })).status, 409);
  await takeExam('s29', url);
  for (const awarded of [{ q0: 2 }, { q0: 2, q1: '' }, { q0: 4, q1: 0 }, { q0: '1abc', q1: 0 }]) {
    assert.equal((await send('l2', grade, { awarded, release: true })).status, 400);
  }
  assert.equal((await send('l2', '/attempts/' + attempt.id + '/return', { points: 2, maxPoints: 3 })).status, 400);
  assert.equal((await ok('l2', url + '/attempts')).attempts[0].answers[0].awardedPoints, undefined);
  assert.equal(notices('s29', 'exam_result'), 0);
});

test('Dateiprüfung akzeptiert keine unmöglichen Punktzahlen und sperrt Änderungen nach Rückgabe', async () => {
  const url = await createExam('s30', { questions: [] });
  const files = new FormData();
  files.append('files', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'Abgabe.pdf');
  await ok('s30', url + '/response', files);
  const att = (await ok('l2', url + '/attempts')).attempts[0];
  const back = '/attempts/' + att.id + '/return';
  for (const points of ['abc', -1, 11]) assert.equal((await send('l2', back, { points, maxPoints: 10 })).status, 400);
  await ok('l2', back, { points: 0, maxPoints: 10 });
  assert.equal((await send('l2', back, { points: 8, maxPoints: 10 })).status, 409);
  assert.equal((await send('s30', url + '/response', files)).status, 409);
  assert.equal((await ok('s30', url)).attempt.percent, 0);
});

test('Bei einer Prüfung mit Anhang bleibt das Hochladen getrennt von der endgültigen Antwort', async () => {
  const url = await createExam('s34');
  await ok('s34', url + '/attempt', {});
  const files = new FormData();
  files.append('files', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'Antwort.pdf');
  await ok('s34', url + '/response', files);
  assert.equal((await ok('s34', url)).attempt.status, 'in_progress');
  assert.equal((await ok('l2', url + '/attempts')).attempts.length, 0);
  const grade = await takeExam('s34', url) + '/grade';
  const submitted = (await ok('l2', url + '/attempts')).attempts[0];
  assert.equal(submitted.responseFiles.length, 1);
  await ok('s34', url + '/response', files);
  assert.equal((await send('l2', grade, { awarded: { q0: 2, q1: 0 }, revision: submitted.revision, release: true })).status, 409);
  assert.equal((await ok('l2', url + '/attempts')).attempts[0].responseFiles.length, 2);
});

test('Dashboard und Kalenderabo zeigen denselben Sondertermin, nach Absage verschwindet er', async () => {
  const date = schoolDay(future(1));
  const { day } = await ok('leitung', '/school-days', { date, title: 'Gemeinsamer Ausflug', startTime: '10:30', endTime: '12:30' });
  const { url } = await ok('e1', '/me/calendar-token');
  const feed = async () => (await send('e1', new URL(url, base).pathname.replace(/^\/api/, ''))).data.toString();
  try {
    assert.equal((await feed()).split('Gemeinsamer Ausflug').length, 2);
    assert.ok(JSON.stringify(await ok('e1', '/dashboard')).includes('Gemeinsamer Ausflug'));
  } finally { await ok('leitung', '/school-days/' + day.id, undefined, 'DELETE'); }
  assert.ok(!(await feed()).includes('Gemeinsamer Ausflug'));
});

test('Ohne gewichtete Leistung gibt es keinen Notenvorschlag, auch bei vorhandenen Daten', async () => {
  const { computeStanding } = await import('../domain.js');
  const data = { exams: { count: 1, avgPercent: 100 } };
  const hidden = computeStanding(data, { exams: 0 });
  assert.equal(hidden.suggestedGrade, null);
  assert.equal(hidden.available, false);
  assert.equal(computeStanding(data, { exams: 0.1 }).suggestedGrade, null);
});

test('Hinweis zum Zeugnis verschwindet nach Rücknahme auch bei den Eltern', async () => {
  const { id } = await report('s26', await period());
  const url = '/reports/' + id;
  const seen = async () => (await ok('e26', '/notifications')).items.filter(n => n.type === 'report_released');
  await ok('l2', url, { status: 'released' }, 'PATCH');
  assert.equal((await seen()).length, 1);
  await ok('l2', url, { status: 'draft' }, 'PATCH');
  assert.equal((await seen()).length, 0);
  await ok('l2', url, { status: 'released' }, 'PATCH');
  assert.equal((await seen()).length, 1);
});

// Posteingang, Benachrichtigungen und Übergabe zwischen Klassenteams.
const person = id => db.all('users').find(u => u.id === id);
const threadRow = async (id, who) => (await ok(who, '/threads')).threads.find(t => t.id === id);
const hints = async (who, id) => (await ok(who, '/notifications')).items.filter(n => n.groupId === id);
const announce = async (who, classId, title = 'Unterrichtszeiten') =>
  (await ok(who, '/announcements', { title, body: 'Bitte morgen das Heft mitbringen.', audience: { type: 'class', classId } })).announcement;

test('Ein Rundbrief liest weder die Elternfrage noch die Mitteilung für die Lehrkraft', async () => {
  const who = 'l6';
  const chat = await ok('e24', '/threads', { recipientId: 'inbox:klasse:k3:s64', body: 'Wann ist der Elternabend?' });
  const row = () => threadRow(chat.threadId, who);
  const unread = (await row()).unread;
  assert.ok(unread > 0);
  const { broadcast } = await ok(who, '/broadcasts', { target: 'class:k3:parents', body: 'Der Schulausflug findet statt.' });
  assert.equal((await row()).unread, unread);
  assert.equal((await hints(who, chat.threadId))[0].read, false);
  assert.equal((await ok(who, '/broadcasts/' + broadcast.id)).broadcast.read, 0);
  await ok(who, '/threads/' + chat.threadId);
  assert.equal((await row()).unread, 0);
  assert.equal((await hints(who, chat.threadId))[0].read, true);
});

test('Lesebestätigungen bleiben beim Personal, eine Vorschau und Reaktion bestätigen keinen Empfang', async () => {
  for (const [family, extra] of [['s68', {}], ['e28', { childId: 's68' }]]) {
    const { threadId } = await ok('l6', '/threads', { recipientId: family, body: 'Rückmeldung zum Unterricht', ...extra });
    const url = '/threads/' + threadId;
    const view = async (who, peek = true) => (await ok(who, url + (peek ? '?peek=1' : ''))).thread;
    const preview = await view(family);
    assert.ok(!('lastSeenAt' in preview));
    assert.ok(preview.messages.every(m => !('read' in m)));
    await ok(family, url + '/messages/' + preview.messages.at(-1).id + '/react', { emoji: '👍' });
    assert.equal((await view('l6')).messages.at(-1).read.seen, false);
    await view(family, false);
    const read = (await view('l6')).messages.at(-1).read;
    assert.ok(read.seen && read.at);
    assert.ok(!('read' in (await ok(family, url + '/messages', { body: 'Danke' })).message));
    assert.equal((await view('l6')).messages.at(-1).read, null);
  }
});

test('Fünf Kinder, davon zwei in derselben Klasse, haben getrennte Antworten und eindeutig beschriftete Mitteilungen', async () => {
  const family = person('e35');
  const previous = family.childIds;
  family.childIds = ['s12', 's13', 's30', 's51', 's80'];
  try {
    const contacts = (await ok('e35', '/message-contacts')).contacts.filter(c => c.classId && c.classId !== 'kurs');
    assert.equal(contacts.length, 5);
    const threads = await Promise.all(contacts.map(async c => {
      const teacher = 'l' + (Number(c.classId.slice(1)) * 2);
      const { threadId } = await ok('e35', '/threads', { recipientId: c.id, body: 'Wann beginnt der Unterricht?' });
      const note = (await hints(teacher, threadId)).find(n => n.body === 'Wann beginnt der Unterricht?');
      assert.ok(note.title.includes(c.childName) && note.title.includes(c.className), note.title);
      await ok(teacher, '/threads/' + threadId + '/messages', { body: 'Antwort an ' + c.childName });
      return threadId;
    }));
    assert.equal(new Set(threads).size, 5);
    const rows = (await ok('e35', '/threads')).threads.filter(t => threads.includes(t.id));
    assert.equal(rows.length, 5);
    for (const t of rows) assert.equal(t.lastBody, 'Antwort an ' + t.classChat.childName);
    await ok('e35', '/threads/' + threads[0]);
    for (const id of threads) assert.equal((await threadRow(id, 'e35')).unread, id === threads[0] ? 0 : 1);
  } finally { family.childIds = previous; }
});

test('Für mich ausgeblendete Texte bleiben auch in Glocke und Startseite verborgen', async () => {
  const { threadId } = await ok('s63', '/threads', { recipientId: 'inbox:klasse', body: 'Vertrauliche Frage' });
  assert.ok((await hints('l6', threadId)).length);
  await ok('l6', '/threads/bulk', { ids: [threadId], action: 'delete' });
  assert.deepEqual(await hints('l6', threadId), []);
  assert.ok(!(await ok('l6', '/dashboard')).notifications.some(n => n.groupId === threadId));
  assert.ok((await hints('l7', threadId)).length);
  await ok('s63', '/threads/' + threadId + '/messages', { body: 'Neue Frage' });
  assert.deepEqual((await hints('l6', threadId)).map(n => n.body), ['Neue Frage']);
});

test('Inaktive Konten und abgelaufene Vertretungen werden bei einer Ankündigung nicht angeschrieben oder mitgezählt', async () => {
  const pupil = person('s27');
  const status = pupil.status;
  pupil.status = 'disabled';
  try {
    const a = await announce('l2', 'k1');
    const excluded = ['s27', 'e27', 'ehemalig'];
    const recipients = db.all('notifications').filter(n => n.refId === a.id).map(n => n.userId);
    assert.ok(recipients.includes('hilfe'));
    assert.deepEqual(recipients.filter(id => excluded.includes(id)), []);
    const { readers } = await ok('l2', '/announcements/' + a.id + '/readers');
    assert.equal(a.readStats.total, recipients.length);
    assert.deepEqual(readers.filter(r => excluded.includes(r.id)), []);
    assert.deepEqual(await hints('ehemalig', a.id), []);
  } finally { pupil.status = status; }
});

test('Nach dem letzten Kind in einer Klasse verschwinden Ankündigung und Hinweis, bei einem Geschwisterkind bleiben sie', async () => {
  const parent = person('e29');
  const old = parent.childIds;
  parent.childIds = ['s29', 's30', 's69'];
  try {
    const a = await announce('l2', 'k1', 'Nur für Klasse 1');
    const getBadge = async () => (await ok('e29', '/badges')).announcements;
    const count = await getBadge();
    parent.childIds = ['s30', 's69'];
    const items = await hints('e29', a.id);
    assert.equal(items.length, 1);
    parent.childIds = ['s69'];
    assert.equal((await send('e29', '/announcements/' + a.id + '/react', { emoji: '👍' })).status, 404);
    assert.deepEqual(await hints('e29', a.id), []);
    assert.ok((await getBadge()) < count);
    assert.equal((await send('e29', '/notifications/' + items[0].id + '/read', {})).status, 404);
    assert.ok(!(await ok('e29', '/dashboard')).notifications.some(n => n.refId === a.id));
  } finally { parent.childIds = old; }
});

test('Vertretung verliert mit der Klasse auch die eigene Ankündigung, Leserübersicht und offene Hinweise', async () => {
  const sub = person('hilfe');
  const old = sub.classIds;
  const mine = await announce('hilfe', 'k1');
  const other = await announce('l2', 'k1');
  const { request } = await ok('s24', '/absence-requests', { requestType: 'late', comment: 'Mein Bus kommt wegen einer Baustelle später an.', sessionDate: schoolDay(future(7)) });
  const related = async () => (await ok('hilfe', '/notifications')).items.filter(n => n.refId === other.id || n.deepLink?.includes(request.id));
  assert.equal((await related()).length, 2);
  try {
    sub.classIds = ['k3'];
    assert.deepEqual(await related(), []);
    assert.ok(!(await ok('hilfe', '/announcements')).announcements.some(a => a.id === mine.id));
    assert.equal((await send('hilfe', '/announcements/' + mine.id + '/readers')).status, 404);
    assert.equal((await send('hilfe', '/announcements/' + mine.id, undefined, 'DELETE')).status, 403);
    assert.equal((await send('l2', '/announcements/' + mine.id + '/readers')).status, 200);
  } finally { sub.classIds = old; }
});

test('Nach Ablauf der Vertretung sind keine früheren Klassenvorschauen in den Kontomitteilungen zu sehen', async () => {
  const sub = person('hilfe');
  const old = sub.validUntil;
  const a = await announce('l2', 'k1');
  assert.equal((await hints('hilfe', a.id)).length, 1);
  try {
    sub.validUntil = schoolDay(future(-2));
    assert.deepEqual(await hints('hilfe', a.id), []);
  } finally { sub.validUntil = old; }
});

test('Prüfungsabgabe bleibt im zuständigen Team und verschwindet nach dem Abzug der Vertretung', async () => {
  const sub = person('hilfe');
  const old = sub.classIds;
  const url = await createExam('s24', { title: 'Lesetest' });
  await takeExam('s24', url);
  const related = async who => (await ok(who, '/notifications')).items.filter(n =>
    n.type === 'exam_submitted' && n.body.includes('Lesetest'));
  assert.equal((await related('hilfe')).length, 1);
  try {
    sub.classIds = ['k2'];
    assert.deepEqual(await related('hilfe'), []);
    assert.equal((await related('l2')).length, 1);
    assert.deepEqual(await related('l4'), []);
  } finally { sub.classIds = old; }
});

test('Zwölf gleichnamige Anhänge parallel in der Klasse, Vorschau und Lehrerwechsel', async () => {
  const files = await Promise.all(range(12).map(async i => {
    const recipient = 's' + (42+i);
    const form = new FormData();
    form.set('recipientId', recipient);
    const data = Buffer.alloc(128*1024, i);
    data.write(i%2 ? 'RIFFxxxxWAVE' : '%PDF-1.4');
    form.set('file', new Blob([data], {type:i%2?'audio/wav':'application/pdf'}), i%2?'Aufgabe.wav':'Aufgabe.pdf');
    const {threadId} = await ok('l4', '/threads', form);
    const url='/threads/'+threadId;
    const message=(await ok(recipient,url)).thread.messages.at(-1);
    const file=url+'/messages/'+message.id+'/file';
    const result=await send(recipient,file);
    assert.equal(result.status,200);
    assert.deepEqual(result.data,data);
    assert.equal((await send('s79',file)).status,403);
    return file;
  }));
  assert.equal(new Set(files).size,12);
  const teacher=db.all('users').find(u=>u.id==='l4');
  const previous=teacher.classIds;
  try {
    teacher.classIds=['k0'];
    for(const file of files){
      assert.ok([403,404].includes((await send('l4',file)).status));
      assert.equal((await send('l5',file)).status,200);
    }
  } finally {teacher.classIds=previous;}
});
