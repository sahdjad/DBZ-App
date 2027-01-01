// Externe Referenz lokal prüfen. Keine heruntergeladenen Texte in die App übernehmen.
// curl -fsSL https://api.quran.com/api/v4/quran/verses/code_v2 -o /tmp/qcf.json
// node scripts/check-mushaf-reference.mjs /tmp/qcf.json
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {buildQuranIndex} from '../client/src/lib/recitation/quranIndex.js';
const dir=new URL('../client/public/mushaf/qpc-v2/',import.meta.url);
const read=file=>JSON.parse(readFileSync(new URL(file,dir),'utf8'));
const meta=read('meta.json');
import hashes from '../client/src/lib/mushafHashes.js';
assert.deepEqual(meta.fonts, hashes);
const index=buildQuranIndex(read('../../quran/index-v2.json'));
const verses=JSON.parse(readFileSync(process.argv[2],'utf8')).verses;
assert.equal(verses.length,6236);
let count=0,words=0,head=0,bsml=0,final=0;
for(const [file,expected] of Object.entries(meta.fonts)){
 const bytes=readFileSync(new URL('fonts/'+file,dir));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,file);
}
for(let p=1;p<=604;p++){
 const data=read('pages/'+String(p).padStart(3,'0')+'.json');
 assert.equal(data.page,p);
 assert.equal(data.firstVerse,verses[count].verse_key);
 assert.equal(index.pageStart[p-1],count+1);
 let glyphs='';
 for(const l of data.lines){
   if(l.type==='surah'){assert.equal(l.surah,++head);assert.equal(meta.surahHeaderPage[head-1],p);continue;}
   if(l.type==='basmala'){assert.notEqual(head,9);bsml++;continue;}
   for(const w of l.words){
     const verse=verses[count];
     assert.equal(w.v,verse.verse_key,'Reihenfolge auf Seite '+p);
     assert.equal(verse.v2_page,p,w.v);
     glyphs+=w.g;
     if(!w.e){
       const [s,a]=w.v.split(':').map(Number);
       const g=index.wordOf(s,a,w.x??w.p);
       assert.equal(index.pageOf(g),p,w.v);
       if(w.part!==2){assert.equal(g,words,w.v);words+=w.xn||1;}
     }else{
       assert.equal(glyphs.replace(/\s/g,''),verse.code_v2.replace(/\s/g,''),w.v);
       glyphs='';count++;
       if(p>=582)final++;
     }
   }
 }
 assert.equal(glyphs,'');
 assert.equal(data.lastVerse,verses[count-1].verse_key);
}
assert.deepEqual([count,words,head,bsml,final],[6236,index.total,114,112,564]);
console.log({pages:604,verses:count,indexWords:words,headers:head,basmala:bsml,juz30:final,fonts:Object.keys(meta.fonts).length});
