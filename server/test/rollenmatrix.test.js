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
  for (const id of ['a','b']) {
    db.all('classes').push({ id, name:id, active:true, kind:'regular', weekday:1, startTime:'09:00', endTime:'11:00', createdAt });
    for (const role of roles) add(id+role,role,school.has(role) ? [id] : [], {
      childIds:role==='eltern' ? [id+'schueler'] : [],
    });
  }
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


const roles = ['super_admin','leitung','klassenlehrer','vertretung','klassensprecher','schueler','eltern'];
const school = new Set(roles.slice(2,6));
const staff = new Set(roles.slice(0,4));
const pupils = new Set(roles.slice(4,6));

test('98 gerichtete Rollenpaare mit gleicher und anderer Klasse: Profil und direkte Personenauswahl', async () => {
  for (const role of roles) {
    const who = 'a'+role;
    const contacts = await ok(who, '/message-contacts');
    for (const prefix of ['a','b']) for (const other of roles) {
      const target = prefix+other;
      const manages = staff.has(role) && (prefix==='a'|| !school.has(role));
      const allowed = manages || who===target || (role==='eltern' && target==='aschueler');
      const expected = pupils.has(other) ? (allowed ? 200 : 403) : 404;
      const result = await send(who, '/students/'+target+'/profile');
      assert.equal(result.status,expected,who+' Profil '+target);
      if (expected===200) assert.equal(result.data.student.id,target);
      assert.equal((contacts.people||[]).some(p=>p.id===target),manages && !staff.has(other),who+' Direktkontakt '+target);
    }
  }
});

test('95 Rollenmengen, 304 aktive Rollen, Wechsel und Klassenrechte', async () => {
  const members = roles.map(r=>db.all('users').find(u=>u.id==='a'+r));
  let sets=0, contexts=0, switches=0;
  try {
    for(const mask of range(128).slice(1)) {
      const group = members.filter((u,i)=>mask & (1<<i));
      if(group.filter(u=>pupils.has(u.role)).length>1) continue;
      sets++;
      for(const u of members) u.linkedAccountIds=group.includes(u) ? group.filter(v=>v!==u).map(v=>v.id) : [];
      for(const u of group) {
        contexts++;
        const linked=await ok(u.id,'/me/linked-accounts');
        assert.deepEqual(linked.accounts.map(x=>x.id).sort(),[...u.linkedAccountIds].sort());
        for(const c of ['a','b']){
          const accessible=staff.has(u.role)&&(c==='a'||!school.has(u.role)) && !(c==='a' && u.role!=='super_admin' && group.some(x=>pupils.has(x.role)));
          assert.equal((await send(u.id,'/classes/'+c+'/roster')).status,accessible?200:403,mask+' '+u.id+' '+c);
        }
        const original=cookies.get(u.id);
        for(const id of u.linkedAccountIds) {
          switches++;
          const next=await ok(u.id,'/me/switch/'+id,{});
          assert.equal(next.user.id,id);
          const dashboard=await ok(u.id,'/dashboard');
          assert.equal(dashboard.user.id,id);
          cookies.set(u.id,original);
        }
      }
    }
  } finally { for(const u of members) u.linkedAccountIds=[]; }
  assert.deepEqual([sets,contexts,switches],[95,304,800]);
});

test('Korrektur und Prüfungsfreigabe je Rolle und Klassenzuordnung', async () => {
  const teacher='aklassenlehrer', pupil='aschueler';
  for(const prefix of ['a','b']) for(const role of roles) {
    const who=prefix+role;
    const task=(await ok(teacher,'/assignments',{classId:'a',title:'Lesen',type:'text'})).assignment;
    const sub=(await ok(pupil,'/assignments/'+task.id+'/submit',{text:'Antwort'})).submission;
    const feedback=await send(who,'/submissions/'+sub.id+'/review',{outcome:'passed',revision:sub.revision??0});
    assert.equal(feedback.status,prefix==='a' && ['klassenlehrer','vertretung'].includes(role)?200:403,who+' Korrektur');
    const {exam}=await ok(teacher,'/exams',{classId:'a',title:'Test',questions:[{type:'text',prompt:'Frage',points:2}]});
    const url='/exams/'+exam.id;
    await ok(teacher,url+'/publish',{});
    const {attempt}=await ok(pupil,url+'/attempt',{});
    await ok(pupil,url+'/submit',{answers:[{questionId:'q0',text:'Antwort'}]});
    const grade=await send(who,'/attempts/'+attempt.id+'/grade',{awarded:{q0:1},release:true,revision:0});
    assert.equal(grade.status,staff.has(role)&&(prefix==='a'||!school.has(role))?200:403,who+' Freigabe');
  }
});

async function newReport(name) {
  const {period}=await ok('aleitung','/report-periods',{name});
  const {report}=await ok('aklassenlehrer','/reports',{studentId:'aschueler',periodId:period.id});
  return '/reports/'+report.id;
}

test('Zeugnisfreigabe in beiden Klassen für jede Rolle', async () => {
  for(const prefix of ['a','b']) for(const role of roles) {
    const who=prefix+role;
    const url=await newReport('Zeugnis '+who);
    const result=await send(who,url,{status:'released'},'PATCH');
    const allowed=['leitung','super_admin'].includes(role)||who==='aklassenlehrer';
    assert.equal(result.status,allowed?200:403,who);
    assert.equal((await ok('aklassenlehrer',url)).report.status==='released',allowed);
  }
});

test('Interessenkonflikte nach regulärer Vergabe einer zusätzlichen Lehrerrolle erheben', async t => {
  const teacher='aklassenlehrer', pupil='aschueler';
  for(const person of ['aeltern',pupil]) {
    const {account}=await ok('asuper_admin','/admin/users/'+person+'/roles',{role:'klassenlehrer',classIds:['a']});
    const {assignment}=await ok(teacher,'/assignments',{classId:'a',title:'Lesen',type:'text'});
    const {submission}=await ok(pupil,'/assignments/'+assignment.id+'/submit',{text:'Antwort'});
    const {exam}=await ok(teacher,'/exams',{classId:'a',title:'Test',questions:[{type:'text',prompt:'Frage',points:2}]});
    const url='/exams/'+exam.id;
    await ok(teacher,url+'/publish',{});
    const {attempt}=await ok(pupil,url+'/attempt',{});
    await ok(pupil,url+'/submit',{answers:[{questionId:'q0',text:'Antwort'}]});
    const reportUrl=await newReport('Rollenwechsel '+person);
    const original=cookies.get(person);
    try {
      const switched=await ok(person,'/me/switch/'+account.id,{});
      assert.equal(switched.user.id,account.id);
      const review=await send(person,'/submissions/'+submission.id+'/review',{outcome:'passed',revision:submission.revision??0});
      const grade=await send(person,'/attempts/'+attempt.id+'/grade',{awarded:{q0:1},release:true,revision:0});
      const release=await send(person,reportUrl,{status:'released'},'PATCH');
      t.diagnostic('Interessenkonflikt '+person+' Hausaufgabe '+review.status+' Prüfung '+grade.status+' Zeugnis '+release.status);
      for(const response of [review,grade,release]) assert.equal(response.status,403);
      if(release.status===200) assert.equal((await ok(teacher,reportUrl)).report.status,'released');
    } finally { cookies.set(person,original); }
  }
});
