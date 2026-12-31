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
  add('zweitefamilie','eltern',[],{childIds:['aklassensprecher']});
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

const teacher = 'aklassenlehrer',
  pupil = 'aschueler',
  parent = 'aeltern';
const date = (n) =>
  new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const day = async (n) => '/sessions/' + (await ok(teacher, '/classes/a/days', { date: date(n) })).session.id;
const mark = async (url, status, minutesLate = 0) =>
  ok(teacher, url + '/attendance', { studentId: pupil, status, minutesLate });
const statusOf = async (url) =>
  (await ok(teacher, url + '/attendance')).attendance.find((r) => r.studentId === pupil);
const mine = async () => (await ok(pupil, '/me/attendance')).stats;
const report = async () => {
  const { period } = await ok('aleitung', '/report-periods', { name: 'Test' });
  return (await ok(teacher, '/reports', { periodId: period.id, studentId: pupil })).report;
};
test('Schulplan: Klassenbuch, Vertretung, Leserechte und konkurrierende Familienbuchung',async()=>{
  const path='/plan/a',lesson={kind:'lesson',date:date(3),start:'14:00',end:'14:45',subject:'Fiqh',teacherId:'avertretung',topic:'Einführung',progress:'Nur intern'};
  assert.equal((await send(parent,path,lesson)).status,403);
  const {id}=await ok(teacher,path,lesson);
  assert.equal((await send(teacher,path,lesson)).status,409);
  const group=async who=>(await ok(who,'/plan')).groups.find(c=>c.id==='a');
  assert.equal(await group('beltern'),undefined);
  assert.equal((await group(pupil)).items[0].progress,undefined);
  assert.equal((await group(parent)).items[0].topic,lesson.topic);
  assert.equal((await group('avertretung')).items[0].progress,lesson.progress);
  const edit={action:'record',version:1,topic:'Gebet',progress:'Wiederholen'};
  await ok('avertretung',path+'/'+id,edit,'PATCH');
  assert.equal((await send(teacher,path+'/'+id,edit,'PATCH')).status,409);
  const slot=await ok(teacher,path,{...lesson,kind:'meeting',start:'17:00',end:'17:15'});
  const book={action:'book',version:1,childId:pupil},link=path+'/'+slot.id;
  assert.equal((await send(parent,link,{...book,childId:'bschueler'},'PATCH')).status,403);
  const second='zweitefamilie';
  const requests=await Promise.all([send(parent,link,book,'PATCH'),send(second,link,{...book,childId:'aklassensprecher'},'PATCH')]);
  const [winner,other]=requests[0].status===200?[parent,second]:[second,parent];
  assert.equal((await group(other)).items[1].child,undefined);
  assert.equal((await send(other,link,{action:'cancel',version:2},'PATCH')).status,403);
  assert.deepEqual(requests.map(r=>r.status).sort(),[200,409]);
  assert.equal((await group(teacher)).items[1].child,winner===parent?pupil:"aklassensprecher");
  assert.equal((await group('aleitung')).items.length,1);
  assert.equal((await group(pupil)).items.length,1);
  await ok(winner,link,{action:'cancel',version:2},'PATCH');
  await ok(teacher,link,{action:'remove',version:3},'PATCH');
  await ok(teacher,path+'/'+id,{action:'remove',version:2},'PATCH');
});
test('Stundenserie, automatische Vertretung, Ausfall und private Gesprächserinnerung',async()=>{
  const path='/plan/a',lesson={kind:'lesson',subject:'Arabisch',date:date(8),start:'11:15',end:'11:45',teacherId:teacher,weeks:3};
  const {id,count}=await ok(teacher,path,lesson);
  assert.equal(count,3);
  assert.equal((await send(teacher,path,{...lesson,date:date(1)})).status,409);
  const items=()=>db.all('school_plan').filter(x=>x.subject==='Arabisch');
  assert.equal(items().length,3);
  const cal=async u=>(await ok(u,'/calendar?from='+date(1)+'&to='+date(30))).events.filter(x=>x.planId);
  assert.equal((await cal(pupil)).length,3);
  assert.equal((await cal('beltern')).length,0);
  await ok(teacher,path+'/'+id,{action:'substitute',version:1},'PATCH');
  assert.equal(items()[0].teacher,'avertretung');
  await ok(teacher,path+'/'+id,{action:'cancelLesson',version:2},'PATCH');
  assert.equal((await send(teacher,path+'/'+id,{action:'record',version:3,topic:'Wiederholung',progress:'Fertig'},'PATCH')).status,409);
  assert.equal((await cal(parent)).filter(x=>x.cancelled).length,1);
  assert.ok(db.all('notifications').some(n=>n.userId===parent&&n.refId===id&&n.title.includes('entfällt')));
  const slot=await ok(teacher,path,{...lesson,kind:'meeting',weeks:1,start:'16:00',end:'16:20'});
  await ok(parent,path+'/'+slot.id,{action:'book',version:1,childId:pupil},'PATCH');
  assert.equal((await cal(parent)).length,4);
  assert.equal((await cal('zweitefamilie')).length,3);
  assert.equal((await cal(pupil)).length,3);
  const feed=async who=>{
    const {url}=await ok(who,'/me/calendar-token');
    return (await fetch(url)).text();
  };
  assert.match(await feed(parent),/Elterngespräch/);
  assert.doesNotMatch(await feed('zweitefamilie'),/Elterngespräch/);
  assert.doesNotMatch(await feed(pupil),/Elterngespräch/);
  assert.match(await feed(pupil),/Entfällt/);
  const now=Date.parse(date(8)+'T15:00:00');
  const {schoolTick}=await import('../api.js');
  schoolTick(now);schoolTick(now);
  assert.equal(db.all('notifications').filter(n=>n.refId===slot.id&&n.title.includes('Erinnerung')).length,2);
  await ok(parent,path+'/'+slot.id,{action:'cancel',version:2},'PATCH');
  assert.equal((await cal(parent)).length,3);
  for(const x of [...db.all('school_plan')])await ok(teacher,path+'/'+x.id,{action:'remove',version:x.version},'PATCH');
});
test('Live, Hausaufgabe und private Wiederholung mit Klassengrenze', async () => {
  for (const mode of ['live', 'homework', 'practice']) {
    const data = {
      title: 'Test',
      classId: 'a',
      mode,
      deadline: date(2),
      seconds: 30,
      items: [{ text: '1+1', options: ['2', '3'], correct: 0 }],
    };
    assert.equal((await send(pupil, '/quiz', data)).status, 403);
    const game = await ok(teacher, '/quiz', data),
      url = '/quiz/' + game.id;
    if(mode==='homework'){
      const calendar=who=>ok(who,'/calendar?from='+date(0)+'&to='+date(3));
      assert.ok((await calendar(parent)).events.some(e=>e.title.includes('Test')));
      assert.ok(!(await calendar('beltern')).events.some(e=>e.title.includes('Test')));
    }
    for (const id of ['bschueler', parent, 'bklassenlehrer']) assert.equal((await send(id, url)).status, 403);
    await ok(pupil, url, { action: 'join' });
    if (mode === 'live') await ok(teacher, url, { action: 'next', index: -1 });
    const v = await ok(pupil, url);
    assert.ok(!v.items && v.question.correct === undefined);
    const action = { action: 'answer', index: 0, choice: 0 };
    await ok(pupil, url, action);
    assert.equal((await send(pupil, url, action)).status, 409);
    assert.equal((await ok(teacher, url)).board[0].score, 1);
    if (mode === 'practice') await ok(pupil, url, { action: 'retry' });
    await ok(teacher, url, { action: 'close', index: game.index + (mode === 'live' ? 1 : 0) });
    assert.equal((await send(pupil, url, action)).status, 409);
  }
});
test('Zeugnisse mit individuellen Fächern und zwei Bestätigungen', async () => {
  await ok(
    teacher,
    '/classes/a/report-template',
    { names: ['Arabisch', 'Hausaufgaben'], version: 0 },
    'PATCH',
  );
  const r = await report(),
    url = '/reports/' + r.id;
  assert.equal(r.grades.length, 2);
  assert.equal((await send(teacher, url, { revision: 0, status: 'released' }, 'PATCH')).status, 403);
  r.grades[0].grade = 2;
  const signed = (
    await ok(teacher, url, { revision: 0, sign: true, grades: r.grades, status: 'draft' }, 'PATCH')
  ).report;
  assert.equal(
    (await send('aleitung', url, { revision: signed.revision, status: 'released', grades: [] }, 'PATCH'))
      .status,
    403,
  );
  const out = (await ok('aleitung', url, { revision: signed.revision, status: 'released' }, 'PATCH')).report;
  assert.equal(out.leadSign.id, 'aleitung');
  assert.equal((await ok(parent, url)).report.average, 2);
});
test('Abschluss, nachträgliche Entschuldigung, Klassenauswertung und Wochenbericht', async () => {
  const { schoolTick } = await import('../api.js');
  const prev = await day(-7);
  await mark(prev, 'late', 16);
  db.all('sessions').find((x) => x.id === prev.split('/').pop()).status = 'ended';
  const u = await day(0);
  await ok(teacher, u + '/start', {});
  const s = db.all('sessions').find((x) => x.id === u.split('/').pop());
  s.autoFinish = true;
  s.scheduledEnd = new Date(Date.now() - 1000).toISOString();
  schoolTick();
  schoolTick();
  assert.equal((await statusOf(u)).status, 'unexcused');
  const { request } = await ok(parent, '/absence-requests', {
    studentId: pupil,
    requestType: 'absent',
    sessionDate: date(0),
    reasonCategory: 'krankheit',
    comment: 'Mein Sohn ist erkrankt und kann heute leider nicht am Unterricht teilnehmen.',
  });
  await ok(teacher, '/absence-requests/' + request.id + '/decide', { decision: 'approve' });
  assert.equal((await statusOf(u)).status, 'excused');
  assert.equal((await mine()).unexcused, 0);
  assert.equal((await send(parent, '/office')).status, 403);
  const d = await ok(teacher, '/office');
  assert.equal(d.classes.length, 1);
  assert.equal(d.weeks.length, 1);
  assert.equal(d.classes[0].rates.minutes, 16);
});
test('Terminerinnerungen einmalig, privat und mit Eltern der Klasse', async () => {
  const { schoolTick } = await import('../api.js');
  const now = new Date(date(0) + 'T14:00:00').getTime();
  for (const scope of ['personal', 'class']) {
    db.all('events').push({
      id: scope,
      scope,
      userId: pupil,
      title: 'Test',
      classId: 'a',
      date: date(0),
      startTime: '14:15',
      reminders: [15],
      createdAt: new Date(now - 300000).toISOString(),
    });
  }
  schoolTick(now);
  schoolTick(now);
  const ids = (k) =>
    db
      .all('notifications')
      .filter((n) => n.refId === k)
      .map((n) => n.userId);
  assert.deepEqual(ids('personal'), [pupil]);
  assert.ok(ids('class').includes(parent) && !ids('class').includes('beltern'));
});
test('Verspätungsimport prüft erneut und überschreibt keinen Eintrag', async () => {
  const url = '/classes/a/late-import',
    rows = [{ date: date(-3), name: pupil, minutes: 22 }];
  const u = db.all('users').find((x) => x.id === pupil);
  u.createdAt = date(-10) + 'T10:00:00Z';
  const sessionId=(await day(-3)).split('/').pop();
  const lesson=db.all('sessions').find(s=>s.id===sessionId);
  db.all('sessions').push({...lesson,id:'parallel'});
  try {
    assert.equal((await ok(teacher,url,{rows})).confirm,null);
  } finally { db.all('sessions').pop(); }
  const expected=lesson.expectedIds;
  lesson.expectedIds=[];
  try {
    assert.equal((await ok(teacher,url,{rows})).confirm,null);
  } finally { lesson.expectedIds=expected; }
  assert.equal((await send('bklassenlehrer', url, { rows })).status, 403);
  assert.equal((await ok(teacher, url, { rows: [...rows, ...rows] })).confirm, null);
  const { confirm, preview } = await ok(teacher, url, { rows });
  assert.ok(confirm, JSON.stringify(preview));
  await ok(teacher, url, { rows, confirm });
  assert.equal((await send(teacher, url, { rows, confirm })).status, 409);
});
test('Vereinbarungen aus Elterngesprächen bleiben beim zuständigen Team',async()=>{
  const doc={studentId:pupil,agreement:'Nächste Woche vorlesen',date:date(-1)};
  await ok(teacher,'/learning/a/meeting',doc);
  for(const role of ['avertretung','aleitung','bklassenlehrer',pupil,parent]){
    assert.equal((await send(role,'/learning/a/meeting',doc)).status,403);
    assert.ok(!JSON.stringify((await send(role,'/learning/a')).data).includes(doc.agreement));
  }
  assert.ok(JSON.stringify(await ok(teacher,'/learning/a')).includes(doc.agreement));
});
test('Schulferien nehmen die Klasse aus der Tageserwartung, private Ferien nicht',async()=>{
 const holiday={id:'holiday35',scope:'personal',category:'holiday',allDay:true,status:'approved',date:date(0),userId:teacher};
 const c=db.all('classes').find(k=>k.id==='a'),weekday=c.weekday;
 const today=async()=> (await ok(teacher,'/office')).classes.find(k=>k.id==='a');
 try{
   c.weekday=new Date().getDay();
   db.all('events').push(holiday);
   assert.equal((await today()).cancelled,false);
   holiday.scope='school';
   assert.equal((await today()).cancelled,true);
   assert.equal((await today()).today,false);
   assert.equal((await today()).missing,0);
 }finally{db.all('events').splice(db.all('events').indexOf(holiday),1);c.weekday=weekday}
});
test('Wiedervorlage nur einmal bei der eigenen Lehrkraft, keine Namen in der Meldung',async()=>{
 const {schoolTick}=await import('../api.js');
 const {goal}=await ok(teacher,'/learning/a',{studentId:pupil,due:date(0),step:'Lesen',target:'Ein Absatz'});
 try{
   schoolTick();schoolTick();
   const notes=db.all('notifications').filter(n=>n.refId===goal.id&&n.type==='learning_due');
   assert.deepEqual(notes.map(n=>n.userId),[teacher]);
   assert.ok(!notes[0].body.includes(pupil));
   const row=(await ok(teacher,'/learning/a')).rows.find(r=>r.id===pupil);
   assert.equal(row.periods.length,4);
   assert.ok(row.hints.some(t=>t.includes('Wiedervorlage')));
 }finally{const gs=db.all('learning_goals');gs.splice(gs.findIndex(g=>g.id===goal.id),1)}
});
test('Vertretungsanfrage, Rückmeldung und Übergabe bleiben in der Klasse',async()=>{
 const slot={kind:'lesson',subject:'Fiqh',date:date(45),start:'11:15',end:'11:45',teacherId:teacher};
 const {id}=await ok(teacher,'/plan/a',slot), path='/plan/a/'+id;
 const patch=(user,action,version,extras={})=>ok(user,path,{action,version,...extras},'PATCH');
 await patch(teacher,'handover',1,{note:'Kapitel 4 wiederholen'});
 await patch(teacher,'absent',2);
 await patch(teacher,'invite',3,{teacherId:'avertretung'});
 const view=async user=>(await ok(user,'/plan')).groups.find(c=>c.id==='a').items.find(i=>i.id===id);
 assert.equal((await view('avertretung')).invitation,true);
 assert.equal((await view(parent)).handover,undefined);
 assert.equal((await view(parent)).vacant,false);
 assert.equal((await send('bvertretung',path,{action:'accept',version:4},'PATCH')).status,403);
 await patch('avertretung','decline',4);
 await patch(teacher,'invite',5,{teacherId:'avertretung'});
 await patch('avertretung','accept',6);
 assert.equal((await view(parent)).sub,true);
 assert.equal((await view(teacher)).handover,'Kapitel 4 wiederholen');
 assert.equal((await view('avertretung')).handover,'Kapitel 4 wiederholen');
 assert.equal((await send('avertretung',path,{action:'accept',version:6},'PATCH')).status,409);
});
test('Nur genehmigte schulweite ganztägige Ferien sperren Unterricht und Serien',async()=>{
 const day=date(56);
 const event={id:'break35',status:'approved',scope:'personal',allDay:true,date:day,category:'holiday',userId:teacher};
 db.all('events').push(event);
 const slot={kind:'meeting',date:day,start:'15:00',end:'15:15',slots:4};
 assert.equal((await ok(teacher,'/plan/a',slot)).count,4);
 event.scope='school';
 const series={kind:'lesson',subject:'Arabisch',teacherId:teacher,date:day,start:'09:00',end:'10:00',weeks:3};
 const result=await ok(teacher,'/plan/a',series);
 assert.equal(result.skipped,1);assert.equal(result.count,2);
 assert.equal((await send(teacher,'/plan/a',{...series,weeks:1})).status,409);
});
test('Ganzausfall erzeugt keine Fehlzeiten, Teilausfall lässt den Tag bestehen',async()=>{
 const {finishDueLessons}=await import('../api.js');
 const dateKey=date(-35), session={id:'cancel35',classId:'a',date:dateKey,status:'active',autoFinish:true,scheduledEnd:dateKey+'T11:00:00',expectedIds:[pupil]};
 db.all('sessions').push(session);
 const a={kind:'lesson',classId:'a',date:dateKey,start:'09:00',end:'10:00',cancelled:true},b={...a,start:'10:00',end:'11:00',cancelled:false};
 db.all('school_plan').push(a,b);
 const view=async()=>(await ok(teacher,'/sessions/cancel35/attendance')).session;
 assert.equal((await view()).cancelled,false);
 b.cancelled=true;
 assert.equal((await view()).cancelled,true);
 finishDueLessons();
 assert.equal(session.status,'ended');
 assert.ok(!db.all('attendance').some(x=>x.sessionId===session.id));
});
test('Warteliste und Archiv prüfen Rolle und freie Plätze',async()=>{
 const c=db.all('classes').find(x=>x.id==='a'), capacity=c.capacity;
 c.capacity=1;
 const u={id:'pending35',status:'pending',role:'schueler',name:'Neu',classIds:[]};
 db.all('users').push(u);
 const path='/admin/pending-registrations/'+u.id;
 assert.equal((await send(parent,path+'/wait',{classId:'a'})).status,403);
 await ok('aleitung',path+'/wait',{classId:'a'});
 assert.equal(u.waiting.classId,'a');
 assert.equal((await send('asuper_admin',path+'/assign',{classId:'a'})).status,409);
 assert.equal((await send(teacher,'/admin/student-archive')).status,403);
 const {years}=await ok('aleitung','/admin/student-archive?id='+pupil);
 assert.ok(Array.isArray(years));
 c.capacity=capacity;
});

