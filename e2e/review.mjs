// Isolierte Wegwerf-Demo. Die Tests schreiben Daten und dürfen nie live laufen.
import { chromium } from 'playwright-core';
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Die Fristen im Test werden mit derselben Ortszeit wie im Browser berechnet,
// auch wenn der Rechner des Testlaufs auf UTC eingestellt ist.
const schoolTZ = 'Europe/Berlin';
process.env.TZ = schoolTZ;
const tmp = mkdtempSync(join(tmpdir(), 'dbz-browser-'));
const server = spawn(process.execPath, ['--input-type=module', '-e', `
  import './server/tz.js';
  import { initStore } from './server/store.js';
  import { seed } from './server/seed.js';
  import { createApp } from './server/app.js';
  await initStore();
  await seed();
  const server = createApp().listen(0, '127.0.0.1', () => console.log('PORT=' + server.address().port));
`], {
  env: { PATH: process.env.PATH, HOME: tmp, TZ: schoolTZ, DBZ_DATA_DIR: tmp },
  cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'],
});
const errors = [];
let base, browser;
const pageFor = async (role, width = 1260, autoDismiss = true) => {
  const ctx = await browser.newContext({ locale: 'de-DE', timezoneId: schoolTZ, deviceScaleFactor: 3, viewport: { width, height: 956 }, serviceWorkers: 'block' });
  await ctx.route('**/*', (route) => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  if (role) {
    const login = await ctx.request.post(base + '/api/auth/login', { data: { email: role + '@dbz.de', password: 'demo1234' } });
    assert.ok(login.ok(), 'Login ' + role);
  }
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (err) => errors.push(err.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push(m.text()); });
  for (const name of autoDismiss ? ['Später', 'Überspringen', 'Zustimmen'] : []) {
    const btn = p.getByRole('button', { name, exact: true }).first();
    await p.addLocatorHandler(btn, async () => {
      // Beim Seitenwechsel kann die Einführung schon vor dem Klick verschwinden.
      // Ein weiterhin sichtbarer, blockierter Knopf bleibt ein Testfehler.
      try { await btn.click({ timeout: 1800 }); }
      catch (error) {
        if (error.name !== 'TimeoutError' || await btn.isVisible()) throw error;
      }
    });
  }
  return p;
};
const screenshot = async (p, name) => {
  if (process.env.QA_SHOTS) await p.screenshot({ path: join(process.env.QA_SHOTS, name + '.png'), animations: 'disabled' });
};
const go = (p, route) => p.goto(base + '/#/' + route, { waitUntil: 'domcontentloaded' });
const button = (p, name) => p.getByRole('button', { name, exact: typeof name === 'string' }).first();
const click = (p, name) => button(p, name).click();
try {
  for await (const line of createInterface({ input: server.stdout })) {
    if (/^PORT=\d+$/.test(line)) { base = 'http://127.0.0.1:' + line.slice(5); break; }
  }
  assert.ok(base, 'Demo konnte nicht starten');
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || '/usr/bin/chromium' });


  const p=await pageFor('lehrer',440);
  const a=await pageFor('schueler',440);

  const wav=Buffer.alloc(80044,128);
  Buffer.from('524946464403000057415645666d74201000000001000100401f0000401f0000010008006461746120030000','hex').copy(wav);
  wav.writeUInt32LE(80036,4);wav.writeUInt32LE(80000,40);
  for(let i=0;i<80000;i++)wav[44+i]=128+Math.round(Math.sin(i*.18)*100*Math.abs(Math.sin(i*.00041)*Math.cos(i*.00013)));
  await go(a,'aufgaben/asg_demo');
  await a.locator('input[type=file]').first().waitFor({state:'attached'});
  await a.locator('input[type=file]').first().setInputFiles({name:'Test.wav',mimeType:'audio/wav',buffer:wav});
  await a.context().setOffline(true);
  await a.getByText(/Offline. Lass/).waitFor();
  assert.ok(await button(a,'Abgeben').isDisabled());
  await a.context().setOffline(false);
  await a.getByText(/Offline. Lass/).waitFor({state:'hidden'});
  assert.equal(await a.locator('input[type=file]').first().evaluate(e=>e.files.length || document.querySelectorAll('audio').length)>0,true);
  console.log('Offline OK');
  const sent = a.waitForResponse(r=>r.url().endsWith('/asg_demo/submit') && r.request().method()==='POST');
  await click(a,'Abgeben');
  assert.ok((await sent).ok());
  await go(p,'korrektur');
  await click(p,'Nur Audio');
  await click(p,/Yusuf/);
  await p.locator('audio').first().waitFor();
  await p.waitForTimeout(500);

  {
    await p.getByLabel('Tempo',{exact:true}).selectOption('0.75');
    const el=p.locator('audio').first();
    await el.evaluate(async e=>{await e.play(); e.pause();e.currentTime=8;});
    await click(p,'5 Sek. zurück');
    const [time,speed]=await el.evaluate(e=>[e.currentTime,e.playbackRate]);
    assert.ok(Math.abs(time-3)<0.1);assert.equal(speed,0.75);
    await click(p,'Wellenform anzeigen');
    await p.getByLabel('Wiedergabeposition').waitFor();
    await click(p,/Zeitmarke/);
    const field=p.locator('textarea').last();
    assert.match(await field.inputValue(),/0:03/);
    await field.pressSequentially('Hier noch einmal üben.');
    await field.blur();
    await p.locator('main').evaluate(el=>el.scrollTop=0);
    await p.waitForTimeout(600);
    await screenshot(p,'Audio'); console.log('Audio OK',time,speed);
  }
  const saved = p.waitForResponse(r=>r.url().endsWith('/review') && r.request().method()==='POST');
  await click(p,'Speichern');
  assert.ok((await saved).ok());
  await a.reload();
  await a.getByText(/0:03.*Hier noch einmal/).first().waitFor();
  console.log('Zeitmarke beim Schüler OK');
  const admin = await pageFor('admin',440);
  await go(admin,'admin?tab=settings');
  await admin.getByText('Fehlerdiagnose',{exact:true}).first().click();
  await admin.getByText(/P95 zeigt/).first().waitFor();
  console.log('Betriebsstatus OK');
  assert.deepEqual(errors,[]);
} finally {
  if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  await browser?.close();
  rmSync(tmp, { recursive: true, force: true });
}
