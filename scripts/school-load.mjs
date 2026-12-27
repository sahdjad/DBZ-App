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
    const p = spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--isolated'],{
      cwd:dir,stdio:'inherit',env:{HOME:dir,DBZ_DATA_DIR:dir,JWT_SECRET:randomUUID(),PUSH_DISABLED:'1',TZ:'Europe/Berlin'},
    });
    process.exitCode = p.status ?? 1;
  } finally { rmSync(dir,{recursive:true,force:true}); }
} else {
  assert.equal(process.cwd(),process.env.DBZ_DATA_DIR);
  assert.ok(process.cwd().startsWith(join(tmpdir(),'dbz-load-')));
  const {createApp} = await import('../server/app.js');
  const {db} = await import('../server/store.js');
  const {issueToken} = await import('../server/auth.js');
  const {DEFAULT_ORG} = await import('../server/content.js');
  db.insert('organizations',{...DEFAULT_ORG});
  const users = Array.from({length:500},(_,i)=>{
    const classId='k'+Math.floor(i/20);
    if(i%20===0) db.all('classes').push({id:classId,name:classId,active:true,weekday:1,startTime:'10:00',endTime:'11:00'});
    const u={id:'s'+i,name:'Demo '+i,role:'schueler',status:'active',classIds:[classId],createdAt:new Date().toISOString()};
    db.all('users').push(u);
    let cookie;
    issueToken({cookie:(k,v)=>{cookie=k+'='+v;}},u);
    return {cookie,id:u.id};
  });
  const server=createApp().listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  try {
    for(const n of [100,250,500]){
      const start=performance.now();
      const results=await Promise.allSettled(users.slice(0,n).map(async ({id,cookie})=>{
        const t=performance.now();
        const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/dashboard',{headers:{cookie},signal:AbortSignal.timeout(60000)});
        assert.equal(r.status,200);
        assert.equal((await r.json()).user.id,id);
        return Math.round(performance.now()-t);
      }));
      const times=results.filter(r=>r.status==='fulfilled').map(r=>r.value).sort((a,b)=>a-b);
      console.log(JSON.stringify({n,errors:n-times.length,p50ms:times[Math.ceil(times.length*.5)-1],p95ms:times[Math.ceil(times.length*.95)-1],totalMs:Math.round(performance.now()-start)}));
      if(times.length!==n){ console.error(results.find(r=>r.status==='rejected').reason.message);process.exitCode=1; }
    }
  } finally { server.close();server.closeAllConnections(); }
}