test('Lernziele, Quizaufgaben, Frühwarnung und Jahreswechsel mit geänderter Klassenliste', async () => {
  const path = '/learning/a';
  for (const who of [parent, pupil, 'bklassenlehrer']) assert.equal((await send(who, path)).status, 403);
  const target = {
    studentId: pupil,
    target: 'Arabisch lesen',
    step: 'Am Samstag einen Absatz vorlesen',
    due: date(7),
  };
  assert.equal((await send('avertretung', path, target)).status, 403);
  const { goal } = await ok(teacher, path, target);
  const update = { studentId: pupil, id: goal.id, revision: 0, done: true };
  await ok(teacher, path, update);
  assert.equal((await send(teacher, path, update)).status, 409);
  for (const who of [parent, pupil]) {
    const { items } = await ok(who, '/learning-work');
    assert.ok(items.some((x) => x.target === target.target && x.done));
    assert.ok(items.some((x) => x.quiz && x.done));
  }
  assert.ok(!(await ok('beltern', '/learning-work')).items.some((x) => x.childId === pupil));
  for (const n of [-5, -6]) await mark(await day(n), 'unexcused');
  const row = (await ok(teacher, path)).rows.find((r) => r.id === pupil);
  assert.equal(row.current.missing, 2);
  assert.ok(row.hints.length > 0);
  const moves = [{ from: 'a', to: 'b' }],
    url = '/admin/school-year/advance';
  const { stamp } = await ok('asuper_admin', url, { moves });
  db.all('classes').find((c) => c.id === 'b').capacity = 1;
  assert.equal((await send('asuper_admin', url, { moves, stamp, dryRun: false })).status, 409);
  assert.equal((await ok('asuper_admin', url, { moves })).warnings.length, 1);
});
test('Unterschriften nur mit geprüften Koordinaten und unabhängiger Freigabe', async () => {
  const r = await report(),
    url = '/reports/' + r.id;
  r.grades[0].grade = 2;
  const body = { revision: r.revision, sign: true, grades: r.grades, status: 'draft' };
  assert.equal(
    (
      await send(
        teacher,
        url,
        {
          ...body,
          ink: [
            [
              [1, 2],
              [4000, 2],
            ],
          ],
        },
        'PATCH',
      )
    ).status,
    400,
  );
  const ink = [
    [
      [1, 2],
      [3, 4],
    ],
  ];
  const { report: signed } = await ok(teacher, url, { ...body, ink }, 'PATCH');
  const { report: out } = await ok(
    'aleitung',
    url,
    { revision: signed.revision, status: 'released', ink },
    'PATCH',
  );
  assert.deepEqual(out.teacherSign.ink, ink);
  assert.deepEqual(out.leadSign.ink, ink);
});
test('Klassenwechsel erhält abgegrenzte Lernhistorie ohne alte Förderpläne und Quizrechte', async () => {
  const moves = [{ from: 'a', to: 'b' }],
    url = '/admin/school-year/advance';
  const teacherB = 'bklassenlehrer';
  const before = await ok('asuper_admin', url, { moves });
  await ok('asuper_admin', url, { moves, dryRun: false, stamp: before.stamp });
  assert.equal((await send(teacher,'/admin/school-year/archive')).status,403);
  const archives=(await ok('aleitung','/admin/school-year/archive')).archives;
  assert.equal(archives[0].classes[0].destination,'b');
  assert.ok(!JSON.stringify(archives).includes(pupil));
  const byStudent = async (who) => (await ok(who, '/learning/b')).rows.find((r) => r.id === pupil);
  const old = (await byStudent('asuper_admin')).history.find((x) => x.id === 'a');
  assert.equal(old.attendance.unexcused, 2);
  assert.ok(old.reports.length >= 1);
  assert.deepEqual((await byStudent(teacherB)).history, []);
  assert.deepEqual((await byStudent(teacherB)).goals, []);
  assert.deepEqual((await ok(pupil, '/learning-work')).items, []);
  assert.deepEqual((await ok(parent, '/learning-work')).items, []);
  assert.equal((await send('asuper_admin', url, { moves, dryRun: false, stamp: before.stamp })).status, 409);
});

