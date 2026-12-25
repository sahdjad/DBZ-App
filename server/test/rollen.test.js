import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-rollen-'));
process.env.DBZ_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = '1';

let server;
let base;

before(async () => {
  const { seed } = await import('../seed.js');
  const { createApp } = await import('../app.js');
  await seed();
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  await createSchool();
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
    const res = await fetch(base + '/api' + p, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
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
  assert.equal(r.status, 200, `Login ${email}`);
  return c;
}

const user = (name) => loginAs(name + '@dbz.de');
const schoolDay = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

let db;
const logins = {};
async function createSchool() {
  ({ db } = await import('../store.js'));
  const users = db.all('users');
  const classes = db.all('classes');
  for (const [id, name, kind] of [
    ['c4', 'Klasse 4', 'regular'],
    ['course', 'Kurs', 'extra'],
    ['empty', 'Ohne Team', 'regular'],
  ]) {
    classes.push({ ...classes[0], id, name, kind });
  }
  function add(id, role, classIds, extra = {}) {
    users.push({
      id,
      role,
      classIds,
      status: 'active',
      childIds: [],
      name: id,
      email: id + '@dbz.de',
      passwordHash: users[0].passwordHash,
      createdAt: new Date().toISOString(),
      ...extra,
    });
  }
  add('co', 'klassenlehrer', ['class_3']);
  add('other', 'klassenlehrer', ['c4']);
  add('both', 'klassenlehrer', ['class_3', 'c4']);
  add('tutor', 'klassenlehrer', ['course']);
  add('sibling', 'schueler', ['c4']);
  add('multi', 'schueler', ['class_3', 'course']);
  add('family', 'eltern', [], { childIds: ['user_yusuf', 'user_amina', 'sibling'] });
  add('orphan', 'schueler', ['empty']);
  add('expired', 'vertretung', ['empty', 'class_3'], { validUntil: '2018-01-01' });
  add('transfer', 'schueler', ['class_3']);
  db.commit();
  for (const name of [
    'admin',
    'lehrer',
    'schueler',
    'sprecher',
    'co',
    'other',
    'both',
    'tutor',
    'sibling',
    'multi',
    'family',
    'expired',
    'orphan',
    'transfer',
  ]) {
    logins[name] = await user(name);
  }
}
const call = (who, method, url, body) => logins[who](method, url, body);
const get = async (who, url) => {
  const x = await call(who, 'GET', url);
  assert.equal(x.status, 200, who + ' ' + url);
  return x.data;
};
const post = (who, url, body) => call(who, 'POST', url, body);
async function start(who, recipientId, body, extra) {
  const x = await post(who, '/threads', { recipientId, body, ...extra });
  assert.equal(x.status, 200, JSON.stringify(x.data));
  return x.data.threadId;
}
const contacts = async (who) => (await get(who, '/message-contacts')).contacts;
const sees = async (who, id) => (await get(who, '/threads')).threads.some((t) => t.id === id);
const messages = async (who, id) => (await get(who, '/threads/' + id + '?peek=1')).thread.messages;
const notes = async (who, id) => (await get(who, '/notifications')).items.filter((n) => n.groupId === id);

test('Eltern wählen das Kind auch bei zwei Geschwistern in derselben Klasse', async () => {
  const targets = (await contacts('family')).filter((x) => x.childId);
  assert.equal(targets.length, 3);
  assert.equal((await post('family', '/threads', { recipientId: 'inbox:klasse', body: 'Mehrdeutig' })).status, 403);
  const a = await start('family', targets.find((x) => x.childId === 'user_yusuf').id, 'Frage A');
  const b = await start('family', targets.find((x) => x.childId === 'user_amina').id, 'Frage B');
  const d = await start('family', targets.find((x) => x.childId === 'sibling').id, 'Frage C');
  assert.equal(new Set([a, b, d]).size, 3);
  const parentRow = (await get('family', '/threads')).threads.find((t) => t.id === b);
  const teacherPeek = (await get('lehrer', '/threads/' + b + '?peek=1')).thread;
  assert.deepEqual(parentRow.classChat, { contact: 'Klassenleitung', childName: 'Amina', className: 'Klasse 3' });
  assert.deepEqual(teacherPeek.classChat, { contact: 'family', childName: 'Amina', className: 'Klasse 3' });
  assert.equal(await sees('other', a), false);
  assert.equal(await sees('other', d), true);
  assert.equal(await sees('lehrer', d), false);
  assert.equal((await notes('other', a)).length, 0);
  assert.equal(await start('lehrer', 'family', 'Zurück', { childId: 'user_yusuf' }), a);
  assert.deepEqual(
    (await messages('family', b)).map((m) => m.body),
    ['Frage B'],
  );
  assert.equal((await post('lehrer', '/threads/' + b + '/messages', { body: 'Nur für Amina' })).status, 200);
  assert.equal((await messages('family', b)).at(-1).body, 'Nur für Amina');
  for (const id of [a, d]) assert.ok(!(await messages('family', id)).some((m) => m.body === 'Nur für Amina'));
  assert.equal((await post('lehrer', '/threads', { recipientId: 'family', body: 'Ohne Kind' })).status, 403);
});

test('Keine neue Vorschau für die abgelaufene Vertretung und kein verwaistes Ziel', async () => {
  const id = await start('schueler', 'inbox:klasse', 'Nur für das aktive Team');
  assert.equal((await notes('expired', id)).length, 0);
  assert.equal((await call('expired', 'GET', '/threads')).status, 403);
  assert.deepEqual(
    (await contacts('orphan')).map((c) => c.id),
    ['inbox:leitung', 'inbox:system'],
  );
  assert.equal((await post('orphan', '/threads', { recipientId: 'inbox:klasse', body: 'Test' })).status, 403);
});

test('Stammklasse, Zusatzkurs und Absender werden getrennt geprüft', async () => {
  const options = await contacts('multi');
  const a = await start('multi', options.find((x) => x.classId === 'class_3').id, 'Hauptunterricht');
  const b = await start('multi', options.find((x) => x.classId === 'course').id, 'Kursfrage');
  assert.equal(await sees('tutor', a), false);
  assert.equal(await sees('tutor', b), true);
  assert.equal(await sees('lehrer', b), false);
  assert.equal(
    (await post('both', '/threads', { recipientId: 'sibling', asBox: 'klasse:class_3', body: 'Falsch' })).status,
    403,
  );
  const d = await start('both', 'sibling', 'Richtig', { asBox: 'klasse:c4' });
  assert.equal((await messages('sibling', d))[0].senderName, 'Klassenleitung Klasse 4');
  assert.equal(
    (await post('both', '/broadcasts', { target: 'class:c4:students', asBox: 'klasse:class_3', body: 'Falsch' }))
      .status,
    403,
  );
});

test('Versetzung ändert keine alten Namen und übergibt keinen Verlauf', async () => {
  const id = await start('transfer', 'inbox:klasse', 'Früher');
  await post('lehrer', '/threads/' + id + '/messages', { body: 'Alte Antwort' });
  assert.equal((await call('admin', 'PATCH', '/admin/users/transfer', { classIds: ['c4'] })).status, 200);
  const past = (await get('transfer', '/threads/' + id)).thread;
  assert.equal(past.archived, true);
  assert.equal(past.otherName, 'Klassenleitung Klasse 3');
  assert.equal(past.messages.at(-1).senderName, 'Klassenleitung Klasse 3');
  assert.equal((await post('transfer', '/threads/' + id + '/messages', { body: 'Weiter' })).status, 409);
  assert.equal(
    (await post('transfer', '/threads', { recipientId: 'inbox:klasse', classId: 'class_3', body: 'Veraltet' }))
      .status,
    403,
  );
  const fresh = await start('transfer', 'inbox:klasse', 'Jetzt');
  assert.notEqual(fresh, id);
  assert.equal(await sees('other', id), false);
  assert.deepEqual(
    (await messages('other', fresh)).map((m) => m.body),
    ['Jetzt'],
  );
  assert.equal(await sees('lehrer', fresh), false);
});

test('Spätere Vertretung erhält weder interne Vorgeschichte noch frühere Familiennachrichten', async () => {
  const id = await start('schueler', 'inbox:klasse', 'Vor Beginn');
  const team = await start('lehrer', 'box:leitung', 'Interner Austausch');
  const result = await post('admin', '/admin/users', {
    role: 'vertretung',
    name: 'Tageseinsatz',
    email: 'today@dbz.de',
    password: 'demo1234',
    classIds: ['class_3'],
  });
  assert.equal(result.data.user.validUntil, schoolDay());
  logins.today = await user('today');
  assert.equal(await sees('today', id), false);
  assert.equal(await sees('today', team), false);
  const next = await start('schueler', 'inbox:klasse', 'Nach Beginn');
  const internal = await start('lehrer', 'box:leitung', 'Neue Frage');
  assert.deepEqual(
    (await messages('today', next)).map((m) => m.body),
    ['Nach Beginn'],
  );
  assert.deepEqual(
    (await messages('today', internal)).map((m) => m.body),
    ['Neue Frage'],
  );
  await call('admin', 'PATCH', '/admin/users/' + result.data.user.id, { validUntil: '2021-01-01' });
  assert.equal((await notes('today', next)).length, 0);
});

test('Nach Änderung der Lehrkraft sind Liste, Antworten und Mitteilungen sofort konsistent', async () => {
  const id = await start('schueler', 'inbox:klasse', 'Heute');
  assert.ok((await notes('co', id)).length);
  await call('admin', 'PATCH', '/admin/users/co', { classIds: ['c4'] });
  assert.equal(await sees('co', id), false);
  assert.equal((await notes('co', id)).length, 0);
  assert.equal((await post('co', '/threads/' + id + '/messages', { body: 'Nachtrag' })).status, 403);
  assert.equal((await call('co', 'GET', '/threads/' + id)).status, 403);
  assert.equal((await get('schueler', '/threads/' + id)).thread.archived, true);
});

test('Zwei Rundbriefe, eine konkrete Antwort, keine Phantomzähler', async () => {
  const before = (await get('both', '/dashboard')).unreadMessages;
  const send = async (body) =>
    (await post('lehrer', '/broadcasts', { target: 'class:class_3:students', body })).data.broadcast;
  const a = await send('Erster'),
    b = await send('Zweiter');
  assert.equal((await get('both', '/dashboard')).unreadMessages, before);
  assert.equal((await get('both', '/threads')).unread, before);
  const id = (await get('lehrer', '/broadcasts/' + b.id)).recipients.find((x) => x.id === 'user_yusuf').threadId;
  await post('schueler', '/threads/' + id + '/messages', { body: 'Nur zu Termin 2', replyToBroadcast: b.id });
  await post('schueler', '/threads/' + id + '/messages', { body: 'Andere Frage' });
  assert.equal((await get('lehrer', '/broadcasts/' + a.id)).broadcast.replies, 0);
  assert.equal((await get('lehrer', '/broadcasts/' + b.id)).broadcast.replies, 1);
});

test('Rückruf entfernt den ungelesenen Eintrag, parallele Antwort braucht Bestätigung', async () => {
  const id = await start('other', 'sibling', 'Vorläufig');
  const msg = (await messages('other', id)).at(-1);
  const n = (await get('sibling', '/threads')).unread;
  assert.equal((await post('other', '/threads/' + id + '/messages/' + msg.id + '/recall', {})).status, 200);
  assert.equal((await get('sibling', '/threads')).unread, n - 1);
  assert.equal((await get('sibling', '/dashboard')).unreadMessages, n - 1);
  const answers = await Promise.all(
    ['other', 'both'].map((who) =>
      post(who, '/threads/' + id + '/messages', { body: 'Termin', lastMessageId: msg.id }),
    ),
  );
  assert.deepEqual(answers.map((x) => x.status).sort(), [200, 409]);
});

test('Keine Bewertung und kein Verhaltensvermerk der Stammklasse im Kursprofil', async () => {
  const task = (await post('lehrer', '/assignments', { classId: 'class_3', type: 'text', title: 'Stammklasse' }))
    .data.assignment;
  assert.equal(
    (
      await post('lehrer', '/behavior', {
        classId: 'class_3',
        studentId: 'multi',
        category: 'participation',
        note: 'Klassenvermerk',
      })
    ).status,
    200,
  );
  const data = await get('tutor', '/students/multi/profile');
  assert.equal(data.showFamilyCode, false);
  assert.deepEqual(data.student.classNames, ['Kurs']);
  assert.ok(!data.assignments.some((x) => x.id === task.id));
  assert.equal(data.behavior.length, 0);
  assert.equal((await get('tutor', '/classes/course/roster')).rows[0].totalAssignments, 0);
});

test('Meldung gilt nur in einer Klasse, ein zweiter gleichzeitiger Eintrag überschreibt nichts', async () => {
  const item = (
    await post('multi', '/absence-requests', {
      sessionDate: schoolDay(),
      requestType: 'late',
      reasonCategory: 'termin',
      comment: 'Wegen eines wichtigen Arzttermins komme ich heute zum Unterricht später.',
    })
  ).data.request;
  await post('lehrer', '/absence-requests/' + item.id + '/decide', { decision: 'approve' });
  const row = (await get('sprecher', '/classes/class_3/today-status')).rows.find((x) => x.id === 'multi');
  assert.deepEqual(row.approved, ['late']);
  assert.equal(row.status, 'open');
  assert.equal('reasonCategory' in row, false);
  assert.deepEqual(
    (await get('tutor', '/classes/course/today-status')).rows.find((x) => x.id === 'multi').approved,
    [],
  );
  const sid = (await get('lehrer', '/sessions/today')).sessions[0].id;
  const path = '/sessions/' + sid + '/attendance';
  const student = async () => (await get('lehrer', path)).attendance.find((x) => x.studentId === 'multi');
  const { version, approved } = await student();
  assert.deepEqual(approved, ['late']);
  const both = await Promise.all(
    ['lehrer', 'both'].map((who, i) =>
      post(who, path, { studentId: 'multi', status: i ? 'present' : 'late', minutesLate: 15, version }),
    ),
  );
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  assert.notEqual((await student()).version, version);
  assert.equal((await call('lehrer', 'DELETE', path + '/multi?version=open')).status, 409);
});

test('Schulleitung erhält aggregierte Diagnose ohne Nachrichteninhalte', async () => {
  const overview = await get('admin', '/leadership/overview');
  assert.ok(overview.coverage.unstaffed.includes('Ohne Team'));
  assert.ok(overview.diagnostics.every((x) => typeof x.count === 'number'));
  assert.doesNotMatch(JSON.stringify(overview.diagnostics), /Hauptunterricht|user_yusuf/);
});

test('Alte Klassenchats ohne Kontext bleiben für die Familie lesbar und sind gesperrt', async () => {
  const now = new Date().toISOString();
  const id = 'legacy_class';
  db.all('threads').push({
    id,
    inbox: 'klasse',
    familyId: 'user_yusuf',
    participantIds: ['user_yusuf', 'user_lehrer'],
    messages: [{ id: 'legacy_message', senderId: 'user_lehrer', body: 'Frühere Nachricht', createdAt: now }],
    reads: {},
    createdAt: now,
    lastMessageAt: now,
  });
  const archived = (await get('schueler', '/threads/' + id)).thread;
  assert.equal(archived.archived, true);
  assert.equal(archived.otherName, 'Früherer Klassenchat');
  assert.equal(archived.classChat, null);
  assert.equal(archived.messages[0].body, 'Frühere Nachricht');
  assert.equal((await post('schueler', '/threads/' + id + '/messages', { body: 'Nachfrage' })).status, 409);
  assert.equal(await sees('lehrer', id), false);
  assert.notEqual(await start('schueler', 'inbox:klasse', 'Aktuelle Klasse'), id);
});

test('Rundbrief braucht erneute Prüfung, wenn bei gleicher Größe die Gruppe wechselt', async () => {
  const target = 'bc:class:c4:students';
  const options = async () => (await get('other', '/message-contacts')).broadcasts.find((b) => b.id === target);
  const old = await options();
  const before = db.all('broadcasts').length;
  const pupil = db.all('users').find((u) => u.id === 'sibling');
  const replacement = db.all('users').find((u) => u.id === 'orphan');
  [pupil.classIds, replacement.classIds] = [replacement.classIds, pupil.classIds];
  try {
    const next = await options();
    assert.equal(old.count, next.count);
    assert.notEqual(old.version, next.version);
    const res = await post('other', '/broadcasts', {
      target,
      body: 'Termin',
      expectedCount: old.count,
      recipientVersion: old.version,
    });
    assert.equal(res.status, 409);
    assert.equal(db.all('broadcasts').length, before);
  } finally {
    [pupil.classIds, replacement.classIds] = [replacement.classIds, pupil.classIds];
  }
});
