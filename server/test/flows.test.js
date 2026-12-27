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
  assert.equal(row.dueSoon, true);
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
  await pupil('POST', '/push/apns/remove', { token });
  assert.equal(await state(teacher, token), true);
  assert.equal((await pupil('POST', '/push/test', { token })).status, 404);
  assert.equal((await teacher('POST', '/push/test', { token, endpoint: 'bad' })).status, 404);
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

test('Betriebsstatus nur für Super-Admin und Passwortlink über lokalen Testdienst', async () => {
  const { createServer } = await import('node:http');
  const admin = await user('admin');
  const pupil = await user('schueler');
  assert.equal((await pupil('GET', '/admin/services')).status, 403);
  let received;
  const local = createServer(async (req, res) => {
    let payload = '';
    for await (const chunk of req) payload += chunk;
    received = JSON.parse(payload);
    res.end('{}');
  });
  const config = ['EMAIL_API_URL', 'EMAIL_FROM', 'EMAIL_API_KEY', 'EXPOSE_RESET_LINK'];
  const old = config.map(k => process.env[k]);
  try {
    await new Promise(resolve => local.listen(0, '127.0.0.1', resolve));
    process.env.EMAIL_API_URL = 'http://127.0.0.1:' + local.address().port;
    process.env.EMAIL_FROM = 'test@example.org';
    process.env.EMAIL_API_KEY = 'synthetic';
    delete process.env.EXPOSE_RESET_LINK;
    const { data } = await admin('GET', '/admin/services');
    assert.equal(data.mail && data.sender, true);
    assert.ok(data.diagnostics.some(row => row.name === 'dashboard'));
    for (const row of data.diagnostics) assert.deepEqual(Object.keys(row).sort(), ['conflicts','count','errors','name','p95']);
    assert.deepEqual(Object.keys(data).sort(), ['apple','contact','diagnostics','mail','register','sender','uploads']);
    const email = 'mailtest@example.org';
    const created = await admin('POST', '/admin/users', { email, role: 'schueler', password: 'demo1234', classIds: ['class_3'], name: 'Mail Test' });
    assert.ok(created.data.user);
    const auth = client();
    const forgot = await auth('POST', '/auth/forgot-password', { email });
    assert.deepEqual(forgot.data, { ok: true });
    assert.equal(received.to, email);
    const token = received.text.match(/passwort-neu\?token=([\w-]+)/)[1];
    const change = () => auth('POST','/auth/reset-password', { token, newPassword: 'new-test-1234' });
    assert.equal((await change()).status, 200);
    assert.equal((await change()).status, 400);
    assert.equal((await auth('POST','/auth/login', { email, password: 'new-test-1234' })).status, 200);
  } finally {
    local.close();
    config.forEach((k,i) => { if (old[i] === undefined) delete process.env[k]; else process.env[k] = old[i]; });
  }
});

test('Familienwoche berücksichtigt individuelle Fristen, eingereichte und archivierte Aufgaben und weitere Kinder', async () => {
  const { db } = await import('../store.js');
  const [parent, pupil] = await Promise.all(['eltern','schueler'].map(user));
  const deadline = new Date();
  deadline.setDate(deadline.getDate()+1);
  deadline.setHours(16, 0, 0, 0);
  const dueAt = deadline.toISOString();
  const before = (await pupil('GET','/dashboard')).data.learning;
  const item = { id: 'my-week', classId:'class_3', title:'Einzelaufgabe', targetType:'students', targetStudentIds:['user_yusuf'], dueAt };
  db.all('assignments').push(
    {...item, dueAt:'2000-01-01T12:00:00Z'},
    {...item, id:'foreign', targetStudentIds:['user_amina'], title:'Privat Amina'},
    {...item, id:'old', archived:true, title:'Archiv'},
    {...item, id:'done', title:'Erledigt'});
  db.all('extensions').push({studentId:'user_yusuf', assignmentId:item.id, newDueAt:dueAt});
  db.all('submissions').push({studentId:'user_yusuf', assignmentId:'done', status:'submitted', submittedAt:new Date().toISOString()});
  const data = (await parent('GET','/dashboard')).data;
  assert.equal(data.children.length, 1);
  const [child] = data.children;
  assert.equal(child.weeks.length, 3);
  assert.ok(child.reminders.tomorrow > 0);
  const tasks = child.weeks.flatMap(w => w.assignments);
  assert.equal(tasks.find(x => x.id === 'my-week').dueAt, dueAt);
  assert.equal(tasks.find(x => x.id === 'done').studentStatus,'submitted');
  assert.ok(!tasks.some(a => ['old','foreign'].includes(a.id)));
  const home = (await pupil('GET','/dashboard')).data;
  assert.deepEqual(home.reminders, child.reminders);
  assert.deepEqual(home.learning, { ...before, total: before.total + 2 });
  assert.equal(data.learning, undefined);
  assert.equal(home.nextLesson?.type, 'lesson');
  assert.ok(!home.openAssignments.some(a => ['done','old','foreign'].includes(a.id)));
  assert.ok(!home.upcoming.some(a => ['Privat Amina','Archiv','Erledigt'].includes(a.title)));
  assert.ok(!home.children);
});