test('Familienhinweise nur für das eigene Elternkonto und ausdrücklich eingeschaltet', async () => {
  const path = '/learning-work/reminders';
  for (const who of [teacher,pupil,'aleitung','asuper_admin'])
    assert.equal((await send(who,path,{enabled:true},'PATCH')).status,403);
  assert.equal((await send(parent,path,{enabled:'false'},'PATCH')).status,400);
  assert.equal((await ok(parent,'/learning-work')).enabled,false);
  await ok(parent,path,{enabled:true},'PATCH');
  assert.equal((await ok(parent,'/learning-work')).enabled,true);
  assert.equal((await ok('beltern','/learning-work')).enabled,false);
  await ok(parent,path,{enabled:false},'PATCH');
  assert.equal((await ok(parent,'/learning-work')).enabled,false);
});

test('Änderungsprotokoll hält Minuten und getrennte Freigabeschritte ohne Unterschrift fest',()=>{
  const logs=db.all('audit_logs');
  assert.ok(logs.some(l=>l.action==='attendance.correct' && l.after?.minutesLate===16));
  const release=logs.find(l=>l.action==='report.update' && l.after?.leadSigned);
  assert.equal(release.before.teacherSigned,true);
  assert.equal(release.before.leadSigned,false);
  assert.equal(release.after.status,'released');
  assert.ok(!JSON.stringify(release).includes('ink'));
});

test('Halbjahreszeitraum braucht Schulleitung und eine eindeutige Zeitspanne',async()=>{
  const half={reportType:'half',name:'1. Halbjahr',startsOn:'2026-09-01',endsOn:'2027-01-31'};
  assert.equal((await send(teacher,'/report-periods',half)).status,403);
  const {period}=await ok('aleitung','/report-periods',half);
  assert.equal(period.endsOn,half.endsOn);
  assert.equal((await send('bleitung','/report-periods',half)).status,409);
});
