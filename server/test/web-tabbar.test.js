import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Geometrie im echten Browser mit dem kompilierten Stylesheet und isoliertem Layout.
const chrome = ['google-chrome', 'chromium', 'chromium-browser'].find(
  (c) => spawnSync(c, ['--version']).status === 0,
);
test(
  'Web-Tabbar am unteren Rand bei Scrollen und wechselnder Fensterhöhe',
  { skip: !chrome, timeout: 45000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-layout-'));
    try {
      const css = path.join(dir, 'layout.css');
      execFileSync(
        process.execPath,
        ['node_modules/tailwindcss/lib/cli.js', '-i', 'src/index.css', '-o', css],
        { cwd: 'client', timeout: 20000 },
      );
      const layout = fs.readFileSync('client/src/components/AppLayout.jsx', 'utf8');
      assert.ok(layout.includes('dbz-web-layout'));
      const nav = layout.match(/className="(dbz-tabbar [^"]+)"/)[1];
      const main = layout.match(/<main\b[^\n]*?className="(dbz-scroll [^"]+)"/)?.[1];
      assert.ok(main, 'Scrollbereich der App fehlt');
      fs.writeFileSync(
        path.join(dir, 'frame.html'),
        `<link rel="stylesheet" href="layout.css">
      <div class="app-h flex bg-bg overflow-hidden dbz-web-layout">
        <div class="relative flex-1 min-w-0 flex flex-col app-h">
          <main class="${main}"><div style="height:3000px"></div><footer>Ende</footer></main>
        </div>
        <nav class="${nav}" style="padding-bottom:34px"><div style="height:56px"></div></nav>
      </div>`,
      );
      const file = path.join(dir, 'index.html');
      fs.writeFileSync(
        file,
        `<!doctype html><iframe src="frame.html"></iframe><output></output>
      <script>window.onload=()=>{
        const frame=document.querySelector('iframe'), doc=frame.contentDocument;
        const main=doc.querySelector('main'),nav=doc.querySelector('nav');
        let checks=0;
        for(const [w,h] of [[375,667],[390,844],[390,690],[414,896],[414,720],[320,568]]){
          frame.width=w;frame.height=h; frame.getBoundingClientRect();
          main.style.paddingBottom=(nav.offsetHeight+32)+'px';
          for(const y of [0,400,9999]){
            main.scrollTop=y;
            const r=nav.getBoundingClientRect();
            if(r.bottom!==h||r.left!==0||r.right!==w||r.height<90|| (y && !main.scrollTop))throw Error('position');
            if(y===9999 && doc.querySelector('footer').getBoundingClientRect().bottom>r.top)throw Error('end');
            checks++;
          }
        }
        doc.documentElement.setAttribute('data-dbz-typing','');
        if(frame.contentWindow.getComputedStyle(nav).visibility!=='hidden')throw Error('typing');
        document.querySelector('output').textContent=checks;
      }</script>`,
      );
      const playwright = await import('playwright-core').catch(() => null);
      if (playwright) {
        const browser = await playwright.chromium.launch({
          executablePath: execFileSync('which', [chrome], { encoding: 'utf8' }).trim(),
        });
        try {
          const page = await browser.newPage();
          await page.route('http://localhost/**', (route) => {
            const name = new URL(route.request().url()).pathname.slice(1);
            if (!['frame.html', 'index.html', 'layout.css'].includes(name)) return route.abort();
            return route.fulfill({ path: path.join(dir, name) });
          });
          await page.goto('http://localhost/index.html');
          assert.equal(await page.locator('output').textContent(), '18');
        } finally {
          await browser.close();
        }
      } else {
        const result = execFileSync(
          chrome,
          [
            '--headless',
            '--disable-gpu',
            '--allow-file-access-from-files',
            '--user-data-dir=' + path.join(dir, 'profile'),
            '--dump-dom',
            pathToFileURL(file).href,
          ],
          { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        assert.match(result, /<output>18<\/output>/);
      }
      t.diagnostic('18 Positionen, simulierte 34px Safe Area, Listenende und Eingabemodus');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