test('Wochenwechsel mit Zeitumstellung, Wiederabgabe und bereits gemeldeten Fehlzeiten', async () => {
  const { learningWeek, workFor } = await import('../learningWeek.js');
  const dueAt = '2026-03-29T22:15:00Z';
  const work = workFor({id:'s'}, [{id:'a',dueAt}], [{studentId:'s',assignmentId:'a',status:'revision_required'}], [], Date.parse('2026-03-29T10:00:00Z'));
  const missed = day => ({ day, classId:'c', status:'unexcused' });
  const result = learningWeek(work, ['2026-03-20','2026-03-27','2026-03-28'].map(missed),
    [{classId:'c',sessionDate:'2026-03-27',status:'pending',requestType:'absent'}], '2026-03-29');
  assert.equal(result.weeks[1].attendance.unexcused, 2);
  assert.equal(result.weeks[2].from, '2026-03-30');
  assert.equal(result.weeks[2].assignments[0].studentStatus, 'revision_required');
  assert.deepEqual(result.reminders, {today:0,tomorrow:1,absences:['2026-03-28']});
});

test('Datenkopie verlangt Passwort und enthält nur die eigene Rolle ohne Schlüssel oder fremde Inhalte', async () => {
  const pupil = await user('schueler');
  assert.equal((await pupil('POST','/me/export',{ password:'falsch' })).status,400);
  const {data} = await pupil('POST','/me/export',{password:'demo1234', userId:'user_amina'});
  assert.equal(data.account.email, 'schueler@dbz.de');
  assert.ok(Array.isArray(data.submissions));
  assert.doesNotMatch(JSON.stringify(data), /Amina|password|token|familyCode|userId|sessionId|emailDigest|\.mp3|note"/i);
});

test('Schülerimport ist Super-Admin vorbehalten, atomar und lässt nur Schüler ohne Startpasswort anlegen', async () => {
  const [admin, lead] = await Promise.all(['admin','leitung'].map(user));
  const rows = [{name:'Erste Person',email:'one@example.org',role:'leitung',password:'demo1234'},{name:'Zweite Person',email:'two@example.org'}];
  const submit = (as, list, classId='class_3') => as('POST','/admin/student-import',{rows:list, classId});
  assert.equal((await submit(lead, rows)).status,403);
  assert.equal((await submit(admin, rows, 'fremd')).status,400);
  assert.equal((await submit(admin, [...rows,{...rows[1],email:'ONE@example.org'}])).status,409);
  assert.equal((await submit(admin, [...rows, {name:'=A2', email:'x@example.org'}])).status,400);
  assert.equal((await submit(admin, rows)).data.count,2);
  assert.equal((await submit(admin, rows)).status,409);
  const person = (await admin('GET','/admin/users')).data.users.find(u => u.email === rows[0].email);
  assert.equal(person.role,'schueler');
  assert.deepEqual(person.classIds,['class_3']);
  assert.equal((await client()('POST','/auth/login',rows[0])).status,401);
  assert.equal((await admin('POST','/admin/users/'+person.id+'/reset-password',{newPassword:'Einzeln-Test-1234'})).status,200);
  assert.equal((await client()('POST','/auth/login',{email:rows[0].email,password:'Einzeln-Test-1234'})).status,200);
});

test('Auch ältere ungelesene Mitteilungen werden im Filter gefunden', async () => {
  const { db } = await import('../store.js');
  const pupil = await user('schueler');
  const notifications = db.all('notifications');
  for(let n=0;n<205;n++) notifications.push({id:'older'+n, userId:'user_yusuf', title:'Mitteilung', read:n!==0, createdAt:new Date(100000+n).toISOString()});
  const {data} = await pupil('GET','/notifications?unread=1');
  assert.ok(data.items.every(n => !n.read && n.userId === 'user_yusuf'));
  assert.ok(data.items.some(n => n.id==='older0'));
  assert.equal(data.total, data.unread);
});

test('Familie mit fünf Kindern trennt Rückmeldung, Freigabe und Lesestatus pro Kind', async () => {
  const { db } = await import('../store.js');
  const [teacher, parent, yusuf, amina] = await Promise.all(['lehrer', 'eltern', 'schueler', 'amina'].map(user));
  const family = db.all('users').find(u => u.id === 'user_eltern');
  const original = family.childIds;
  const siblings = ['kind3', 'kind4', 'kind5'].map(id => ({
    id, name: id, role: 'schueler', status: 'active', classIds: ['class_3'],
  }));
  db.all('users').push(...siblings);
  family.childIds = ['user_yusuf', 'user_amina', ...siblings.map(s => s.id)];
  try {
    const { assignment: task } = (await teacher('POST', '/assignments', {
      title: 'Gemeinsame Übung', classId: 'class_3', type: 'text',
    })).data;
    const path = '/assignments/' + task.id;
    const submit = async who => (await who('POST', path + '/submit', { text: 'Persönliche Antwort' })).data.submission;
    const review = async (sub, fields) => {
      const r = await teacher('POST', '/submissions/' + sub.id + '/review', {
        revision: sub.revision ?? 0, outcome: 'revision', gradeLabel: 'Üben', ...fields,
      });
      assert.equal(r.status, 200);
      return r.data.revision;
    };
    const rows = async () => (await parent('GET', '/assignments')).data.assignments.filter(r => r.id === task.id);
    const notes = async () => (await parent('GET', '/notifications')).data.items.filter(n => n.refId === task.id);
    const a = await submit(amina), y = await submit(yusuf);
    await review(y, { feedbackText: 'Nur für Yusuf', shareWithParents: 'true' });
    const revision = await review(a, { feedbackText: 'Letzte Ayah wiederholen', shareWithParents: true });
    const list = await rows();
    assert.equal(list.length, 5);
    assert.ok(list.every(r => r.open && !r.dueSoon));
    assert.deepEqual(list.filter(r => r.feedbackText).map(r => [r.childName, r.feedbackText]), [['Amina', 'Letzte Ayah wiederholen']]);
    assert.ok(!JSON.stringify(list).includes('Persönliche Antwort'));
    assert.equal((await parent('GET', path)).status, 403);
    const inbox = await notes();
    assert.equal(inbox.length, 2);
    assert.ok(!JSON.stringify(inbox).includes('Letzte Ayah'));
    const route = '/aufgaben?kind=user_amina&aufgabe=' + task.id;
    assert.ok(inbox.some(n => n.deepLink === route));
    await parent('POST', '/notifications/read-route', { route: '/aufgaben' });
    assert.equal((await notes()).filter(n => n.read).length, 0);
    await parent('POST', '/notifications/read-route', { route });
    assert.deepEqual((await notes()).filter(n => !n.read).map(n => n.groupId), ['user_yusuf']);
    family.childIds = family.childIds.filter(id => id !== 'user_amina');
    assert.equal((await notes()).length, 1);
    assert.ok(!(await rows()).some(r => r.childId === 'user_amina'));
    family.childIds.push('user_amina');
    await review({ ...a, revision }, { feedbackText: 'Nun privat' });
    assert.ok((await rows()).every(r => !r.feedbackText));
    const retry = await submit(amina);
    assert.equal((await rows()).find(r => r.childId === 'user_amina').gradeLabel, null);
    assert.equal((await notes()).length, 1);
    await review(retry, { outcome: 'passed', feedbackText: 'Geschafft' });
    assert.equal((await rows()).find(r => r.childId === 'user_amina').studentStatus, 'passed');
    assert.equal((await notes()).length, 2);
  } finally {
    family.childIds = original;
    for (const student of siblings) db.all('users').splice(db.all('users').indexOf(student), 1);
  }
});

test('Archivierte Fristen verschwinden für Familie, Schüler und Kalender bis zur Wiederherstellung', async () => {
  const [teacher, parent, student] = await Promise.all(['lehrer', 'eltern', 'schueler'].map(user));
  const day = schoolDay(new Date(Date.now() + 86400000));
  const title = 'Archivprobe';
  const { assignment: a } = (await teacher('POST', '/assignments', {
    classId: 'class_3', title, dueAt: day + 'T13:00:00Z',
  })).data;
  const token = (await parent('GET', '/me/calendar-token')).data;
  for (const action of ['archive', 'unarchive']) {
    await teacher('POST', '/assignments/bulk', { action, ids: [a.id] });
    const visible = action === 'unarchive';
    for (const who of [parent, student]) {
      assert.equal((await who('GET', '/assignments')).data.assignments.some(x => x.id === a.id), visible);
      assert.equal((await who('GET', '/calendar?from=' + day + '&to=' + day)).data.events.some(e => e.title.includes(title)), visible);
    }
    const profile = (await parent('GET', '/students/user_yusuf/profile')).data;
    assert.equal(profile.assignments.some(x => x.id === a.id), visible);
    const ics = await (await fetch(base + new URL(token.url).pathname)).text();
    assert.equal(ics.includes(title), visible);
    if (!visible) assert.equal((await student('POST', '/assignments/' + a.id + '/submit', { text: 'Kein Nachtrag' })).status, 409);
  }
});
