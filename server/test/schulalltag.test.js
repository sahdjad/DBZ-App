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
    db.all('classes').push({ id, name: id, active: true, kind: id === 'kurs' ? 'extra' : 'regular', createdAt });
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
