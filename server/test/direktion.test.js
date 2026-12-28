// Keine Produktivdaten, alle Konten und Dateien leben nur im Testverzeichnis.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-schultag-'));
Object.assign(process.env, {
  DBZ_DATA_DIR: tmp,
  JWT_SECRET: 'schultag-test',
  PUSH_DISABLED: '1',
  SUPABASE_URL: '',
  R2_BUCKET: '',
});
const cookies = new Map();
let server, base, db;

async function send(who, url, body, method = body === undefined ? 'GET' : 'POST', headers = {}) {
  const form = body instanceof FormData;
  const r = await fetch(base + url, {
    method,
    headers: {
      cookie: cookies.get(who) || '',
      ...(!form && body ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: form ? body : JSON.stringify(body),
  });
  const cookie = r.headers.get('set-cookie');
  if (cookie) cookies.set(who, cookie.split(';')[0]);
  const data = r.headers.get('content-type')?.includes('json')
    ? await r.json()
    : Buffer.from(await r.arrayBuffer());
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
  const add = (id, role, classIds = [], extra = {}) =>
    db.all('users').push({
      id,
      name: id,
      email: id + '@test.invalid',
      role,
      status: 'active',
      passwordHash,
      classIds,
      childIds: [],
      createdAt,
      consentAt: createdAt,
      ...extra,
    });
  for (const id of ['a', 'b']) {
    db.all('classes').push({
      id,
      name: id,
      active: true,
      kind: 'regular',
      weekday: 1,
      startTime: '09:00',
      endTime: '11:00',
      createdAt,
    });
    for (const role of roles)
      add(id + role, role, school.has(role) ? [id] : [], {
        childIds: role === 'eltern' ? [id + 'schueler'] : [],
      });
  }
  add('cleitung', 'leitung');
  db.commit();
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  const people = db.all('users').filter((u) => u.email);
  for (let i = 0; i < people.length; i += 10) {
    await Promise.all(
      people
        .slice(i, i + 10)
        .map(({ id, email }) => ok(id, '/auth/login', { email, password: 'Test-Schultag' })),
    );
  }
});
after(() => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const roles = [
  'super_admin',
  'leitung',
  'klassenlehrer',
  'vertretung',
  'klassensprecher',
  'schueler',
  'eltern',
];
const school = new Set(roles.slice(2, 6));

const dirs = ['aleitung', 'bleitung', 'cleitung'],
  admin = 'asuper_admin';
const [d1, d2, d3] = dirs;
const login = (who, email, password = 'Test-Schultag') => send(who, '/auth/login', { email, password });
const teachers = (c) => '/admin/classes/' + c + '/teachers';
const roster = (c) => '/classes/' + c + '/roster';
const pending = '/admin/pending-registrations';
const assign = (id) => pending + '/' + id + '/assign';
const approve = (id) => '/admin/change-requests/' + id + '/approve';
const approval = (flag) => ok(admin, '/org', { leitungNeedsApproval: flag }, 'PATCH');
const member = (id) => db.all('users').find((u) => u.id === id);
const statuses = (results) => results.map((x) => x.status).sort();
function registration(n) {
  const email = 'kind' + n + '@test.invalid';
  return {
    name: 'Test Kind',
    firstName: 'Test',
    lastName: 'Kind',
    email,
    password: 'Test-Schultag',
    birthDate: '2011-03-15',
    gender: 'weiblich',
    street: 'Musterweg',
    houseNumber: '1',
    zip: '12345',
    city: 'Musterstadt',
    phone: '0170123456',
    guardians: [{ name: 'Test Person', phones: ['0170654321'], email: 'familie@test.invalid' }],
    guardianConsent: true,
  };
}
async function register(n) {
  const body = registration(n),
    { email } = body;
  await ok('visitor', '/auth/register-open', body);
  return (await ok(d1, pending)).users.find((u) => u.email === email);
}
test('Drei Leitungen, neue Klassen und Lehrerverteilung', async (t) => {
  const classes = await Promise.all(
    dirs.map((d, i) => ok(d, '/admin/classes', { name: 'Gruppe ' + i, weekday: 6 }).then((r) => r.class.id)),
  );
  for (const d of dirs) {
    const visible = (await ok(d, '/classes')).classes.map((c) => c.id);
    for (const c of ['a', 'b', ...classes]) {
      assert.ok(visible.includes(c));
      await ok(d, roster(c));
      await ok(d, teachers(c));
    }
    await ok(d, '/admin/users');
    await ok(d, '/admin/audit');
    assert.equal((await send(d, '/admin/services')).status, 403);
  }
  const teacher = 'aklassenlehrer',
    substitute = 'bvertretung';
  const [c, e] = classes;
  const before = (await ok(teacher, '/notifications')).items.length;
  await Promise.all([d1, d2].map((d) => ok(d, teachers(c), { userId: teacher })));
  t.diagnostic(
    'Doppelte Zuweisung, neue Hinweise ' + ((await ok(teacher, '/notifications')).items.length - before),
  );
  assert.equal((await ok(d3, teachers(c))).assigned.length, 1);
  await ok(d2, teachers(e), { userId: teacher });
  await ok(d3, teachers(c), { userId: substitute });
  assert.equal((await ok(d1, teachers(c))).assigned.length, 2);
  for (const who of [teacher, substitute]) await ok(who, roster(c));
  assert.equal((await send(substitute, roster(e))).status, 403);
  await ok(d1, teachers(c) + '/' + teacher, undefined, 'DELETE');
  assert.equal((await send(teacher, roster(c))).status, 403);
  await ok(teacher, roster(e));
  await ok(substitute, roster(c));
  await ok(d2, teachers(c) + '/' + substitute, undefined, 'DELETE');
  t.diagnostic(
    'Zugewiesene Lehrkräfte nach letzter Entfernung ' + (await ok(d3, teachers(c))).assigned.length,
  );
  const same = await Promise.all(
    dirs.map((d) => send(d, '/admin/classes', { name: 'Parallelklasse', weekday: 1 })),
  );
  assert.deepEqual(statuses(same), [200, 409, 409]);
});
test('Offene Anmeldung, zwei Entscheidungen, Klassenwechsel mit Zusatzkurs', async (t) => {
  const kid = await register(1);
  for (const d of dirs)
    assert.ok((await ok(d, pending)).users.some((u) => u.id === kid.id && u.profile.city === 'Musterstadt'));
  assert.equal((await login('new', kid.email)).status, 403);
  assert.equal((await send('aklassenlehrer', pending)).status, 403);
  const brief = (await ok('aklassenlehrer', '/classes/pending-students')).students.find(
    (s) => s.id === kid.id,
  );
  assert.deepEqual(Object.keys(brief).sort(), ['createdAt', 'id', 'name']);
  const pair = await Promise.all([d1, d2].map((d, i) => send(d, assign(kid.id), { classId: i ? 'a' : 'b' })));
  assert.deepEqual(statuses(pair), [200, 404]);
  const home = pair[0].status === 200 ? 'b' : 'a',
    other = home === 'a' ? 'b' : 'a';
  const user = await login('new', kid.email);
  assert.equal(user.status, 200);
  assert.deepEqual(user.data.user.classIds, [home]);
  const extra = (await ok(d3, '/admin/classes', { name: 'Zusatz', kind: 'extra' })).class.id;
  await ok(d3, '/classes/' + extra + '/members', { studentId: kid.id });
  const move = (d, c) =>
    send(
      d,
      '/admin/users/' + kid.id,
      { expectedClassIds: member(kid.id).classIds, classIds: [c], classChangeReason: 'promotion' },
      'PATCH',
    );
  assert.equal((await move(d3, other)).status, 200);
  assert.deepEqual(member(kid.id).classIds, [other, extra]);
  const profile = '/students/' + kid.id + '/profile';
  assert.equal((await send(home + 'klassenlehrer', profile)).status, 403);
  await ok(other + 'klassenlehrer', profile);
  for (const d of dirs) await ok(d, profile);
  const target = (await ok(d1, '/admin/classes', { name: 'Weitere' })).class.id;
  const moves = await Promise.all([move(d1, home), move(d2, target)]);
  assert.ok(member(kid.id).classIds.includes(extra));
  assert.equal(member(kid.id).classIds.length, 2);
  assert.deepEqual(statuses(moves), [200, 409]);
  t.diagnostic(
    'Zwei parallele Wechsel ' +
      statuses(moves) +
      ' verbleibende Klassen inkl. Zusatz ' +
      member(kid.id).classIds.length,
  );
  const second = await register(2);
  const result = await send(d1, assign(second.id), { classId: extra });
  assert.deepEqual(result.status, 400);
  t.diagnostic(
    'Erstaufnahme ausschließlich Zusatzkurs ' + result.status + ' Kontostatus ' + member(second.id).status,
  );
});
test('Drei konkurrierende Anträge und Aufnahme durch Klassenlehrer', async (t) => {
  await approval(true);
  try {
    const proposal = await ok(d1, '/admin/classes', { name: 'Genehmigung' });
    assert.equal(proposal.pending, true);
    const url = approve(proposal.changeRequest.id);
    for (const d of dirs) assert.equal((await send(d, url, {})).status, 403);
    await ok(admin, url, {});
    assert.equal((await send(admin, url, {})).status, 409);
    const kid = await register(3);
    const proposals = await Promise.all(
      dirs.map((d, i) => send(d, assign(kid.id), { classId: i ? 'b' : 'a' })),
    );
    assert.deepEqual(statuses(proposals), [200, 409, 409]);
    t.diagnostic('Antragsstatus ' + statuses(proposals));
    assert.equal((await login('waiting', kid.email)).status, 403);
    const decisions = [];
    for (const p of proposals.filter((r) => r.data.pending))
      decisions.push((await send(admin, approve(p.data.changeRequest.id), {})).status);
    t.diagnostic('Entscheidungen über konkurrierende Anträge ' + decisions);
    assert.deepEqual(member(kid.id).classIds, ['a']);
    assert.equal((await login('activated', kid.email)).status, 200);
    const next = await register(4);
    const take = (c) => '/classes/' + c + '/take-pending/' + next.id;
    assert.equal((await send('aklassenlehrer', take('b'), {})).status, 403);
    assert.equal((await send('avertretung', take('a'), {})).status, 403);
    const request = await ok(d2, assign(next.id), { classId: 'b' });
    const taken = await send('aklassenlehrer', take('a'), {});
    assert.deepEqual(taken.status, 409);
    t.diagnostic(
      'Aufnahme durch Lehrer bei offenem Antrag ' +
        taken.status +
        ' Status ' +
        member(next.id).status +
        ' spätere Adminentscheidung ' +
        (await send(admin, approve(request.changeRequest.id), {})).status,
    );
    const change = await send(d1, teachers('b'), { userId: 'aklassenlehrer' });
    t.diagnostic(
      'Lehrerzuweisung bei aktiver Bestätigungspflicht ' +
        change.status +
        ' sofortiger Zugriff ' +
        (await send('aklassenlehrer', roster('b'))).status,
    );
  } finally {
    await approval(false);
  }
});
test('Neue Lehrkraft, Passwortwechsel und Sitzungswechsel', async (t) => {
  const account = {
    name: 'Test Lehrkraft',
    email: 'unterricht@test.invalid',
    password: 'Test-Schultag',
    role: 'klassenlehrer',
    classIds: ['a', 'b'],
  };
  const { user } = await ok(d1, '/admin/users', account);
  assert.equal((await login('old', account.email)).status, 200);
  for (const c of account.classIds) await ok('old', roster(c));
  const reset = '/admin/users/' + user.id + '/reset-password';
  const newPassword = 'Neu-Test-Weiter';
  await ok(d2, reset, { newPassword });
  const session = await send('old', '/dashboard');
  const previous = await login('previous', account.email);
  const current = await login('current', account.email, newPassword);
  t.diagnostic(
    'Sitzung vor Reset ' +
      session.status +
      ' bisheriges Passwort ' +
      previous.status +
      ' neues Passwort ' +
      current.status,
  );
  assert.deepEqual([session.status, previous.status, current.status], [401, 401, 200]);
  assert.equal((await send(d3, '/admin/users/' + admin + '/reset-password', { newPassword })).status, 403);
  const changes = await Promise.all(
    [d2, d3].map((d, i) => send(d, reset, { newPassword: 'Einmal-Test-' + i })),
  );
  assert.deepEqual(statuses(changes), [200, 409]);
  t.diagnostic('Gleichzeitige Passwortänderungen ' + statuses(changes));
  const sameEmail = { ...account, email: 'parallel@test.invalid' };
  const created = await Promise.all(dirs.map((d) => send(d, '/admin/users', sameEmail)));
  assert.deepEqual(statuses(created), [200, 409, 409]);
  t.diagnostic(
    'Zeitgleiche Neuanlage ' +
      statuses(created) +
      ' gespeicherte Konten gleicher E-Mail ' +
      db.all('users').filter((u) => u.email === sameEmail.email).length,
  );
});
test('Einladungen, offene Anmeldung, Ablehnung und Benachrichtigungen', async (t) => {
  const invite = { role: 'schueler', classId: 'b', maxUses: 1, expiresInDays: 7 };
  const { token } = await ok(d3, '/admin/invites', invite);
  const enrolled = await ok('invited', '/auth/register', { token, ...registration(5) });
  assert.deepEqual(enrolled.user.classIds, ['b']);
  assert.equal(enrolled.user.role, 'schueler');
  assert.equal((await send('avertretung', '/admin/invites', invite)).status, 403);
  const kid = await register(6);
  for (const d of dirs) {
    const inbox = (await ok(d, '/notifications')).items;
    assert.ok(inbox.some((x) => x.refId === kid.id));
  }
  await ok(d3, pending + '/' + kid.id + '/reject', {});
  for (const d of dirs) assert.ok(!(await ok(d, pending)).users.some((x) => x.id === kid.id));
  const stale = await Promise.all(
    dirs.map(async (d) => (await ok(d, '/notifications')).items.some((x) => x.refId === kid.id)),
  );
  t.diagnostic('Hinweise nach Ablehnung bei Leitungen verblieben ' + stale);
  const body = registration(7);
  const result = await Promise.all([1, 2].map((n) => send('familie' + n, '/auth/register-open', body)));
  assert.deepEqual(statuses(result), [200, 409]);
  t.diagnostic(
    'Offene Anmeldung doppelt gesendet ' +
      statuses(result) +
      ' offene Einträge ' +
      (await ok(d1, pending)).users.filter((u) => u.email === body.email).length,
  );
});
test('Klasse 6 mit drei Direktoren als Schüler', async (t) => {
  const six = (await ok(admin, '/admin/classes', { name: 'Klasse 6' })).class.id;
  const teacher = 'bklassenlehrer';
  await ok(admin, teachers(six), { userId: teacher });
  const peers = [];
  for (const d of dirs) {
    const { account } = await ok(admin, '/admin/users/' + d + '/roles', {
      role: 'schueler',
      classIds: [six],
    });
    peers.push(account.id);
    cookies.set(account.id, cookies.get(d));
    await ok(account.id, '/me/switch/' + account.id, {});
    assert.equal((await send(account.id, '/admin/users')).status, 403);
  }
  const ordinary = await register(8);
  await ok(admin, assign(ordinary.id), { classId: six });
  const periodId = (await ok(admin, '/report-periods', { name: 'Klasse 6' })).period.id;
  for (const id of peers) await ok(teacher, '/reports', { periodId, studentId: id });
  for (const [i, d] of dirs.entries()) {
    const id = peers[i];
    const { exam } = await ok(teacher, '/exams', {
      classId: six,
      title: 'Klasse 6',
      questions: [{ type: 'text', prompt: 'Text', points: 2 }],
    });
    const url = '/exams/' + exam.id;
    await ok(teacher, url + '/publish', {});
    const { attempt } = await ok(id, url + '/attempt', {});
    await ok(id, url + '/submit', { answers: [{ questionId: 'q0', text: 'Antwort' }] });
    const { user } = await ok(d, '/me/switch/' + id, {});
    assert.equal(user.id, id);
    await ok(d, '/me/switch/' + d, {});
    const grade = await send(d, '/attempts/' + attempt.id + '/grade', {
      awarded: { q0: 2 },
      release: true,
      revision: 0,
    });
    const { report } = await ok(teacher, '/reports', { periodId, studentId: id });
    const release = await send(
      d,
      '/reports/' + report.id,
      { averageOverride: 1, status: 'released' },
      'PATCH',
    );
    const saved = (await ok(teacher, '/reports/' + report.id)).report;
    assert.equal((await send(d, '/admin/users/' + ordinary.id)).status, 403);
    const own = await send(d, '/admin/users/' + id, { name: 'Geändert ' + i }, 'PATCH');
    const peer = await send(d, '/admin/users/' + peers[(i + 1) % 3]);
    assert.deepEqual([grade.status, release.status, own.status, peer.status], [403, 403, 403, 403]);
    assert.equal(saved.status, 'draft');
    assert.equal(saved.averageOverride, null);
  }
  for (const [i, d] of dirs.entries()) {
    const id = peers[i];
    const change = await send(d, '/admin/users/' + d + '/roles/' + id, { classIds: ['a'] }, 'PATCH');
    assert.equal(change.status, 403);
    t.diagnostic(
      'Eigene Versetzung ' +
        (i + 1) +
        ' ' +
        change.status +
        ' tatsächlich verschoben ' +
        member(id).classIds.includes('a'),
    );
  }
  const equal = await send(d1, '/admin/users/' + ordinary.id + '/roles', { role: 'leitung' });
  assert.equal(equal.status, 403);
  t.diagnostic(
    'Weitere Leitung durch Leitung vergeben ' + equal.status + ' Rolle ' + equal.data.account?.role,
  );
});
