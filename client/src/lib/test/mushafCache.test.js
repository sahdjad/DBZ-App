import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {preparePage,cachedPage,pageError} from '../mushafPages.js';
import {pinPageFonts,isPageFontLoaded} from '../mushafFont.js';

test('Nach langer Lektüre lädt An-Naba vor dem Anzeigen wieder die eigene Schrift',async t=>{
 let requests=0,broken=false,wrong=false;
 const old=globalThis.fetch;
 globalThis.document={fonts:new Set()};
 globalThis.FontFace=class{
   constructor(family){this.family=family}
   async load(){if(broken) throw Error('offline');return this}
 };
 globalThis.fetch=async path=>{
   if(path.includes('/fonts/'))return {ok:true,arrayBuffer:async()=>new Uint8Array(readFileSync(new URL('../../../public'+(wrong?'/mushaf/qpc-v2/fonts/p603.woff2':path),import.meta.url))).buffer};
   requests++;
   return {ok:true,json:async()=>JSON.parse(readFileSync(new URL('../../../public'+path,import.meta.url)))};
 };
 t.after(()=>{globalThis.fetch=old;delete globalThis.FontFace;delete globalThis.document});
 wrong=true;
 await assert.rejects(preparePage(602),/Seitenschrift/);
 assert.equal(!!cachedPage(602),false);
 wrong=false;
 const first=await preparePage(582);
 pinPageFonts([604]);
 for(let p=604;p>=580;p--)if(p!==582)await preparePage(p);
 await preparePage(1);
 assert.ok(isPageFontLoaded(604));
 assert.equal(isPageFontLoaded(582),false);
 assert.equal(!!cachedPage(582),false);
 const before=requests;
 broken=true;
 await assert.rejects(preparePage(582),/Seitenschrift/);
 assert.equal(!!cachedPage(582),false);
 assert.ok(pageError(582));
 broken=false;
 pinPageFonts([582]);
 const [a,b]=await Promise.all([preparePage(582),preparePage(582)]);
 assert.equal(a,b);
 assert.equal(cachedPage(582),first);
 assert.equal(requests,before);
 assert.equal(pageError(582),null);
 assert.ok(isPageFontLoaded(582));
});
