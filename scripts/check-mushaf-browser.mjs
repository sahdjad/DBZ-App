// Run from project root with playwright-core and Chromium. Local component fixture only.
import {createServer} from '../client/node_modules/vite/dist/node/index.js';
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
const out=process.env.QA_SHOTS;
if(out)mkdirSync(out,{recursive:true});
process.chdir('client');
const server=await createServer({root:process.cwd(),server:{host:'127.0.0.1',open:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM||'/usr/bin/chromium'});
 const p=await browser.newPage({viewport:{width:390,height:844}});
 p.on('pageerror',err=>console.error(err.message));
 await p.route('**/__test',r=>r.fulfill({contentType:'text/html',body:'<div data-testid="mushaf-scroll" style="height:100vh"></div>'}));
 await p.goto(server.resolvedUrls.local[0]+'__test');
 await p.evaluate(async()=>{
  const refresh=(await import('/@react-refresh')).default;
  refresh.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};
  window.$RefreshSig$=()=>type=>type;
  window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');
  const {default:Page}=await import('/src/components/mushaf/MushafPage.jsx');
  const {preparePage}=await import('/src/lib/mushafPages.js');
  const {pinPageFonts}=await import('/src/lib/mushafFont.js');
  const {createElement}=(await import('/node_modules/.vite/deps/react.js')).default;
  const {createRoot}=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;
  const {flushSync}=(await import('/node_modules/.vite/deps/react-dom.js')).default;
  const root=createRoot(document.querySelector('div'));
  window.draw=async n=>{
    pinPageFonts([n]);
    const data=await preparePage(n);
    flushSync(()=>root.render(createElement(Page,{data,prefs:{view:'mushaf',layout:'tight'},surahName:s=>'Sure '+s})));
    await document.fonts.ready;
    const words=[...document.querySelectorAll('.mushaf-word')];
    const expected=data.lines.flatMap(l=>l.words||[]);
    const faces=[...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family);
    const bad=words.filter((w,i)=>{
      const r=w.getBoundingClientRect();
      return w.textContent!==expected[i].g||!getComputedStyle(w).fontFamily.includes('qpc2-p'+n)||r.width<=0||r.left<0||r.right>innerWidth||r.bottom>innerHeight||getComputedStyle(w).visibility!=='visible';
    });
    return {n,count:words.length,expected:expected.length,bad:bad.length,font:faces.includes('qpc2-p'+n),bsml:!document.querySelector('.mushaf-basmala')||faces.includes('qpc2-bsml')};
  };
 });
 const errors=[];
 for(const n of [603,...Array.from({length:604},(_,i)=>i+1),582,1,603]){
   const r=await p.evaluate(n=>window.draw(n),n);
   if(r.bad||r.count!==r.expected||!r.font||!r.bsml) errors.push(r);
   if(out && (n>=582||process.env.ALL_PAGES))await p.locator('article').screenshot({path:out+'/'+n+'.png'});
   if(n%100===0)console.log(n,errors.length);
 }
 console.log(errors.slice(0,5));
 assert.equal(errors.length,0);
 console.log('604 Seiten samt Rücksprüngen geprüft.');
}finally{await browser?.close();await server.close()}
