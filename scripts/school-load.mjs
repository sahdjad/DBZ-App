// Nur lokal. Eigener Prozess ohne geerbte Datenbank-, Mail- und Push-Konfiguration.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

if (!process.send && process.argv[2] !== '--isolated') {
  const dir = mkdtempSync(join(tmpdir(), 'dbz-load-'));
  try {
    const p = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--isolated'], {
      cwd: dir,
      stdio: 'inherit',
      env: {
        HOME: dir,
        DBZ_DATA_DIR: dir,
        JWT_SECRET: randomUUID(),
        PUSH_DISABLED: '1',
        TZ: 'Europe/Berlin',
      },
    });
    process.exitCode = p.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  assert.equal(process.cwd(), process.env.DBZ_DATA_DIR);
  assert.ok(process.cwd().startsWith(join(tmpdir(), 'dbz-load-')));
  const { createApp } = await import('../server/app.js');
  const { db } = await import('../server/store.js');
  const { issueToken } = await import('../server/auth.js');
  const { DEFAULT_ORG } = await import('../server/content.js');
  db.insert('organizations', { ...DEFAULT_ORG });
  const users = Array.from({ length: 1000 }, (_, i) => {
    const classId = 'k' + Math.floor(i / 40);
    if (i % 40 === 0)
      db.all('classes').push({
        id: classId,
        name: classId,
        active: true,
        weekday: 1,
        startTime: '10:00',
        endTime: '11:00',
      });
    const u = {
      id: 's' + i,
      name: 'Demo ' + i,
      role: 'schueler',
      status: 'active',
      classIds: [classId],
      createdAt: new Date().toISOString(),
    };
    db.all('users').push(u);
    let cookie;
    issueToken(
      {
        cookie: (k, v) => {
          cookie = k + '=' + v;
        },
      },
      u,
    );
    return { cookie, id: u.id };
  });
  const server = createApp().listen(0, '127.0.0.1');
  // Zwischen den Lastphasen blockiert die synchrone Erzeugung der Testdaten
  // den Event-Loop. Testverbindungen bis zur nächsten Phase offen halten.
  server.keepAliveTimeout = 30000;
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const {hashPassword}=await import('../server/auth.js');
    const {warmPasswordWorkers}=await import('../server/passwordCheck.js');
    warmPasswordWorkers();
    const pw=randomUUID();
    const passwordHash=await hashPassword(pw);
    const accounts=db.all('users').slice(0,8);
    const loginStart=performance.now();
    await Promise.all(accounts.map(async (u,i)=>{
      u.email='demo'+i+'@test.invalid';u.passwordHash=passwordHash;
      const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/auth/login',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:u.email,password:pw})});
      assert.equal(response.status,200);
      assert.equal((await response.json()).user.id,u.id);
    }));
    console.log(JSON.stringify({logins:accounts.length,totalMs:Math.round(performance.now()-loginStart)}));
    for (const n of [100, 250, 500, 1000]) {
      const start = performance.now();
      const results = await Promise.allSettled(
        users.slice(0, n).map(async ({ id, cookie }) => {
          const t = performance.now();
          const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/dashboard', {
            headers: { cookie },
            signal: AbortSignal.timeout(60000),
          });
          assert.equal(r.status, 200);
          assert.equal((await r.json()).user.id, id);
          return Math.round(performance.now() - t);
        }),
      );
      const times = results
        .filter((r) => r.status === 'fulfilled')
        .map((r) => r.value)
        .sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          n,
          errors: n - times.length,
          p50ms: times[Math.ceil(times.length * 0.5) - 1],
          p95ms: times[Math.ceil(times.length * 0.95) - 1],
          totalMs: Math.round(performance.now() - start),
        }),
      );
      if (times.length !== n) {
        console.error(results.find((r) => r.status === 'rejected').reason.message);
        process.exitCode = 1;
      }
    }
    const staff = Array.from({ length: 33 }, (_, i) => {
      const u = {
        id: 'staff' + i,
        name: 'Team ' + i,
        role: i < 30 ? 'klassenlehrer' : 'leitung',
        status: 'active',
        classIds: i < 30 ? ['k' + (i % 25)] : [],
        createdAt: new Date().toISOString(),
      };
      db.all('users').push(u);
      let cookie;
      issueToken(
        {
          cookie: (k, v) => {
            cookie = k + '=' + v;
          },
        },
        u,
      );
      return { id: u.id, cookie };
    });
    const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const code = 'SCH-' + randomUUID();
    db.all('school_days').push({
      id: 'day',
      date,
      code,
      startTime: '14:00',
      endTime: '17:00',
      lateAfterMinutes: 15,
    });
    for (const c of db.all('classes')) {
      db.all('sessions').push({
        id: c.id,
        classId: c.id,
        schoolDayId: 'day',
        date,
        status: 'active',
        scheduledStart: new Date(Date.now() - 16 * 60000).toISOString(),
        scheduledEnd: new Date(Date.now() + 3600000).toISOString(),
      });
    }
    const start = performance.now();
    const results = await Promise.all(
      [...users, ...staff, ...users.slice(0, 20)].map(async (u) => {
        const qr = u.id[0] === 's' && !u.id.startsWith('staff');
        const r = await fetch(
          'http://127.0.0.1:' + server.address().port + '/api/' + (qr ? 'checkin' : 'office'),
          {
            method: qr ? 'POST' : 'GET',
            headers: { cookie: u.cookie, 'content-type': 'application/json' },
            body: qr ? JSON.stringify({ token: code }) : undefined,
            signal: AbortSignal.timeout(90000),
          },
        );
        assert.equal(r.status, 200, u.id);
        const data = await r.json();
        if (qr) {
          assert.equal(data.status, 'late');
          assert.ok(data.minutesLate >= 16);
        } else assert.equal(data.classes.length, Number(u.id.slice(5)) >= 30 ? 25 : 1);
        return Math.round(performance.now() - start);
      }),
    );
    const rows = db.all('attendance');
    assert.equal(rows.length, 1000);
    const scans = db.all('audit_logs').filter(log => log.action === 'attendance.checkin');
    assert.equal(scans.length, rows.length);
    assert.deepEqual(new Set(scans.map(log => log.entityId)), new Set(rows.map(row => row.id)));
    assert.equal(new Set(rows.map((r) => r.studentId)).size, 1000);
    assert.ok(rows.every((r) => r.classId === 'k' + Math.floor(Number(r.studentId.slice(1)) / 40)));
    console.log(
      JSON.stringify({
        scans: 1020,
        teachers: 30,
        directors: 3,
        unique: rows.length,
        p95ms: results.sort((a, b) => a - b)[Math.ceil(results.length*0.95)-1],
        totalMs: Math.round(performance.now() - start),
      }),
    );
    // Vier abgeschlossene Wochen, je eine Stunde pro Klasse, plus heutiger QR-Lauf.
    const { schoolTick } = await import('../server/api.js');
    const parents = [];
    for (let i=0; i<200; i++) {
      const u = { id:'family'+i, name:'Familie '+i, role:'eltern', status:'active',
        childIds:users.slice(i*5,i*5+5).map(x=>x.id), familyReminders:i%2===0, classIds:[] };
      db.all('users').push(u);
      let cookie;
      issueToken({cookie:(k,v)=>{cookie=k+'='+v;}},u);
      parents.push({u,cookie});
    }
    const lastMonday = new Date(date+'T12:00:00');
    lastMonday.setDate(lastMonday.getDate() - ((lastMonday.getDay()+6)%7));
    for (let i=1;i<=4;i++) {
      const day=new Date(lastMonday);
      day.setDate(day.getDate()-2-7*(i-1));
      for (const c of db.all('classes')) {
        const sessionId=c.id+'w'+i;
        const expectedIds=users.slice(Number(c.id.slice(1))*40,Number(c.id.slice(1))*40+40).map(u=>u.id);
        db.all('sessions').push({id:sessionId,classId:c.id,status:'ended',date:day.toLocaleDateString('sv-SE'),expectedIds});
        expectedIds.forEach((studentId,j)=>{
          const status=['late','unexcused','excused','remote','left_early'][j%20] || 'present';
          db.all('attendance').push({id:sessionId+'_'+j,sessionId,classId:c.id,studentId,status,minutesLate:j===0?18:0});
        });
      }
    }
    schoolTick();
    schoolTick();
    assert.equal(db.all('class_weeks').length,25);
    const alerts=db.all('notifications').filter(n=>n.type==='family_weekly');
    assert.equal(alerts.length,50);
    assert.deepEqual(new Set(alerts.map(a=>a.userId)),new Set(parents.filter((_,i)=>i%4===0).map(p=>p.u.id)));
    const get=async (u,path,status=200)=>{
      const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{headers:{cookie:u.cookie}});
      assert.equal(r.status,status);
      return status===200?r.json():null;
    };
    for(let i=0;i<25;i++){
      for(let j=0;j<40;j++){
        db.all('school_plan').push({id:'lesson'+i+'-'+j,kind:'lesson',classId:'k'+i,
          date:new Date(Date.now()+j*7*86400000).toLocaleDateString('sv-SE'),start:'14:00',end:'14:45',
          teacher:staff[i].id,subject:'Fiqh',topic:'Einführung',progress:'Intern',version:1});
      }
    }
    const planStart=performance.now();
    const planTimes=await Promise.all([...staff,...parents].map(async actor=>{
      const {groups}=await get(actor,'plan');
      const family=!!actor.u;
      assert.equal(groups.length,!family && staff.indexOf(actor)>=30?25:1);
      for(const group of groups){
        assert.equal(group.items.length,40);
        assert.ok(group.items.every(x=>family?x.progress===undefined:x.progress==='Intern'));
        if(family)assert.equal(group.children.length,5);
      }
      return Math.round(performance.now()-planStart);
    }));
    planTimes.sort((a,b)=>a-b);
    console.log(JSON.stringify({schoolPlan:1000,requests:planTimes.length,p95ms:planTimes[Math.ceil(planTimes.length*.95)-1]}));
    for(const director of staff.slice(30)) assert.equal((await get(director,'office')).people,1000);
    for(const [i,t] of staff.slice(0,25).entries()){
      const {rows}=await get(t,'learning/k'+i);
      assert.equal(rows.length,40);
      const count = Math.min(4,Math.floor((27-(new Date(date+"T12:00:00").getDay()+6)%7-2)/7)+1);
      assert.equal(rows.find(r=>r.id==="s"+(i*40)).current.minutes,18*count + db.all('attendance').find(a=>a.studentId==='s'+(i*40)).minutesLate);
      await get(t,'learning/k'+((i+1)%25),403);
    }
    for(const p of parents) {
      await get(p,'office',403);
      assert.equal((await get(p,'learning-work')).enabled,p.u.familyReminders);
      assert.equal((await get(p,'notifications')).items.some(n=>n.type==='family_weekly'),alerts.some(a=>a.userId===p.u.id));
    }
    // 36 weitere abgeschlossene Samstage und fünf verschiedene Klassen je Familie.
    for(let i=5;i<=40;i++){
      const day=new Date(lastMonday);
      day.setDate(day.getDate()-2-7*(i-1));
      for(const [k,c] of db.all('classes').entries()){
        const sessionId=c.id+'w'+i;
        const expectedIds=users.slice(k*40,k*40+40).map(u=>u.id);
        db.all('sessions').push({id:sessionId,classId:c.id,status:'ended',date:day.toLocaleDateString('sv-SE'),expectedIds});
        expectedIds.forEach((studentId,j)=>{
          const status=['late','unexcused','excused','remote','left_early'][(j+i)%20]||'present';
          db.all('attendance').push({id:sessionId+'_'+j,sessionId,classId:c.id,studentId,status,minutesLate:status==='late'?i:0});
        });
      }
    }
    const records=db.all('attendance').filter(a=>a.sessionId.includes('w'));
    assert.equal(new Set(records.map(a=>a.sessionId+':'+a.studentId)).size,40000);
    await Promise.all(parents.map(async(actor,i)=>{
      actor.u.childIds=Array.from({length:5},(_,k)=>users[i+200*k].id);
      const {groups}=await get(actor,'plan');
      assert.equal(groups.length,5);
      assert.deepEqual(new Set(groups.flatMap(g=>g.children.map(s=>s.id))),new Set(actor.u.childIds));
      assert.ok(groups.every(g=>g.children.length===1 && g.items.length===40 && g.items.every(x=>x.progress===undefined)));
    }));
    await Promise.all(staff.map(async(t,i)=>{
      if(i>=30)assert.equal((await get(t,'office')).people,1000);
      else assert.equal((await get(t,'learning/k'+i%25)).rows.length,40);
    }));
    console.log(JSON.stringify({weeks:40,records:records.length,familiesAcrossFiveClasses:parents.length,storageBytes:Buffer.byteLength(JSON.stringify(records))}));
    console.log(JSON.stringify({weeks:4,classes:25,entries:4000,families:200,weeklySummaries:25,alerts:alerts.length}));
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
