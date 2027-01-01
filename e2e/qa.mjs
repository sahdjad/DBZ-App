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
const results = [];
const errors = [];
let base;
let browser;
const run = async (label, fn) => {
  try {
    await fn();
    results.push(true);
    console.log('PASS', label);
  } catch (error) {
    results.push(false);
    console.error('FAIL', label, error.message.slice(0, 550));
    process.exitCode = 1;
  }
};
const pageFor = async (role, width = 1260, autoDismiss = true) => {
  const ctx = await browser.newContext({ locale: 'de-DE', timezoneId: schoolTZ, viewport: { width, height: 812 }, serviceWorkers: 'block' });
  await ctx.route('**/*', (route) => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  if (role) {
    const login = await ctx.request.post(base + '/api/auth/login', { data: { email: role + '@dbz.de', password: 'demo1234' } });
    assert.ok(login.ok(), 'Login ' + role);
  }
  const p = await ctx.newPage();
  p.setDefaultTimeout(5800);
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
const tab = (p, name) => p.getByRole('tab', { name, exact: true }).click();
const see = (p, text, timeout = 5800) => p.getByText(text, { exact: typeof text === 'string' }).first().waitFor({ timeout });
const get = async (p, path) => {
  const r = await p.request.get(base + '/api/' + path);
  assert.ok(r.ok(), path + ' ' + r.status());
  return r.json();
};
const save = async (p, path, action, method = 'POST') => {
  const [r] = await Promise.all([
    p.waitForResponse((response) => response.request().method() === method && new URL(response.url()).pathname.endsWith(path)),
    action(),
  ]);
  assert.ok(r.ok(), path + ' ' + r.status() + ' ' + (await r.text()).slice(0, 90));
  return r.json();
};
const absence = async (p) => {
  await go(p, 'abwesenheit');
  await p.locator('textarea').first().fill('لن يستطيع ابني الحضور اليوم بسبب المرض الشديد');
  const { request } = await save(p, '/absence-requests', () => click(p, 'Antrag senden'));
  await see(p, 'Wartet');
  return request;
};

try {
  for await (const line of createInterface({ input: server.stdout })) {
    if (/^PORT=\d+$/.test(line)) { base = 'http://127.0.0.1:' + line.slice(5); break; }
  }
  assert.ok(base, 'Demo konnte nicht starten');
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || '/usr/bin/chromium' });
  // Unabhängiger Durchgang mit frischer Klassenbelegung, da er die erste Stunde verändert.
  if (process.env.QA_MUSHAF === '1') {
    await run('Seiten 601 bis 604 bleiben vollständig zwischen den Leisten sichtbar', async () => {
      const reader = await pageFor('schueler', 390);
      reader.setDefaultTimeout(18000);
      try {
        await reader.addInitScript(() => {
          localStorage.setItem('dbz-mushaf-hint', '1');
          localStorage.setItem('dbz-mushaf-page:user_yusuf:read', '601');
        });
        await go(reader, 'quran');
        await click(reader, /Muṣḥaf öffnen/);
        for (let n = 601; n <= 604; n++) {
          if (n > 601) await reader.keyboard.press('ArrowLeft');
          const sheet = reader.locator('.mushaf-pane:not([aria-hidden]) article[data-page="' + n + '"] .mushaf-lines');
          await sheet.waitFor();
          await reader.getByText(/Warte auf Verbindung/).waitFor({state:"hidden", timeout:15000});
          await reader.waitForTimeout(600);
          const bounds = await sheet.evaluate(el => {
            const top = document.querySelector('.mushaf-bar.top-0').getBoundingClientRect().bottom;
            const bottom = document.querySelector('.mushaf-bar.bottom-0').getBoundingClientRect().top;
            const rect = el.getBoundingClientRect();
            return [rect.top - top, bottom - rect.bottom];
          });
          await screenshot(reader, 'Mushaf-' + n);
          assert.ok(bounds.every(x => x >= -1), 'Seite ' + n + ', Abstände ' + bounds);
        }
      } finally { await reader.context().close(); }
    });
  } else if(process.env.QA_SCHOOL_DAY==='1'){
  await run('Klassenliste zeigt auch nach erneutem Laden nur einen Anmeldelink', async () => {
    const p = await pageFor('lehrer', 820);
    try {
      await go(p,'klassenliste');
      for (let i=0; i<2; i++) {
        await p.getByText('Yusuf', {exact:true}).first().waitFor();
        const invite = p.getByRole('button', {name:/Anmeldelink für/});
        await invite.click();
        assert.equal(await invite.count(), 1);
        assert.equal(await invite.getAttribute('aria-expanded'), 'true');
        await invite.click();
        await screenshot(p, 'Klassenliste');
        if (!i) await p.reload();
      }
    } finally { await p.context().close(); }
  });
  await run('Anwesenheit filtern und die vollständige Liste wieder öffnen', async () => {
    const p = await pageFor('lehrer', 375);
    try {
      await go(p, 'unterricht');
      const group = p.getByRole('radiogroup', {name:/Status von Yusuf/});
      await group.waitFor();
      const search = p.getByRole('searchbox', {name:'Schüler suchen'});
      await search.fill('  YUSUF ');
      await group.waitFor();
      await search.fill('xyz-kein-treffer');
      await group.waitFor({state:'hidden'});
      await click(p, 'Alle anzeigen');
      await group.waitFor();
      await p.setViewportSize({width:1280, height:800});
      await p.getByLabel('Anwesenheit filtern').selectOption('pending');
      await p.getByLabel('Anwesenheit filtern').selectOption('all');
      await group.waitFor();
      assert.equal(await p.locator('main').evaluate(el => el.scrollWidth - el.clientWidth), 0);
    } finally { await p.context().close(); }
  });
  await run('Verbindungsabbruch bei Regeln und Unterrichtstagen lässt die Anwesenheit bedienbar', async () => {
    const p = await pageFor('lehrer', 390);
    const ctx = p.context();
    const paths = /\/api\/classes(?:\/[^/]+\/sessions)?$/;
    const pending = [];
    let interrupt = true;
    try {
      await p.route(paths, async route => {
        if (!interrupt) return route.continue();
        pending.push(route);
      });
      await go(p, 'unterricht');
      const group = p.getByRole('radiogroup', { name: /Status von Yusuf/ });
      await group.waitFor();
      for (let i=0; i<100 && pending.length<2; i++) await p.waitForTimeout(50);
      assert.equal(pending.length, 2);
      await ctx.setOffline(true);
      interrupt = false;
      await Promise.all(pending.map(r => r.abort('internetdisconnected')));
      const notice = p.getByText('Verbindung unterbrochen. Dieser Bereich ist nicht aktuell.');
      await notice.nth(1).waitFor();
      assert.ok(await group.getByRole('radio', { name: 'Da' }).isEnabled());
      await ctx.setOffline(false);
      await notice.first().waitFor({ state: 'detached' });
      await group.waitFor();
      await p.getByText('Wochentag', {exact:true}).first().waitFor({state:'attached'});
    } finally { await ctx.close(); }
  });
  await run('Offline erfasste Anwesenheit synchronisiert ohne fremde Korrektur zu überschreiben',async()=>{
    const p=await pageFor('lehrer',390);
    try {
      await go(p,'unterricht');
      const group=p.getByRole('radiogroup',{name:/Status von Yusuf/});
      await group.waitFor();
      const session=(await get(p,'sessions/today')).sessions[0].id;
      const path='/sessions/'+session+'/attendance';
      const row=async()=>(await get(p,path.slice(1))).attendance.find(s=>s.studentId==='user_yusuf');
      await p.context().setOffline(true);
      await group.getByRole('radio',{name:'Da'}).click();
      await see(p,/1 vorgemerkt/);
      await p.getByText(/1 vorgemerkt/).scrollIntoViewIfNeeded();await screenshot(p,'Offline');
      await save(p,path,()=>p.context().setOffline(false));
      assert.equal((await row()).status,'present');
      await p.getByText(/1 vorgemerkt/).waitFor({state:'hidden'});
      await p.context().setOffline(true);
      await group.getByRole('radio',{name:'Spät'}).click();
      await see(p,/1 vorgemerkt/);
      const other=await pageFor('lehrer');
      const current=(await get(other,path.slice(1))).attendance.find(s=>s.studentId==='user_yusuf');
      const update=await other.request.post(base+'/api'+path,{data:{studentId:current.studentId,status:'excused',version:current.version}});
      assert.ok(update.ok());
      await other.context().close();
      const rsp=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith(path));
      await p.context().setOffline(false);
      assert.equal((await rsp).status(),409);
      assert.equal((await row()).status,'excused');
      await click(p,'Verwerfen');
    }finally{await p.context().close();}
  });
  await run('Verschlüsselte Anwesenheit nach Schließen im selben Browser wiederherstellen',async()=>{
    const p=await pageFor('lehrer',390);
    const ctx=p.context();
    try{
      const session=(await get(p,'sessions/today')).sessions[0].id;
      const path='/sessions/'+session+'/attendance';
      await go(p,'unterricht');
      const group=p.getByRole('radiogroup',{name:/Status von Yusuf/});
      await group.waitFor();
      await ctx.setOffline(true);
      await group.getByRole('radio',{name:'Da'}).click();
      await see(p,/Verschlüsselt auf diesem Gerät/);
      const stored=await p.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.startsWith('dbz:attendance:')));
      assert.equal(stored.length,1);
      assert.ok(!JSON.stringify(stored).includes('user_yusuf'));
      await p.close();
      await ctx.setOffline(false);
      const reopened=await ctx.newPage();
      await go(reopened,'unterricht');
      await see(reopened,/1 vorgemerkt/,15000);
      await save(reopened,path,()=>click(reopened,'Jetzt abgleichen'));
      await reopened.getByText(/1 vorgemerkt/).waitFor({state:'hidden'});
      assert.equal(await reopened.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('dbz:attendance:')).length),0);
      assert.equal((await get(reopened,path.slice(1))).attendance.find(s=>s.studentId==='user_yusuf').status,'present');
    }finally{await ctx.close();}
  });
  await run('Lehrkraft erfasst Gespräch, legt Serie an und sieht den Kalendereintrag',async()=>{
    const p=await pageFor('lehrer',390);
    try {
      await go(p,'schulbetrieb?ansicht=lernen');
      await p.locator('summary').filter({hasText:'Yusuf'}).first().click();
      await p.locator('details.learning-person[open] summary').filter({hasText:'Elterngespräche'}).first().click();
      await p.locator('input[name=date]:visible').first().fill(new Date().toLocaleDateString('sv-SE'));
      await p.locator('textarea[name=agreement]:visible').fill('Gemeinsam wiederholen');
      await save(p,'/meeting',()=>click(p,'Gespräch dokumentieren'));
      await see(p,/Gemeinsam wiederholen/);
      await go(p,'schulplan');
      await p.getByText('Stunde planen',{exact:true}).click();
      await p.locator('input[name=subject]').fill('Arabisch');
      await p.locator('input[name=weeks]').fill('4');
      const saved=await save(p,'/plan/class_3',()=>click(p,'Speichern'));
      assert.equal(saved.count,4);
      await see(p,/Arabisch · Serie/);
      await screenshot(p,'Serie');
      await go(p,'kalender');
      await see(p,'Zum Plan');
      await screenshot(p,'Kalender29');
    }finally{await p.context().close();}
  });
  } else {
  await run('Profilfilter und Bilanz', async()=>{
    const p=await pageFor('eltern',390), l=await pageFor('leitung',820);
    try{
      await go(p,'profil/user_yusuf');
      await see(p,'Unterrichtsverlauf');
      await tab(p,'Verspätet');
      await p.getByText('Unterrichtsverlauf').scrollIntoViewIfNeeded();
      await screenshot(p,'Verlauf');
      await tab(p,'Fehlzeiten');
      await go(l,'schulbetrieb?ansicht=year');
      await l.locator('summary.school-row').filter({hasText:'Klasse 3'}).first().click();
      await see(l,'Bilanz im Schuljahr');
      await screenshot(l,'Jahresbilanz');
    }finally{await p.context().close();await l.context().close();}
  });
  await run('Schulplan mit Klassenbuch und Familienbuchung', async()=>{
    const t=await pageFor('lehrer',390), s=await pageFor('schueler',390), p=await pageFor('eltern',390);
    try{
      await go(t,'schulplan');
      await t.getByText('Stunde planen',{exact:true}).click();
      await t.locator('input[name=subject]').fill('Fiqh');
      await t.locator('textarea[name=topic]').fill('Gebetszeiten');
      await t.locator('textarea[name=progress]').fill('Interne Lernnotiz');
      await save(t,'/plan/class_3',()=>click(t,'Speichern'));
      await tab(t,'Klassenbuch');
      await see(t,/Intern · Interne Lernnotiz/);
      await go(s,'schulplan');
      await see(s,'Gebetszeiten');
      assert.ok(!(await s.locator('main').innerText()).includes('Interne Lernnotiz'));
      await screenshot(s,'Stundenplan');
      await tab(t,'Sprechzeiten');
      await t.getByText('Gespräch anbieten',{exact:true}).click();
      await t.locator('input[name=date]').fill(new Date(Date.now()+3*86400000).toLocaleDateString('sv-SE'));
      await t.locator('input[name=start]').fill('16:00');
      await t.locator('input[name=end]').fill('16:15');
      const slot=await save(t,'/plan/class_3',()=>click(t,'Speichern'));
      await go(p,'schulplan');
      await tab(p,'Sprechzeiten');
      await save(p,'/plan/class_3/'+slot.id,()=>click(p,'Termin buchen'),'PATCH');
      await see(p,/Gebucht für Yusuf/);
      await t.reload();
      await tab(t,'Sprechzeiten');
      await see(t,/Gespräch für Yusuf/);
    }finally{for(const page of [t,s,p])await page.context().close();}
  });
  await run('Schulbetrieb, Kalender und Quiz im Unterricht', async()=>{
    const p=await pageFor('lehrer',390),s=await pageFor('schueler',390);
    try {
      await go(p,'schulbetrieb');await see(p,/Aktuell vor Ort/);await screenshot(p,'Schulbetrieb');
      await go(p,'kalender');await p.locator('.dbz-calendar').waitFor();await p.waitForTimeout(500);await screenshot(p,'Kalender');
      await go(p,'quiz');await click(p,'Neue Runde');
      await p.getByPlaceholder('Titel der Runde').fill('Arabisch · Grundwortschatz');
      await p.getByPlaceholder('Frage 1').fill('Was bedeutet كتاب?');
      await p.getByPlaceholder('Antwort 1').fill('Buch');
      await p.getByPlaceholder('Antwort 2').fill('Stift');
      await click(p,'Für Klasse öffnen');await click(p,'Start');
      await go(s,'quiz');await click(s,/Arabisch · Grundwortschatz/);await click(s,'Mitmachen');
      await see(s,/Was bedeutet/);await screenshot(s,'Quiz');await click(s,/A · Buch/);await see(s,'Antwort gespeichert');
    }finally{await p.context().close();await s.context().close();}
  });
  await run('PDF aus Fach öffnen und mit beiden Zurück-Funktionen zurückkehren', async () => {
    const teacher = await pageFor('lehrer',390);
    const pupil = await pageFor('schueler',390);
    const parent = await pageFor('eltern',390);
    try {
      const {default:pdf}=await import('../client/node_modules/pdf-lib/cjs/index.js');
      const doc=await pdf.PDFDocument.create();
      for(let i=1;i<=2;i++) doc.addPage().drawText('Arbeitsblatt Seite '+i,{x:40,y:700});
      await go(teacher,'materialien');
      await click(teacher,'Neuer Block');
      await teacher.getByPlaceholder(/Biografie/).fill('Arbeitsblatt DBZ');
      await teacher.getByPlaceholder(/Vorschlag antippen/).fill('Testfach');
      await teacher.locator('main input[type=file]').first().setInputFiles({name:'Blatt.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
      await save(teacher,'/materials',()=>click(teacher,'Teilen'));
      for(const reader of [pupil,parent]){
        await go(reader,'materialien');
        await click(reader,/Testfach/);
        for(const back of ['App','Browser']){
          await click(reader,/Blatt.pdf/);
          await reader.locator('canvas').first().waitFor({timeout:15000});
          if(back==='Browser') await reader.goBack();
          else await reader.getByText('Zurück',{exact:true}).last().click();
          await reader.locator('canvas').first().waitFor({state:'hidden'});
          await see(reader,/Arbeitsblatt DBZ/);
        }
        await click(reader,'Alle Fächer');
        await click(reader,/Testfach/);
        await see(reader,/Arbeitsblatt DBZ/);
      }
    } finally { await Promise.all([teacher,pupil,parent].map(p=>p.context().close())); }
  });
  await run('Spielpunkte im Schüler- und Elternkonto',async()=>{
    const teacher=await pageFor('lehrer',390);
    const pupil=await pageFor('schueler',390);
    const parent=await pageFor('eltern',390);
    try{
      await go(teacher,'aktivitaeten');
      await teacher.locator('#akt-schueler').selectOption('user_yusuf');
      await teacher.locator('#akt-titel').fill('Testspiel Punkte');
      await teacher.locator('#akt-kategorie').selectOption('spiel');
      await teacher.locator('#akt-punkte').fill('8');
      await teacher.locator('#akt-max').fill('10');
      await save(teacher,'/activities',()=>click(teacher,'Hinzufügen'));
      for(const p of [pupil,parent]){
        await go(p,'aktivitaeten');
        await see(p,'Testspiel Punkte');
        await see(p,/8\/10/);
      }
    }finally{await Promise.all([teacher,pupil,parent].map(p=>p.context().close()));}
  });
  await run('Anmelden, abmelden und Browser zurück',async()=>{
    const p=await pageFor(null,375);
    try{
      await go(p,'login');
      await p.getByPlaceholder('name@dbz.de').fill('schueler@dbz.de');
      await p.locator('input[type=password]').first().fill('demo1234');
      await click(p,'Anmelden');
      await p.waitForURL(/dashboard/);
      await go(p,'mehr');
      await p.getByText('Abmelden',{exact:true}).last().click();
      await p.waitForURL(/login/);
      await p.goBack();
      await p.getByPlaceholder('name@dbz.de').waitFor();
      assert.ok(p.url().includes('login'));
    } finally {await p.context().close();}
  });
  const a = await pageFor('admin');
  const l = await pageFor('leitung');
  const t = await pageFor('lehrer');
  const e = await pageFor('eltern');
  const s = await pageFor();
  const rep = await pageFor('sprecher', 393);
  let token, id, request;
  await run('Leitung lädt einen Schüler ein', async () => {
    await go(l, 'admin');
    await tab(l, 'Einladungen');
    await l.locator('main select').nth(1).selectOption('class_3');
    const data = await save(l, '/admin/invites', () => click(l, 'Einladung erstellen'));
    token = data.token;
    assert.ok(token && (await l.locator('input[readonly]').first().inputValue()).includes(token));
  });
  await run('Schüler registriert sich mit Profil und Zustimmung', async () => {
    await go(s, 'registrieren?token=' + token);
    await see(s, /Schüler.*Klasse 3/);
    const form = s.locator('form');
    await form.locator('[type=email]').first().fill('qa.schueler@example.org');
    await form.locator('[type=password]').fill('DemoStart2026!');
    await form.locator('[type=date]').fill('2004-10-25');
    await form.locator('select').first().selectOption({ index: 1 });
    const text = form.locator('input:not([type]),input[type=text]');
    for (const [i, v] of ['Testschüler', 'QA', 'Beispielweg', '25', '12345', 'Musterstadt'].entries()) await text.nth(i).fill(v);
    await form.locator('[type=tel]').first().fill('03012345678');
    for (const box of await form.locator('input[type=checkbox]').all()) await box.check();
    const d = await save(s, '/auth/register', () => form.locator('button[type=submit]').click());
    id = d.user.id;
    await s.waitForURL(/#\/dashboard/);
    await see(s, 'Testschüler QA');
  });
  await run('Verbrauchter Einladungslink erklärt den nächsten Schritt', async () => {
    const p = await pageFor();
    await go(p, 'registrieren?token=' + token);
    await see(p, /Einladung ist aufgebraucht/);
    await p.context().close();
  });
  await run('Schüler lädt eine Datei hoch und öffnet die gespeicherte Abgabe', async () => {
    await go(s, 'aufgaben');
    await s.getByText(/Surah Al-Fatiha/).first().click();
    await s.locator('input[type=file]:visible').first().setInputFiles(fileURLToPath(new URL('../client/public/icon-192.png', import.meta.url)));
    const d = await save(s, '/submit', () => click(s, 'Abgeben'));
    assert.equal(d.submission.files.length, 1);
    await s.reload();
    await see(s, 'Deine Abgabe');
  });
  await run('Lehrkraft bewertet, Schüler sieht Hifz und 0 Fehler', async () => {
    await go(t, 'korrektur');
    await click(t, /Testschüler QA/);
    await t.locator('textarea:visible').first().fill('Rückmeldung zur Datei');
    await t.locator('summary:visible').first().click();
    await t.getByLabel('Hifz', { exact: true }).first().fill('85');
    await t.getByLabel('Fehler', { exact: true }).first().fill('0');
    await save(t, '/review', () => click(t, /^Speichern/));
    await go(s, 'aufgaben/asg_demo');
    await s.reload();
    await see(s, 'Hifz: 85');
    await see(s, 'Fehler: 0');
    await see(s, 'Rückmeldung zur Datei');
    await screenshot(s, 'Teilbewertung');
  });
  await run('Schüler meldet Abwesenheit auf Arabisch', async () => {
    request = await absence(s);
    assert.equal(request.studentId, id);
  });
  await run('Lehrkraft entscheidet, Schüler sieht Genehmigung', async () => {
    await go(t, 'entschuldigungen');
    await see(t, 'Testschüler QA');
    await save(t, '/decide', () => click(t, 'Genehmigen'));
    await see(t, 'Bearbeitet');
    assert.equal((await get(s, 'absence-requests')).requests.find((r) => r.id === request.id).status, 'approved');
  });
  await run('Klassensprecher behält Auswahl und Text nach Neuladen', async () => {
    await go(rep, 'pruefung/exam_demo');
    for (const label of ['Drei', 'Rububiyyah', 'Uluhiyyah', 'Asma wa Sifat']) await rep.getByText(label, { exact: true }).first().click();
    await rep.locator('textarea').fill('Meine Antwort');
    await rep.reload();
    await see(rep, /Wie viele Kategorien/);
    await screenshot(rep, 'Pruefung');
    assert.equal(await rep.locator('textarea').inputValue(), 'Meine Antwort');
    assert.equal(await rep.locator('main').getByText('✓', { exact: true }).count(), 4);
  });
  await run('Schüler öffnet Muṣḥaf und sieht arabischen Text', async () => {
    await go(s, 'quran');
    await click(s, /Muṣḥaf öffnen/);
    await s.locator('.mushaf-immersive').getByText(/[ء-ي]/).first().waitFor();
  });
  await run('Kalender und Anwesenheit zeigen Unterrichtsdaten', async () => {
    await go(s, 'kalender');
    await see(s, /Klasse 3|Heute/);
    await go(s, 'anwesenheit');
    await see(s, /Anwesend|Anwesenheit im/);
  });
  await run('Offener Nachrichteneingang aktualisiert sich und Schüler erhält Antwort', async () => {
    await go(t, 'nachrichten');
    await see(t, /Noch keine Nachrichten/);
    await go(s, 'nachrichten');
    await click(s, 'Neue Nachricht');
    await s.locator('input[type=radio]').first().check();
    await s.locator('textarea').first().fill('Frage vom QA-Schüler');
    await save(s, '/threads', () => click(s, 'Nachricht senden'));
    await see(t, /Frage vom QA-Schüler/, 17000);
    await t.getByText(/Frage vom QA-Schüler/).first().click();
    // Kurze stumme WAV-Datei ohne Mikrofon. Schon das Laden der Metadaten
    // erkennt eine blockierte lokale Vorschau. Die Datei wird nie versendet.
    const wav = Buffer.alloc(844, 128);
    Buffer.from('524946464403000057415645666d74201000000001000100401f0000401f0000010008006461746120030000', 'hex').copy(wav);
    await t.locator('input[type=file]').last().setInputFiles({ name:'stille.wav', mimeType:'audio/wav', buffer:wav });
    await t.waitForFunction(() => document.querySelector('audio[aria-label="Sprachnachricht anhören"]')?.duration > 0);
    await click(t, 'Anhang entfernen');
    assert.equal(await t.locator('audio[aria-label="Sprachnachricht anhören"]').count(), 0);
    await t.locator('textarea').first().fill('Bitte bring dein Heft mit.');
    await save(t, '/messages', () => click(t, 'Nachricht senden'));
    await see(s, /Bitte bring dein Heft mit/, 9500);
  });
  await run('Unterricht startet und Check-in-Code wird erstellt', async () => {
    await go(t, 'unterricht');
    await click(t, 'Unterricht starten');
    await click(t, 'Check-in-Code');
    await see(t, /Gültig bis/);
  });
  await run('Kamerafreigabe nach Abbruch, QR-Erkennung und erneuter Scan',async()=>{
    const teacher=t, p=await pageFor('sprecher',390);
    try {
      const qr=teacher.locator('.qr-stage').filter({hasText:'Gültig bis'}).locator('img');
      await qr.waitFor();
      const src=await qr.getAttribute('src');
      await p.addInitScript(src=>{
        Object.defineProperty(window,'BarcodeDetector',{value:undefined});
        window.tracks=[];
        navigator.mediaDevices.getUserMedia=async()=>{
          const c=document.createElement('canvas');
          c.width=640;c.height=480;
          const ctx=c.getContext('2d');
          const img=new Image();
          img.src=src;await img.decode();
          ctx.fillStyle='#eee';ctx.fillRect(0,0,640,480);
          ctx.translate(320,240);ctx.rotate(.12);
          ctx.drawImage(img,-136,-136,272,272);
          const stream=c.captureStream(12);
          window.tracks.push(stream.getVideoTracks()[0]);
          if (window.tracks.length===1) await new Promise(resolve=>{window.permit=resolve;});
          setTimeout(()=>ctx.drawImage(img,-136,-136,272,272),130);
          return stream;
        };
      },src);
      await go(p,'checkin');
      await click(p,'QR-Code scannen');
      await p.waitForFunction(()=>!!window.permit);
      await click(p,'Abbrechen');
      await p.evaluate(()=>window.permit());
      await p.waitForFunction(()=>window.tracks[0].readyState==='ended');
      for(const repeat of [false,true]){
        const [response]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/checkin')),click(p,'QR-Code scannen')]);
        assert.equal(response.status(),200);
        assert.equal(!!(await response.json()).already,repeat);
        await p.waitForFunction(()=>window.tracks.every(t=>t.readyState==='ended'));
      }
      await see(p,/bereits eingecheckt/);
      await screenshot(p,'Checkin');
    } finally {await p.context().close();}
  });
  await run('Lehrkraft speichert einen Vermerk', async () => {
    let release;
    const delayed = new Promise((resolve) => { release = resolve; });
    await t.route('**/api/classes/class_3/students', async (route) => {
      await delayed;
      await route.continue();
    }, { times: 1 });
    const waiting = t.waitForRequest('**/api/classes/class_3/students');
    try {
      await go(t, 'verhalten');
      await waiting;
      assert.equal(await button(t, 'Speichern').isEnabled({ timeout: 100 }).catch(() => false), false);
    } finally { release(); }
    await t.locator('main form select').first().selectOption('user_yusuf');
    await t.locator('textarea').first().fill('Sehr aufmerksam im Unterricht.');
    const { record } = await save(t, '/behavior', () => click(t, 'Speichern'));
    assert.equal(record.studentId, 'user_yusuf');
    await see(t, /Sehr aufmerksam/);
  });
  await run('Hifz-Punkte sind nach Neuladen sichtbar', async () => {
    await go(t, 'hifz');
    await click(t, 'Rezitation bewerten');
    await t.locator('input[type=number]').first().fill('8');
    await click(t, 'Speichern');
    await see(t, /8\/10 Punkte/);
    await t.reload();
    await see(t, /8\/10 Punkte/);
  });
  await run('Zeugnis wird freigegeben und Druckansicht geladen', async () => {
    await go(t, 'berichte');
    await click(t, 'Erstellen');
    await click(t, 'Freigeben');
    await see(t, 'Zeugnis freigegeben');
    await t.locator('a[href*="/druck"]').first().click();
    await t.waitForURL(/\/druck/);
    await see(t, /Yusuf/);
  });
  await run('Material mit Link erscheint in der Klasse', async () => {
    await go(t, 'materialien');
    await click(t, 'Neuer Block');
    await t.getByPlaceholder(/Biografie/).fill('QA Testmaterial');
    await click(t, /Link oder/);
    await t.getByPlaceholder('https://…').fill('https://example.org');
    await save(t, '/materials', () => click(t, 'Teilen'));
    await go(s, 'materialien');
    await click(s, /Ohne Fach/);
    await see(s, /QA Testmaterial/);
  });
  await run('Ankündigung erreicht Schüler', async () => {
    await go(t, 'ankuendigungen');
    await click(t, 'Neue Ankündigung');
    await t.locator('main input').first().fill('QA Ankündigung');
    await t.locator('main textarea').first().fill('Bitte pünktlich sein.');
    await save(t, '/announcements', () => click(t, 'Veröffentlichen'));
    await go(s, 'ankuendigungen');
    await see(s, 'QA Ankündigung');
  });
  await run('Aufgabe erscheint nach Erstellung bei Schülern und Eltern', async () => {
    await go(t, 'aufgaben');
    await click(t, 'Neue Aufgabe');
    await t.locator('form input:not([type])').first().fill('QA Aufgabe');
    await t.locator('form textarea').first().fill('Aufgabenbeschreibung');
    await save(t, '/assignments', () => click(t, 'Erstellen'));
    for (const p of [s, e]) { await go(p, 'aufgaben'); await see(p, /QA Aufgabe/); }
    const task = e.locator('main button[aria-expanded]').filter({ hasText: 'QA Aufgabe' }).first();
    await task.click();
    // Die Detailansicht hängt vom abgeschlossenen Routenwechsel ab.
    const expanded = e.locator('main button[aria-expanded="true"]').filter({ hasText: 'QA Aufgabe' }).first();
    await expanded.waitFor({state:'visible'});
    assert.equal(await task.getAttribute('aria-expanded'), 'true');
    await e.getByRole('link', { name: 'Profil', exact: true }).click();
    await e.waitForURL(/profil\/user_yusuf/);
    await see(e, /Anwesenheit/);
  });
  await run('Lehrkraft erhält CSV', async () => {
    const r = await t.request.get(base + '/api/export/attendance.csv?classId=class_3');
    assert.ok(r.ok() && r.headers()['content-type'].includes('csv') && (await r.body()).length > 20);
  });
  await run('Eltern sehen Kind und melden es ab', async () => {
    await go(e, 'dashboard');
    await see(e, /Yusuf/);
    assert.equal((await absence(e)).studentName, 'Yusuf');
    await e.locator('main strong').filter({ hasText: 'Yusuf' }).first().waitFor();
    await screenshot(e, 'Elternantrag');
  });
  await run('Eltern können gleichartige Meldungen von Geschwistern zuordnen', async () => {
    const link = await a.request.patch(base + '/api/admin/users/user_eltern', { data: { childIds: ['user_yusuf', 'user_amina'] } });
    assert.ok(link.ok());
    await e.reload();
    await e.locator('main form select').first().selectOption('user_amina');
    await e.locator('textarea').first().fill('Wir haben einen wichtigen Termin beim Arzt.');
    await save(e, '/absence-requests', () => click(e, 'Antrag senden'));
    const names = e.locator('main strong');
    await names.filter({ hasText: 'Amina' }).first().waitFor();
    assert.ok(await names.filter({ hasText: 'Yusuf' }).first().isVisible());
    await screenshot(e, 'Geschwister');
  });
  await run('Eltern sehen Zeugnis und Hifz-Punkte', async () => {
    await go(e, 'berichte');
    await see(e, /Yusuf/);
    await go(e, 'hifz');
    await see(e, /8\/10 Punkte|8 Punkte/);
  });
  await run('Schüler und Eltern sehen die Zugriffsmeldung, 404 bleibt eigenständig', async () => {
    for (const p of [s, e]) {
      await go(p, 'admin');
      await see(p, /für deine Rolle nicht freigegeben/);
    }
    await go(s, 'gibtsnichtseite');
    await see(s, '404');
  });
  await run('Verwaltung legt eine Klasse an', async () => {
    await go(a, 'admin');
    await tab(a, 'Klassen');
    await a.locator('main form input').first().fill('QA Klasse');
    await save(a, '/admin/classes', () => click(a, 'Erstellen'));
    await see(a, /QA Klasse/);
  });
  await run('Einstellungen, Audit-Log und Backup als Systemadministrator', async () => {
    await go(a, 'admin');
    await tab(a, 'Einstellungen');
    await see(a, /Audio-Aufbewahrung|Aufbewahrung/);
    await tab(a, 'Audit-Log');
    await see(a, 'Aktion');
    assert.ok((await a.request.get(base + '/api/admin/backup.json')).ok());
  });
  await run('Vertretung hat Unterricht, aber keine Klassenverwaltung', async () => {
    const r = await a.request.post(base + '/api/admin/users', { data: { role: 'vertretung', name: 'Testvertretung', classIds: ['class_3'], email: 'vertretung@dbz.de', password: 'demo1234' } });
    assert.ok(r.ok());
    const v = await pageFor('vertretung');
    await go(v, 'unterricht');
    await see(v, /Anwesenheit/);
    await go(v, 'klassenliste');
    await see(v, /Yusuf/);
    assert.equal(await v.getByRole('button', { name: /Einlad|zurücksetzen|Aktionen für/i }).count(), 0);
    await go(v, 'aufgaben');
    await see(v, /Neue Aufgabe/);
    assert.equal(await button(v, /Regeln: eine Hausaufgabe/).count(), 0);
  });
  await run('Abgewiesener Login und ungültiger Reset-Link', async () => {
    const p = await pageFor();
    await go(p, 'login');
    await p.locator('input[type=email]').first().fill('lehrer@dbz.de');
    await p.locator('input[type=password]').first().fill('falschespw');
    await click(p, /^Anmelden/);
    await see(p, /falsch|stimmen nicht|ungültig|fehlgeschlagen/i);
    assert.ok(p.url().includes('#/login'));
    await go(p, 'passwort-neu');
    await see(p, /ungültig/i);
  });
  await run('Mobile Navigation behält die aktive Seite bei Zurück, Vor und Neuladen', async () => {
    const p = await pageFor('schueler', 390);
    try {
      const nav = p.locator('.dbz-tabbar');
      const onTab = async (path) => {
        await p.waitForURL(base + '/#/' + path);
        await nav.locator('a[aria-current="page"][href$="/' + path + '"]').waitFor();
        assert.equal(await nav.locator('a[aria-current="page"]').count(), 1);
      };
      await go(p, 'dashboard');
      await see(p, /Anwesenheit/);
      await nav.locator('a[href$="/mehr"]').click();
      await onTab('mehr');
      await p.goBack();
      await onTab('dashboard');
      await see(p, /Anwesenheit/);
      await p.goForward();
      await onTab('mehr');
      await p.reload();
      await onTab('mehr');
      await nav.locator('a[href$="/dashboard"]').click();
      await onTab('dashboard');
      await see(p, /Anwesenheit/);
    } finally { await p.context().close(); }
  });
  await run('Mobiles Dashboard ohne horizontalen Überlauf', async () => {
    const p = await pageFor('schueler', 375);
    await go(p, 'dashboard');
    await see(p, /Anwesenheit/);
    assert.ok(await p.locator('main').evaluate((m) => m.scrollWidth <= m.clientWidth + 1));
  });
  await run('Gelöschte Aufgabe bietet eine Rückkehr zur Aufgabenliste', async () => {
    await go(s, 'aufgaben/qa-fehlend');
    await see(s, 'Aufgabe nicht gefunden');
    await screenshot(s, 'Geloeschte-Aufgabe');
    await s.getByRole('link', { name: 'Zurück zur Übersicht' }).click();
    await see(s, /QA Aufgabe/);
  });
  await run('Abgelaufene Vertretung kann ins Konto wechseln', async () => {
    const r = await a.request.post(base + '/api/admin/users', { data: { role: 'vertretung', validUntil: '2021-01-01', name: 'Ehemalige Vertretung', classIds: ['class_3'], email: 'abgelaufen@dbz.de', password: 'demo1234' } });
    assert.ok(r.ok());
    const v = await pageFor('abgelaufen', 375);
    await go(v, 'unterricht');
    await see(v, 'Vertretung abgelaufen');
    await screenshot(v, 'Vertretung');
    await v.getByRole('link', { name: 'Zum Konto' }).click();
    await v.waitForURL(/#\/konto/);
    await see(v, /Ehemalige Vertretung/);
  });
  await run('Fehlende Klasse ist vor der Eingabe sichtbar', async () => {
    const r = await a.request.post(base + '/api/admin/users', { data: { role: 'schueler', name: 'Ohne Klasse', classIds: [], email: 'ohneklasse@dbz.de', password: 'demo1234' } });
    assert.ok(r.ok());
    const p = await pageFor('ohneklasse', 375);
    await go(p, 'abwesenheit');
    await see(p, /Keine Klasse zugeordnet/);
    assert.ok(await button(p, 'Antrag senden').isDisabled());
  });
  await run('Aufgaben nach Serverfehler erneut laden', async () => {
    const p = await pageFor('schueler', 393);
    let fail = true;
    await p.route('**/api/assignments', (route) => fail ? route.fulfill({ status: 500, json: { error: 'Testfehler' } }) : route.continue());
    await go(p, 'aufgaben');
    await see(p, 'Erneut laden');
    assert.equal(await p.getByText(/Aktuell sind keine Aufgaben/).count(), 0);
    fail = false;
    await click(p, 'Erneut laden');
    await see(p, /QA Aufgabe/);
  });
  await run('Zeitüberschneidung wird vor dem Aufnehmen angezeigt und kann abgebrochen werden', async () => {
    await go(a, 'admin');
    await tab(a, 'Klassen');
    await a.locator('main form input').first().fill('Lesekreis');
    await a.locator('main form select').first().selectOption('extra');
    const times = a.locator('main form input[type=time]');
    await times.first().fill('16:00');
    await times.last().fill('13:00');
    await click(a, 'Erstellen');
    await see(a, /Kursende muss nach/);
    await times.first().fill('14:30');
    await times.last().fill('16:30');
    const created = await save(a, '/admin/classes', () => click(a, 'Erstellen'));
    await click(a, 'Teilnehmer');
    await a.locator('select[aria-label="Schüler"]').selectOption('user_yusuf');
    const alert = a.getByText(/Zeitüberschneidung mit Klasse 3/).first();
    await alert.scrollIntoViewIfNeeded();
    await screenshot(a, 'Kurskonflikt');
    let question;
    a.once('dialog', async (d) => { question = d.message(); await d.dismiss(); });
    await click(a, 'Aufnehmen');
    assert.match(question, /Yusuf.*Klasse 3/);
    assert.equal((await get(a, 'classes/' + created.class.id + '/members')).members.length, 0);
  });

  // Erst nach allen echten Wiederholungen darf der Fehlerzustand erscheinen.
  await run('Monatswechsel übernimmt Datum und Klasse bleibt bei 320 Pixeln scrollbar', async () => {
    const p = await pageFor('lehrer', 320);
    try {
      await go(p, 'kalender');
      const selected = p.locator('button[aria-pressed=true][aria-label*="Termine"]');
      await selected.waitFor();
      const before = await selected.getAttribute('aria-label');
      await p.locator('main button[aria-label="Weiter"]').first().click();
      await p.waitForFunction(old => document.querySelector('button[aria-pressed=true][aria-label*="Termine"]')?.ariaLabel !== old, before);
      assert.match(await selected.getAttribute('aria-label'), /^1\./);
      await go(p, 'klassenliste');
      const grid = p.getByRole('region', {name: /Klassenliste, seitlich/});
      await grid.locator('tbody tr').first().waitFor();
      assert.ok(await grid.evaluate(el => el.scrollWidth > el.clientWidth));
      assert.ok(await p.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    } finally { await p.context().close(); }
  });
  const retries = [
    ['schueler', 'anwesenheit', 'me/attendance', /Sitzungen/],
    ['lehrer', 'klassenliste', 'classes/*/roster', /Yusuf/],
    ['lehrer', 'anwesenheit', 'classes/*/attendance-overview', /Yusuf/],
    ['schueler', 'kalender', 'calendar?*', null],
    ['schueler', 'aufgaben', 'assignments', /QA Aufgabe/],
    ['lehrer', 'unterricht', 'sessions/today', /Check-in-Code/],
    ['lehrer', 'unterricht', 'sessions/*/attendance', /Check-in-Code/],
    ['lehrer', 'korrektur', 'review-queue', /Nichts zu bewerten/],
    ['schueler', 'nachrichten', 'threads', /Noch keine Nachrichten/],
    ['schueler', 'benachrichtigungen', 'notifications', 'Alle als gelesen'],
    ['schueler', 'pruefung/exam_demo', 'exams/exam_demo', /Wie viele Kategorien/],
    ['eltern', 'abwesenheit', 'absence-requests', 'Wartet'],
    ['schueler', 'aufgaben/asg_demo', 'assignments/asg_demo', /Abgeben/],
  ];
  const retryCheck = ([role, route, path, restored]) => run('503 und Wiederholung – ' + path, async () => {
    const p = await pageFor(role, 393);
    try {
      let failures = 0;
      let failing = true;
      await p.route('**/api/' + path, (r) => {
        if (!failing) return r.continue();
        failures++;
        return r.fulfill({ status: 503, json: { error: 'Wartung' } });
      });
      await go(p, route);
      await see(p, 'Erneut laden', 41000);
      assert.ok(failures >= 4, 'Wiederholungen fehlen');
      assert.equal(await p.getByText(/Aktuell sind keine Aufgaben|Noch keine Nachrichten/).count(), 0);
      if (path === 'assignments') await screenshot(p, 'Ladefehler');
      failing = false;
      await click(p, 'Erneut laden');
      if (path === 'calendar?*') await p.locator('main [aria-busy=false] button[aria-pressed=true][aria-label*=Termine]').waitFor({ timeout: 12000 });
      else await see(p, restored, 12000);
      assert.equal(await p.getByRole('button', { name: 'Erneut laden' }).count(), 0);
      if (path === 'assignments') await screenshot(p, 'Wieder-verbunden');
    } finally { await p.context().close(); }
  });
  // Höchstens zwei Browserkontexte gleichzeitig auf kleinen CI-Maschinen starten.
  for (let i = 0; i < retries.length; i += 2) {
    await Promise.all(retries.slice(i, i + 2).map(retryCheck));
  }
  await run('Fehlgeschlagene Zustimmung bleibt offen, erneutes Speichern startet weder Kamera noch Mikrofon', async () => {
    const p = await pageFor('schueler', 393, false);
    try {
      await p.addInitScript(() => {
        window.mediaRequests = 0;
        navigator.mediaDevices.getUserMedia = async () => { window.mediaRequests++; throw Error('Test'); };
      });
      await p.route('**/api/auth/me', async (route) => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ json: { user: { ...data.user, consentAt: null } } });
      });
      let attempts = 0;
      await p.route('**/api/me/consent', (r) => {
        if (++attempts === 1) return r.fulfill({ status: 503, json: { error: 'Speichern derzeit nicht möglich' } });
        return r.continue();
      });
      await go(p, 'aufgaben');
      await click(p, 'Zustimmen');
      await see(p, 'Speichern derzeit nicht möglich');
      assert.equal(attempts, 1);
      await screenshot(p, 'Zustimmung');
      await click(p, 'Zustimmen');
      await see(p, /QA Aufgabe/);
      assert.equal(attempts, 2);
      assert.equal(await p.evaluate(() => window.mediaRequests), 0);
    } finally { await p.context().close(); }
  });

  await run('Push-Ziel bleibt nach der Anmeldung mit Antragsnummer erhalten', async () => {
    const p = await pageFor(null, 393);
    try {
      await go(p, 'entschuldigungen?antrag=' + request.id + '&as=user_lehrer');
      await p.locator('input[type=email]').fill('lehrer@dbz.de');
      await p.locator('input[type=password]').fill('demo1234');
      await p.locator('button[type=submit]').first().click();
      await p.getByRole('dialog').getByText('Testschüler QA', { exact: true }).waitFor();
      assert.ok(p.url().includes('antrag=' + request.id));
      assert.ok(!p.url().includes('as='));
      await screenshot(p, 'Antragslink');
    } finally { await p.context().close(); }
  });

  await run('Sitzung nach Verbindungsausfall ohne neue Anmeldung wiederherstellen', async () => {
    const p = await pageFor('schueler', 375);
    try {
      await p.route('**/api/auth/me', (r) => r.fulfill({ status: 503, json: { error: 'Wartung' } }));
      await go(p, 'dashboard');
      await see(p, 'Jetzt erneut verbinden', 11500);
      await screenshot(p, 'Erneut-verbinden');
      await p.unroute('**/api/auth/me');
      await p.evaluate(() => window.dispatchEvent(new Event('online')));
      await see(p, /Anwesenheit/);
      assert.ok(p.url().endsWith('/dashboard'));
    } finally { await p.context().close(); }
  });

  await run('iOS 16 in der App startet mit Web-Tasten und respektiert die manuelle Wahl', async () => {
    const p = await pageFor('schueler', 390);
    try {
      await p.addInitScript(() => {
        Object.defineProperty(navigator, 'userAgent', {value:'Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X)'});
        window.nativeBar = false;
        window.Capacitor = {
          isNativePlatform: () => true, getPlatform: () => 'ios',
          Plugins: { DBZTabBar: {
            setTabs: async () => { window.nativeBar = true; return {height:80}; },
            hide: async () => { window.nativeBar = false; },
          } },
        };
      });
      await go(p, 'dashboard');
      for (const route of ['mehr','dashboard','nachrichten','mehr']) {
        await p.locator(`.dbz-tabbar a[href$="/${route}"]`).click();
        await p.locator(`[data-route="/${route}"]`).waitFor();
      }
      assert.equal(await p.evaluate(() => window.nativeBar), false);
      await go(p, 'konto');
      await button(p, /Kompatibilitätsmodus · Ein/).click();
      await p.reload();
      await button(p, /Kompatibilitätsmodus · Aus/).waitFor();
      await p.waitForFunction(() => window.nativeBar);
    } finally { await p.context().close(); }
  });

  await run('Simuliertes iPhone respektiert ausgeschaltete Mitteilungen und fällt auf die Web-Leiste zurück', async () => {
    const p = await pageFor('schueler', 393);
    try {
      await p.addInitScript(() => {
        localStorage.setItem('dbz-push-optout', '1');
        window.registrations = 0;
        window.Capacitor = {
          isNativePlatform: () => true, getPlatform: () => 'ios',
          Plugins: {
            DBZTabBar: { setTabs: () => new Promise(() => {}), hide: async () => {} },
            PushNotifications: {
              addListener() {}, checkPermissions: async () => ({ receive: 'granted' }),
              register() { window.registrations++; },
            },
          },
        };
      });
      await go(p, 'konto');
      await see(p, 'Auf diesem Gerät aktivieren');
      const nav = p.locator('.dbz-tabbar');
      await nav.waitFor();
      assert.equal(await p.evaluate(() => window.registrations), 0);
      await nav.locator('a[href$="/mehr"]').click();
      await p.waitForURL(/\/mehr$/);
      await nav.locator('a[href$="/dashboard"]').click();
      await see(p, /Anwesenheit/);
    } finally { await p.context().close(); }
  });

  await run('Simulierte Apple-Mitteilung wechselt zur verknüpften Lehrerrolle und öffnet den richtigen Antrag', async () => {
    // Die Lehrerrolle unterrichtet Klasse 3. Die Schülerrolle gehört in eine andere Klasse.
    const other=await a.request.post(base+'/api/admin/classes',{data:{name:'Oberstufe Push'}});
    const classId=(await other.json()).class.id;
    const created=await a.request.post(base+'/api/admin/users',{data:{role:'schueler',name:'Rollenwechsel',classIds:[classId],email:'wechsel@dbz.de',password:'demo1234'}});
    assert.ok(created.ok());
    const p = await pageFor('wechsel', 393);
    try {
      const result = await a.request.post(base + '/api/admin/link-accounts', { data: { emailA: 'wechsel@dbz.de', emailB: 'lehrer@dbz.de' } });
      assert.ok(result.ok());
      await p.addInitScript(() => {
        window.Capacitor = {
          isNativePlatform: () => true, getPlatform: () => 'ios',
          Plugins: {
            DBZTabBar: { setTabs: async () => ({ height: 74 }), hide: async () => {} },
            PushNotifications: {
              addListener(name, fn) { if (name === 'pushNotificationActionPerformed') window.openAppleNotification = fn; },
            },
          },
        };
      });
      await go(p, 'dashboard');
      await see(p, /Anwesenheit/);
      await p.evaluate((id) => window.openAppleNotification({ notification: { data: {
        url: '/entschuldigungen?antrag=' + id, as: 'user_lehrer',
      } } }), request.id);
      await p.getByRole('dialog').getByText('Testschüler QA', { exact: true }).waitFor();
      assert.equal((await get(p, 'auth/me')).user.id, 'user_lehrer');
      assert.ok(p.url().includes('antrag=' + request.id));
    } finally { await p.context().close(); }
  });

  await run('Familienwoche auf dem Handy, beide Geschwister und Wechsel des Zeitraums', async () => {
    const p = await pageFor('eltern', 390);
    try {
      const dueAt = new Date(Date.now() + 1800000).toISOString();
      const task = await a.request.post(base + '/api/assignments', { data: {
        classId: 'class_3', type: 'text', title: 'Arabisch · Lesetagebuch', dueAt,
      } });
      assert.ok(task.ok());
      await go(p, 'dashboard');
      await see(p, 'Wochenübersicht');
      await tab(p, 'Vorwoche');
      await tab(p, 'Nächste');
      await tab(p, 'Aktuell');
      for (const name of ['Yusuf','Amina']) await p.getByRole('heading', {name, exact:true}).waitFor();
      await p.getByRole('heading', {name:'Amina',exact:true}).evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await screenshot(p, 'Familienwoche');
      const filter = p.getByRole('group', {name:'Kind anzeigen'});
      await filter.getByRole('button', {name:'Amina'}).click();
      await p.waitForURL(/kind=user_amina/);
      await p.getByRole('heading', {name:'Yusuf',exact:true}).waitFor({state:'detached'});
      assert.equal(await p.getByRole('link', {name:/Aufgaben von Amina,/}).getAttribute('href'), '#/aufgaben?kind=user_amina&filter=offen');
      await p.getByRole('heading', {name:'Amina',exact:true}).waitFor();
      await p.getByRole('link',{name:'Abwesenheit für Amina'}).click();
      await p.locator('main form select option[value="user_amina"]').waitFor({state:'attached'});
      assert.equal(await p.locator('main form select').first().inputValue(),'user_amina');
      await go(p, 'dashboard');
      await p.route('**/api/dashboard', async route => {
        const response = await route.fetch();
        const json = await response.json();
        json.children.find(c => c.id === 'user_amina').reminders.absences = ['2026-03-24'];
        await route.fulfill({ response, json });
      });
      await p.reload();
      await p.getByRole('link',{name:/Fehlzeit prüfen.*24/}).click();
      await p.locator('main form select option[value="user_amina"]').waitFor({state:'attached'});
      assert.equal(await p.locator('main form select').first().inputValue(),'user_amina');
      assert.equal(await p.locator('input[type=date]').inputValue(),'2026-03-24');
    } finally { await p.context().close(); }
  });

  await run('Mitteilungen filtern und als Schüler ohne Löschfunktion bearbeiten', async () => {
    const p = await pageFor('schueler', 375);
    try {
      await go(p, 'benachrichtigungen');
      const filter = button(p, /^Ungelesen \(/);
      await filter.click();
      assert.equal(await filter.getAttribute('aria-pressed'),'true');
      await screenshot(p, 'Mitteilungen');
      await filter.click();
      await click(p, 'Auswählen');
      assert.equal(await button(p,'Löschen').count(), 0);
    } finally { await p.context().close(); }
  });

  await run('Datenkopie aus der aktiven Schülerrolle als JSON herunterladen', async () => {
    const p = await pageFor('schueler', 390);
    try {
      await go(p,'konto');
      await p.getByLabel('Passwort für den Export').fill('demo1234');
      const item = await save(p, '/me/export', () => click(p, 'Datei vorbereiten'));
      assert.equal(item.account.role,'schueler');
      await see(p, /Für zwei Minuten bereit/);
      await button(p,'Herunterladen').evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
      await screenshot(p,'Datenkopie');
      const [download] = await Promise.all([p.waitForEvent('download'),click(p,'Herunterladen')]);
      assert.equal(download.suggestedFilename(), 'Meine-DBZ-Daten.json');
      await download.delete();
    } finally { await p.context().close(); }
  });

  await run('CSV in der Vorschau prüfen, importieren und den Betriebsstatus öffnen', async () => {
    const p = await pageFor('admin', 390);
    try {
      await go(p, 'admin');
      await p.getByText('Schülerliste importieren',{exact:true}).click();
      await p.getByRole('combobox',{name:'Stammklasse',exact:true}).selectOption('class_3');
      const file = p.getByLabel('CSV-Datei',{exact:true});
      const upload = content => file.setInputFiles({ name:'klasse.csv',mimeType:'text/csv',buffer:Buffer.from(content) });
      await upload('Name;E-Mail\nEmir;emir@example.org\nEmir;emir@example.org');
      await see(p,/kommt doppelt/);
      await upload('Name;E-Mail\nEmir;emir@example.org\nAsma;asma@example.org');
      await see(p, /Vorschau · 2/);
      await p.getByText(/Vorschau · 2/).evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
      await screenshot(p,'Import');
      const { count } = await save(p, '/admin/student-import', () => click(p, 'Konten anlegen'));
      assert.equal(count,2);
      const imported = (await get(p,'admin/users')).users.filter(u => ['emir@example.org','asma@example.org'].includes(u.email));
      assert.equal(imported.length,2);
      await tab(p,'Einstellungen');
      await see(p, 'Betriebsstatus');
      await p.getByText(/Schülerkonten angelegt/).waitFor({state:'hidden',timeout:8500});
      await p.getByText('Vereinsregister',{exact:true}).first().evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
      await screenshot(p, 'Betriebsstatus');
    } finally { await p.context().close(); }
  });

  await run('Geschwister bleiben bei Direktlink, Chatwechsel, Neuladen und Antworten getrennt', async () => {
    const parent = await pageFor('eltern', 320);
    const teacher = await pageFor('lehrer', 1024);
    try {
      const { contacts } = await get(parent, 'message-contacts');
      const start = async (childId, body) => {
        const contact = contacts.find(c => c.childId === childId && c.classId === 'class_3');
        assert.ok(contact, 'Klassenpostfach für ' + childId);
        const res = await parent.request.post(base + '/api/threads', {
          data: { recipientId: contact.id, classId: contact.classId, childId, body },
        });
        assert.ok(res.ok());
        return (await res.json()).threadId;
      };
      const a = await start('user_yusuf', 'Wann beginnt der Unterricht?');
      const b = await start('user_amina', 'Kann ich das Heft morgen mitgeben?');
      assert.notEqual(a, b);
      const label = 'Amina · Klasse 3';
      const row = p => p.locator('main [role="button"]').filter({ hasText: label });
      const fits = async el => {
        await el.waitFor();
        assert.ok(await el.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      };
      await go(parent, 'nachrichten');
      await fits(row(parent).getByText(label, { exact: true }));
      await row(parent).click();
      await parent.waitForURL('**/nachrichten/' + b);
      await fits(parent.locator('[data-dbz-fullscreen] .nav-glass').getByText(label, { exact: true }));
      await click(parent, 'Zurück zur Übersicht');
      await row(parent).waitFor();

      await go(teacher, 'nachrichten/' + a);
      await teacher.locator('.chat-surface').getByText('Wann beginnt der Unterricht?').waitFor();
      await row(teacher).click();
      await teacher.waitForURL('**/nachrichten/' + b);
      await teacher.reload();
      await teacher.locator('.chat-surface').getByText('Kann ich das Heft morgen mitgeben?').waitFor();
      const reply = 'Ja, bitte morgen mitgeben.';
      await teacher.getByRole('textbox', { name: 'Nachricht', exact: true }).fill(reply);
      // Erst speichern, die Bestätigung aber erst nach dem Wechsel zu Yusuf
      // zustellen. Inzwischen geht im alten Chat eine weitere Frage ein.
      const threadUrl = base + '/api/threads/' + b;
      let release, stored;
      const delayed = new Promise(resolve => { release = resolve; });
      const posted = new Promise(resolve => { stored = resolve; });
      await teacher.route(threadUrl + '/messages', async route => {
        const response = await route.fetch().catch(() => null);
        if (!response) { stored(false); return route.abort(); }
        stored(response.ok());
        await delayed;
        await route.fulfill({ response });
      }, { times: 1 });
      try {
        await Promise.all([teacher.waitForRequest(threadUrl + '/messages'), click(teacher, 'Nachricht senden')]);
        assert.ok(await posted);
        await teacher.locator('main [role="button"]').filter({ hasText: 'Yusuf · Klasse 3' }).click();
        await teacher.locator('.chat-surface').getByText('Wann beginnt der Unterricht?').waitFor();
        const next = await parent.request.post(threadUrl + '/messages', { data: { body: 'Und den Stift?' } });
        assert.ok(next.ok());
        const confirmation = teacher.waitForResponse(threadUrl + '/messages');
        let reopened = false;
        teacher.on('request', r => { if (r.url() === threadUrl) reopened = true; });
        release();
        await (await confirmation).finished();
        await teacher.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        assert.equal(reopened, false);
        assert.equal((await get(teacher, 'threads')).threads.find(t => t.id === b).unread, 1);
      } finally { release(); }
      const received = async id => (await get(parent, 'threads/' + id + '?peek=1')).thread.messages.some(m => m.body === reply);
      assert.equal(await received(b), true);
      assert.equal(await received(a), false);
    } finally {
      await parent.context().close();
      await teacher.context().close();
    }
  });
  await run('Familie öffnet die freigegebene Korrektur des ausgewählten Kindes', async () => {
    const parent = await pageFor('eltern', 320);
    const teacher = await pageFor('lehrer', 390);
    const student = await pageFor('amina', 390);
    try {
      // Der Test der Apple-Mitteilung hat für dieses verknüpfte Konto
      // zuletzt die Lehrerrolle gewählt. Die Abgabe braucht die Schülerrolle.
      if ((await get(student, 'auth/me')).user.id !== 'user_amina') {
        const change = await student.request.post(base + '/api/me/switch/user_amina');
        assert.ok(change.ok());
      }
      assert.equal((await get(student, 'auth/me')).user.id, 'user_amina');
      assert.equal((await get(teacher, 'auth/me')).user.id, 'user_lehrer');
      const title = 'Wiederholung für Geschwister';
      const comment = 'Amina, die letzte Ayah bitte langsam wiederholen.';
      const create = await teacher.request.post(base + '/api/assignments', { data: {
        classId: 'class_3', type: 'text', title,
        targetStudentIds: ['user_yusuf', 'user_amina'], dueAt: new Date(Date.now() + 3600000).toISOString(),
      } });
      assert.ok(create.ok());
      const { assignment } = await create.json();
      const submit = await student.request.post(base + '/api/assignments/' + assignment.id + '/submit',
        { data: { text: 'Erste Übung' } });
      assert.ok(submit.ok(), 'Schülerabgabe ' + submit.status());
      await go(teacher, 'korrektur');
      await teacher.getByRole('button').filter({ hasText: title }).first().click();
      await tab(teacher, 'Überarbeiten');
      await teacher.locator('textarea:visible').first().fill(comment);
      const share = teacher.getByRole('checkbox', { name: /Kommentar mit Eltern teilen/ });
      assert.equal(await share.isChecked(), false);
      await share.check();
      await save(teacher, '/review', () => click(teacher, /^Speichern/));

      const choose = name => parent.getByRole('group', { name: 'Kind anzeigen' }).getByRole('button', { name, exact: true });
      const taskRows = parent.locator('main button[aria-expanded]').filter({ hasText: title });
      await go(parent, 'dashboard');
      await choose('Amina').click();
      await parent.getByRole('link', { name: /Fällige Aufgaben/ }).first().click();
      await taskRows.first().waitFor();
      assert.equal(await taskRows.count(), 1);
      assert.equal(await choose('Amina').getAttribute('aria-pressed'), 'true');
      assert.equal(await parent.getByRole('tab', {name: /Fällig/}).getAttribute('aria-selected'), 'true');
      await parent.goBack();
      await choose('Amina').waitFor();
      assert.equal(await choose('Amina').getAttribute('aria-pressed'), 'true');
      await go(parent, 'benachrichtigungen');
      await parent.getByText(/Amina · Wiederholung für Geschwister/).first().click();
      await see(parent, comment);
      await parent.reload();
      await see(parent, comment);
      assert.ok(await parent.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await choose('Yusuf').click();
      await taskRows.filter({hasText: 'Yusuf'}).waitFor();
      assert.equal(await parent.getByText(comment).count(), 0);
      await choose('Alle').click();
      await taskRows.nth(1).waitFor();
      assert.equal(await taskRows.count(), 2);
    } finally {
      await Promise.all([parent, teacher, student].map(p => p.context().close()));
    }
  });

  await run('Persönliche Frist auf dem Handy, Überarbeitung und geschützte Bewertung', async () => {
    const teacher = await pageFor('lehrer', 390);
    const pupil = await pageFor('schueler', 320);
    try {
      if ((await get(teacher, 'auth/me')).user.id !== 'user_lehrer') {
        assert.ok((await teacher.request.post(base + '/api/me/switch/user_lehrer')).ok());
      }
      const title = 'Lesetagebuch';
      const original = new Date();
      const create = await teacher.request.post(base + '/api/assignments', { data: {
        classId: 'class_3', type: 'text', title,
        targetStudentIds: ['user_yusuf','user_amina'], dueAt: original.toISOString(),
      } });
      assert.ok(create.ok());
      const { assignment: a } = await create.json();
      const path = 'assignments/' + a.id;
      const row = teacher.getByRole('button', { name: /Yusuf/ }).first();
      await go(teacher, 'korrektur');
      await tab(teacher, 'Wochenübersicht');
      const week = teacher.locator('main');
      await week.getByText(title, { exact: true }).first().waitFor();
      await row.click();
      const extend = week.getByText(title, { exact: true }).locator('../..').getByRole('button', { name: 'Frist verlängern' });
      await extend.click();
      const form = teacher.locator('form:visible').filter({ hasText: 'Neue Frist für' });
      await form.getByText('Yusuf', { exact: true }).waitFor();
      const date = new Date(original);
      date.setDate(date.getDate() + 7);
      date.setHours(16, 0, 0, 0);
      const local = new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      await form.locator('input').fill(local);
      await form.locator('input').blur();
      await form.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await screenshot(teacher, 'Persoenliche-Frist');
      const response = await save(teacher, '/extend', () => form.getByRole('button', { name: 'Verlängern', exact: true }).click());
      assert.equal(response.extension.assignmentId, a.id);
      assert.equal(response.extension.studentId, 'user_yusuf');
      assert.equal(response.extension.newDueAt, date.toISOString());
      assert.equal((await get(pupil, path)).assignment.canSubmit, true);
      await go(pupil, 'aufgaben/' + a.id);
      const answer = pupil.locator('textarea:visible').first();
      await answer.fill('Erste Antwort');
      const { submission } = await save(pupil, '/submit', () => click(pupil, 'Abgeben'));
      await see(pupil, 'Deine Abgabe');
      const review = async (outcome, revision) => {
        const response = await teacher.request.post(base + '/api/submissions/' + submission.id + '/review', {
          data: { outcome, revision, feedbackText: outcome === 'passed' ? 'Die Überarbeitung ist vollständig.' : 'Bitte gründlich nachlesen.' },
        });
        assert.ok(response.ok());
      };
      await review('revision', 0);
      await pupil.reload();
      await see(pupil, /Bitte gründlich nachlesen/);
      await answer.fill('Neue Antwort');
      await save(pupil, '/submit', () => click(pupil, 'Abgeben'));
      await review('passed', 2);
      await pupil.reload();
      await see(pupil, /Bestanden\. Für eine neue Abgabe/);
      assert.equal(await button(pupil, 'Abgeben').count(), 0);
      assert.ok(await pupil.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await screenshot(pupil, 'Bestanden');
    } finally { await Promise.all([teacher, pupil].map(p => p.context().close())); }
  });

  await run('Mobil im Unterricht Minuten nachtragen, korrigieren und die Stunde beenden', async () => {
    const teacher = await pageFor('lehrer', 390);
    try {
      await go(teacher, 'unterricht');
      await see(teacher, /Anwesenheit/);
      const group = teacher.getByRole('radiogroup', { name: /Status von Yusuf/ });
      await group.getByRole('radio', { name: 'Spät' }).click();
      const minutes = teacher.getByRole('spinbutton', { name: /Minuten zu spät für Yusuf/ });
      await minutes.fill('18');
      await save(teacher, '/attendance', () => minutes.locator('xpath=ancestor::form').getByRole('button').click());
      await see(teacher, /18 Min verspätet/);
      await group.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await screenshot(teacher, 'Anwesenheit');
      await save(teacher, '/attendance', () => group.getByRole('radio', { name: 'Da' }).click());
      await minutes.waitFor({ state: 'hidden' });
      await see(teacher, 'Beenden');
      await save(teacher, '/end', () => click(teacher, 'Beenden'));
      await see(teacher, 'Beendet');
      await see(teacher, 'Check-in gerade geschlossen');
      assert.equal(await button(teacher, 'Check-in-Code').count(), 0);
      assert.ok(await teacher.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await teacher.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await screenshot(teacher, 'Stundenende');
    } finally { await teacher.context().close(); }
  });

  await run('Mobil eine Freitextprüfung abgeben, null Punkte bestätigen und Ergebnis prüfen', async () => {
    const teacher = await pageFor('lehrer', 390);
    const pupil = await pageFor('schueler', 375);
    try {
      const r = await teacher.request.post(base + '/api/exams', { data: {
        classId: 'class_3', title: 'Wissen zum Gebet', targetStudentIds: ['user_yusuf'],
        questions: ['Wie viele Pflichtgebete gibt es täglich?', 'Wie heißt das Morgengebet?'].map(prompt => ({ prompt, type: 'text', points: 2 })),
      } });
      assert.ok(r.ok());
      const { exam } = await r.json();
      assert.ok((await teacher.request.post(base + '/api/exams/' + exam.id + '/publish')).ok());
      const route = 'pruefung/' + exam.id;
      await go(pupil, route);
      await pupil.locator('textarea').first().fill('Fünf');
      await pupil.locator('textarea').last().fill('Maghrib');
      await save(pupil, '/submit', () => click(pupil, 'Abgeben'));
      await see(pupil, /Abgegeben – das Ergebnis/);
      await go(teacher, route);
      await see(teacher, 'Freitext bewertet');
      const points = n => teacher.getByRole('spinbutton', { name: 'Punkte für Frage ' + n });
      await points(1).fill('2');
      assert.ok(await button(teacher, 'Freigeben').isDisabled());
      await save(teacher, '/grade', () => click(teacher, 'Speichern'));
      await teacher.reload();
      await see(teacher, 'Freitext bewertet');
      assert.equal(await points(1).inputValue(), '2');
      assert.equal(await points(2).inputValue(), '');
      await teacher.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await screenshot(teacher, 'Korrektur');
      await points(2).fill('0');
      await save(teacher, '/grade', () => click(teacher, 'Freigeben'));
      await see(teacher, /2\/4 · Freigegeben/);
      await pupil.reload();
      await see(pupil, /Ergebnis: 2\/4/);
      await see(pupil, /0\/2 P/);
      await screenshot(pupil, 'Ergebnis');
      assert.ok(await pupil.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally { await Promise.all([teacher, pupil].map(p => p.context().close())); }
  });

  await run('Mobil arbeiten Vertretung und Lehrkraft am selben Zeugnis, Eltern sehen nur die Freigabe', async () => {
    const teacher = await pageFor('lehrer', 390);
    const sub = await pageFor('vertretung', 390);
    const parent = await pageFor('eltern', 375);
    try {
      const period = await a.request.post(base + '/api/report-periods', { data: { name: 'Lernstand im Dezember' } });
      assert.ok(period.ok());
      const { period: { id: periodId } } = await period.json();
      for (const p of [teacher, sub]) {
        await go(p, 'berichte');
        await p.getByLabel('Zeitraum', { exact: true }).selectOption(periodId);
        await save(p, '/reports', () => p.getByText('Yusuf', { exact: true }).first().locator('..').getByRole('button', { name: /Öffnen|Erstellen/ }).click());
        await see(p, 'Entwurf speichern');
      }
      assert.equal(await button(sub, 'Freigeben').count(), 0);
      await see(sub, /Als Vertretung/);
      await screenshot(sub, 'Zeugnis-Entwurf');
      const path = '/reports/' + (await get(teacher, 'reports')).reports.find(r => r.periodId === periodId).id;
      await sub.locator('textarea').fill('Die Gebetszeiten bitte noch einmal wiederholen.');
      await save(sub, path, () => click(sub, 'Entwurf speichern'), 'PATCH');
      await click(teacher, 'Freigeben');
      await see(teacher, 'Aktuellen Stand laden');
      await click(teacher, 'Aktuellen Stand laden');
      await teacher.getByText('Kommentar der Lehrkraft').first().waitFor();
      await teacher.waitForFunction(() => document.querySelector('textarea')?.value.includes('Gebetszeiten'));
      const grades = teacher.locator('fieldset label select');
      await grades.first().selectOption('2');
      await grades.nth(1).selectOption('1');
      await save(teacher, path, () => click(teacher, 'Freigeben'), 'PATCH');
      await see(teacher, 'Freigabe zurücknehmen');
      assert.equal(await teacher.locator('textarea').count(), 0);
      await go(parent, 'berichte');
      await parent.getByText('Lernstand im Dezember', { exact: true }).first().click();
      await see(parent, 'Gesamtdurchschnitt');
      await see(parent, '1,5');
      assert.equal(await button(parent, 'Freigabe zurücknehmen').count(), 0);
      await screenshot(parent, 'Familie');
      assert.equal(await parent.getByRole('button', { name: 'Zurück', exact: true }).count(), 1);
      await click(parent, 'Zurück');
      await see(parent, 'Lernstand im Dezember');
      teacher.once('dialog', d => d.accept());
      await save(teacher, path, () => click(teacher, 'Freigabe zurücknehmen'), 'PATCH');
      await see(teacher, 'Entwurf speichern');
      await click(teacher, 'Zurück');
      await see(teacher, 'Zeugnis erstellen oder öffnen');
      // Altes Listenelement erneut antippen, ohne zuvor die Seite zu aktualisieren.
      await parent.getByText('Lernstand im Dezember', { exact: true }).click();
      await parent.getByText('Lernstand im Dezember', { exact: true }).waitFor({ state: 'hidden' });
      await see(parent, /Probezeit/);
      assert.equal(await parent.getByText('Lernstand im Dezember', { exact: true }).count(), 0);
    } finally { await Promise.all([teacher, sub, parent].map(p => p.context().close())); }
  });

  await run('Chat mobil zeigt Lesebestätigungen nur der Lehrkraft, die Vorschau liest nichts', async () => {
    const teacher = await pageFor('lehrer', 390);
    const parent = await pageFor('eltern', 375);
    try {
      const body = 'Den Stundenplan für Yusuf habe ich eingetragen.';
      const res = await teacher.request.post(base + '/api/threads', {
        data: { recipientId: 'user_eltern', childId: 'user_yusuf', body },
      });
      assert.ok(res.ok());
      const { threadId } = await res.json();
      const last = p => p.locator('.chat-surface .chat-bubble').filter({ hasText: body });
      const read = async () => (await get(teacher, 'threads/' + threadId + '?peek=1')).thread.messages.at(-1).read;
      await go(teacher, 'nachrichten/' + threadId);
      await last(teacher).getByLabel('Noch nicht gelesen').waitFor();
      await go(parent, 'nachrichten');
      await click(parent, 'Ungelesen');
      const row = parent.locator('.chat-row').filter({ hasText: body });
      await row.click({ button: 'right' });
      await parent.getByRole('dialog').getByText(body, { exact: true }).waitFor();
      assert.equal((await read()).seen, false);
      await click(parent, 'Chat öffnen');
      await last(parent).waitFor();
      assert.equal((await read()).seen, true);
      assert.equal(await parent.locator('.chat-surface [aria-label^="Gelesen"], .chat-surface [aria-label="Noch nicht gelesen"]').count(), 0);
      assert.equal(await parent.locator('[data-dbz-fullscreen]').getByText(/zuletzt online/).count(), 0);
      await last(teacher).locator('[aria-label^="Gelesen am"]').waitFor({ timeout: 10000 });
      await screenshot(teacher, 'Gelesen');
      await last(parent).click({ button: 'right' });
      assert.equal(await button(parent, 'Zurückrufen').count(), 0);
      await save(parent, '/react', () => click(parent, 'Reaktion 👍'));
      await click(parent, 'Zurück zur Übersicht');
      await parent.locator('.chat-row').filter({ hasText: body }).waitFor({ state: 'hidden' });
    } finally { await Promise.all([teacher, parent].map(p => p.context().close())); }
  });

  await run('Chat mobil wechselt zwischen Sprachnachricht, Anhang und Senden auf 320 Pixeln', async () => {
    const p = await pageFor('eltern', 320);
    try {
      const { contacts } = await get(p, 'message-contacts');
      const c = contacts.find(item => item.childId === 'user_yusuf' && item.classId === 'class_3');
      const res = await p.request.post(base + '/api/threads', { data: { recipientId: c.id, body: 'جزاكم الله خيرا' } });
      assert.ok(res.ok());
      const { threadId } = await res.json();
      await go(p, 'nachrichten/' + threadId);
      const input = p.getByRole('textbox', { name: 'Nachricht', exact: true });
      const mic = button(p, 'Sprachnachricht aufnehmen');
      const send = button(p, 'Nachricht senden');
      await mic.waitFor();
      assert.equal(await send.count(), 0);
      await p.locator('.chat-write input[type=file]').setInputFiles({ name: 'Notiz.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
      await send.waitFor();
      assert.equal(await mic.count(), 0);
      await click(p, 'Anhang entfernen');
      await mic.waitFor();
      await input.fill('السلام عليكم');
      assert.equal(await input.evaluate(el => getComputedStyle(el).direction), 'rtl');
      assert.equal(await mic.count(), 0);
      assert.ok(await p.locator('.chat-write').evaluate(el => el.scrollWidth <= el.clientWidth));
      await save(p, '/messages', () => send.click());
      await mic.waitFor();
      await p.locator('.chat-surface').getByText('السلام عليكم', { exact: true }).last().waitFor();
      assert.equal(await p.locator('.chat-surface [role="img"][aria-label*="elesen"]').count(), 0);
      assert.ok(await p.locator('.chat-surface').evaluate(el => el.scrollWidth === el.clientWidth));
      await screenshot(p, 'ChatSchmal');
    } finally { await p.context().close(); }
  });

  await run('Chat durchsuchen und nach neuer Nachricht an der Lesestelle bleiben', async () => {
    const teacher = await pageFor('lehrer', 375);
    const parent = await pageFor('eltern', 390);
    try {
      const { contacts } = await get(parent, 'message-contacts');
      const c = contacts.find(item => item.childId === 'user_yusuf' && item.classId === 'class_3');
      const start = await parent.request.post(base + '/api/threads', { data: { recipientId: c.id, body: 'Treffpunkt am Sonntag' } });
      assert.ok(start.ok());
      const { threadId } = await start.json();
      const add = async body => {
        const res = await parent.request.post(base + '/api/threads/' + threadId + '/messages', { data: { body } });
        assert.ok(res.ok());
      };
      for (let i = 1; i <= 14; i++) await add('Welche Seite brauchen wir für die nächste Wiederholung? Gruppe ' + i);
      await add('Treffpunkt am Montag');
      await go(teacher, 'nachrichten/' + threadId);
      await click(teacher, 'Im Chat suchen');
      await teacher.getByRole('searchbox', { name: 'Im Chat suchen' }).fill('treffpunkt');
      const match = teacher.locator('.chat-surface [data-found]');
      await match.getByText('Treffpunkt am Sonntag').waitFor();
      await click(teacher, 'Nächster Treffer');
      await match.getByText('Treffpunkt am Montag').waitFor();
      await click(teacher, 'Vorheriger Treffer');
      await match.getByText('Treffpunkt am Sonntag').waitFor();
      await click(teacher, 'Suche schließen');
      const list = teacher.locator('.chat-surface');
      await list.evaluate(el => { el.scrollTop = 0; });
      await button(teacher, 'Zur neuesten Nachricht').waitFor();
      await add('Noch eine wichtige Frage.');
      await list.getByText('Noch eine wichtige Frage.').waitFor({ timeout: 10000 });
      assert.ok(await list.evaluate(el => el.scrollTop < 10));
      await click(teacher, 'Zur neuesten Nachricht');
      assert.ok(await list.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 2));
    } finally { await Promise.all([teacher, parent].map(p => p.context().close())); }
  });

  await run('Glocke aktualisiert sich bei Push und lässt Geschwister getrennt', async () => {
    const teacher = await pageFor('lehrer', 390);
    const parent = await pageFor('eltern', 375);
    try {
      await go(parent, 'benachrichtigungen');
      const search = parent.getByRole('searchbox', { name: 'Mitteilungen suchen' });
      await search.fill('Lesekreis');
      for (const [childId, body] of [['user_yusuf','Lesekreis Montag'],['user_yusuf','Lesekreis Dienstag'],['user_amina','Lesekreis Mittwoch']]) {
        const res = await teacher.request.post(base + '/api/threads', {
          data: {recipientId:'user_eltern',childId,body},
        });
        assert.ok(res.ok());
      }
      await parent.evaluate(() => window.dispatchEvent(new Event('dbz:notifications')));
      await see(parent, 'Lesekreis Mittwoch');
      await see(parent, 'Lesekreis Dienstag');
      await click(parent, /Weitere Nachrichten/);
      await see(parent, 'Lesekreis Montag');
      assert.equal(await button(parent,'Alle als gelesen').isDisabled(), true);
    } finally { await Promise.all([teacher,parent].map(p=>p.context().close())); }
  });

  await run('Klassenfächer und unabhängige Freigabe auf drei Bildschirmgrößen',async()=>{
    const teacher=await pageFor('lehrer',820),lead=await pageFor('leitung',1366),parent=await pageFor('eltern',390);
    try {
      const response=await lead.request.post(base+'/api/report-periods',{data:{name:'Zeugnis mit Zeichnung'}});
      const {period}=await response.json();
      const navigate=async p=>{
        await go(p,'berichte');
        await p.getByLabel('Zeitraum',{exact:true}).selectOption(period.id);
        const selector=p.getByLabel('Klasse',{exact:true});
        if(await selector.count())await selector.selectOption('class_3');
      };
      const open=p=>save(p,'/reports',()=>p.getByText('Yusuf',{exact:true}).first().locator('..').getByRole('button',{name:/Öffnen|Erstellen/}).click());
      await navigate(teacher);
      await teacher.getByText('Zeugnisfächer einrichten').click();
      await teacher.getByLabel('Fächer',{exact:true}).fill('Arabisch\nFiqh\nHausaufgaben');
      await save(teacher,'/report-template',()=>click(teacher,'Vorlage aktivieren'),'PATCH');
      const {report}=await open(teacher);
      assert.equal(report.periodId,period.id);
      await teacher.locator('label').filter({hasText:'Arabisch'}).locator('select').selectOption('2');
      await teacher.getByText('Handschriftlich unterschreiben').click();
      const drawing=teacher.locator('details[open] .touch-none').first();
      await drawing.scrollIntoViewIfNeeded();
      const box=await drawing.boundingBox();
      await teacher.mouse.move(box.x+10,box.y+30);await teacher.mouse.down();
      for(const [x,y] of [[35,15],[50,35],[90,30]])await teacher.mouse.move(box.x+x,box.y+y,{steps:5});
      await teacher.mouse.up();
      await drawing.locator('polyline').first().waitFor({state:'attached'});
      await screenshot(teacher,'Fachnoten');
      await save(teacher,'/reports/'+report.id,()=>click(teacher,'Als Lehrkraft zeichnen'),'PATCH');
      await navigate(lead);
      await open(lead);
      await see(lead,/Gezeichnet von/);
      await lead.locator('svg[aria-label="Handschriftliche Unterschrift"] polyline').first().waitFor({state:'attached'});
      await save(lead,'/reports/'+report.id,()=>click(lead,'Freigeben'),'PATCH');
      await go(parent,'berichte');
      await see(parent,/Zeugnis mit Zeichnung/,15000);
      for(const p of [teacher,lead]){
        await go(p,'kalender');await p.locator('.dbz-calendar').waitFor();
        await p.waitForTimeout(600);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await screenshot(p,p===teacher?'Kalender-Tablet':'Kalender-Desktop');
      }
    }finally{await Promise.all([teacher,lead,parent].map(p=>p.context().close()));}
  });
  await run('Koran und Kalender behalten die Ansicht nach einem Bereichswechsel',async()=>{
    const p=await pageFor('schueler',375);
    try{
      await go(p,'quran');await tab(p,'Lernstand');
      await go(p,'kalender');await tab(p,'Woche');
      await go(p,'quran');await p.getByRole('tab',{name:'Lernstand',selected:true}).waitFor();
      await tab(p,'Lesen');await click(p,/Muṣḥaf öffnen/);await p.locator('.mushaf-immersive').getByText(/[ء-ي]/).first().waitFor();
      await go(p,'kalender');await p.getByRole('tab',{name:'Woche',selected:true}).waitFor();
    }finally{await p.context().close();}
  });
  await run('Förderplan und Quiz vom Lehrerpult bis zur Familie',async()=>{
    const teacher=await pageFor('lehrer',390),leader=await pageFor('leitung',1280),pupil=await pageFor('schueler',390),parent=await pageFor('eltern',390);
    try{
      await go(teacher,'dashboard');await see(teacher,'Förderpläne');await screenshot(teacher,'Lehrerpult');
      await go(leader,'leitung');await see(leader,'Frühwarnung');await screenshot(leader,'Leitung');
      await go(teacher,'schulbetrieb?ansicht=lernen');
      await teacher.getByLabel('Klasse filtern').selectOption('class_3');
      await teacher.locator('summary').filter({hasText:'Yusuf'}).first().click();
      const f=teacher.locator('details.learning-person[open] form').filter({has:teacher.locator('[name=target]')});
      await f.locator('[name=target]').fill('Lesefluss verbessern');
      await f.locator('[name=step]').fill('Pro Woche zwei Absätze vorlesen');
      await f.locator('[name=due]').fill(new Date(Date.now()+7*86400000).toISOString().slice(0,10));
      await save(teacher,'/learning/class_3',()=>click(teacher,'Lernziel speichern'));
      await see(teacher,'Lesefluss verbessern');
      await teacher.waitForTimeout(3000);await screenshot(teacher,'Lernziele');
      const quiz=await teacher.request.post(base+'/api/quiz',{data:{title:'Wortschatz · Woche 3',classId:'class_3',mode:'homework',seconds:30,deadline:new Date(Date.now()+3600000).toISOString(),items:[{text:'Was bedeutet كتاب?',options:['Buch','Stift'],correct:0}]}});
      assert.ok(quiz.ok());
      await go(pupil,'aufgaben');await see(pupil,'Lesefluss verbessern');await screenshot(pupil,'Aufgaben');
      await pupil.getByRole('link',{name:/Quiz öffnen/}).first().click();await click(pupil,'Mitmachen');await click(pupil,/A · Buch/);
      await see(pupil,'Auswertung');
      await go(parent,'aufgaben');await see(parent,'Lesefluss verbessern');
      await see(parent,/Yusuf.*Erledigt/);await screenshot(parent,'Eltern');
      await go(pupil,'kalender');await tab(pupil,'Tag');await pupil.waitForTimeout(500);await screenshot(pupil,'Tageskalender');
    }finally{await Promise.all([teacher,leader,pupil,parent].map(p=>p.context().close()));}
  });
  await run('Seitenleisten, iPad-Kalender und freiwillige Familienhinweise',async()=>{
    for(const role of ['eltern','leitung','lehrer']){
      const p=await pageFor(role,1440);
      try {
        await go(p,'kalender');
        await click(p,'Seitenleiste lösen (automatisch ausblenden)');
        await click(p,'Seitenleiste einblenden');
        await click(p,'Seitenleiste anheften');
        const search=p.getByRole('searchbox',{name:'Menü durchsuchen'});
        await search.fill(role==='eltern'?'Aufgaben':'Anwesenheit');
        const menu=p.getByRole('navigation',{name:'Hauptmenü'});
        const link=menu.getByRole('link',{name:role==='eltern'?/Aufgaben/:/Anwesenheit/});
        await link.waitFor();
        if(role==='leitung') {
          await search.fill('');
          await screenshot(p,'Mac-Kalender');
          await p.setViewportSize({width:820,height:1100});
          await tab(p,'Monat');
          await p.waitForTimeout(450);
          const agenda=await p.locator('.calendar-agenda').boundingBox();
          const grid=await p.locator('.calendar-split > :first-child').boundingBox();
          assert.ok(agenda.x>=grid.x+grid.width-1 && Math.abs(agenda.y-grid.y)<2);
          await screenshot(p,'iPad-Kalender');
          await p.setViewportSize({width:1440,height:900});
          await go(p,'schulbetrieb');
          await see(p,/Aktuell vor Ort/);
          await screenshot(p,'Tagesstand');
        } else if(role==='eltern') {
          await link.click();
          await p.getByText('Wochenhinweise für Eltern · Aus').click();
          const box=p.getByRole('checkbox',{name:/Für alle verknüpften Kinder/});
          await box.click();
          await see(p,'Wochenhinweise für Eltern · Ein');
          await p.reload();
          await p.getByText('Wochenhinweise für Eltern · Ein').click();
          await screenshot(p,'Familie');
          await box.click();
          await see(p,'Wochenhinweise für Eltern · Aus');
        } else {
          await go(p,'schulbetrieb?ansicht=lernen');
          await p.locator('summary').filter({hasText:'Yusuf'}).first().click();
          await p.locator('details[open] figcaption').filter({hasText:'Verspätungen in Minuten'}).waitFor();
          await screenshot(p,'Entwicklung');
        }
      } finally {await p.context().close();}
    }
  });
  }
  await run('Keine unerwarteten Browserfehler', () => assert.deepEqual(errors, []));
  console.log(`${results.filter(Boolean).length}/${results.length} Abläufe bestanden`);
} finally {
  if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  await browser?.close();
  rmSync(tmp, { recursive: true, force: true });
}
