import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildQuranIndex } from '../recitation/quranIndex.js';
import { LiveTracker } from '../recitation/liveTracker.js';
import { createWordBook, WordVerifier, verifiedTake } from '../asr/wordVerifier.js';
import { reviewAyat } from '../recitation/review.js';

const ix = buildQuranIndex(JSON.parse(fs.readFileSync(new URL('../../../public/quran/index-v2.json', import.meta.url))));
const ref = JSON.parse(fs.readFileSync(new URL('../../../node_modules/@tilawa/core/assets/ref-v3.json',import.meta.url)));
const book = createWordBook(ref);
const at = (a,w) => ix.wordOf(2,a,w);
const id = (ayah,word) => ({surah:2,ayah,word});
const phones = (a,w) => ref.ayahs.find(x=>x.s===2 && x.a===a).p.split('|')[w-1];
function setup(ayah, start=1) {
  const tr = new LiveTracker(ix);
  const output = [];
  const v = new WordVerifier(book,event => {
    output.push(event);
    tr.accept({event,runId:1,reading:false});
  });
  let frame=0;
  const lock=(a,w,first,confidence=1)=>v.events([{type:'position',state:'locked',timeMs:frame*40,
    observed:[{word:id(a,w),span:{start:id(a,first)},confidence,per:0}]}]);
  const say = (text, boundary=true) => {
    for(const p of text+(boundary?'|':'')) v.phone({p,start:frame,end:frame++,conf:.96},40);
  };
  const read=(a,first,last)=>{for(let w=first;w<=last;w++) say(phones(a,w));};
  lock(ayah,start,start);
  return {tr,v,lock,say,read,output};
}

test('Wortanfang mit perfekter Positionsmeldung bleibt auch beim Abbruch verdeckt',()=>{
  for (const [w,n] of [[4,5],[7,7],[14,6]]) {
    const {tr,lock,read,say,v}=setup(102);
    read(102,1,w-1);
    lock(102,w,1);
    say(phones(102,w).slice(0,n),false);
    assert.equal(tr.current,at(102,w-1));
    v.finish();
    assert.equal(tr.counts().memory,w-1);
    assert.equal(tr.issues.size,0);
    assert.equal(tr.marks.has(at(102,w)),false);
  }
});

test('Vollständige Pausenform zählt am Ende, eine gedehnte Silbe allein nie',()=>{
  const {tr,say,v}=setup(102,7);
  const form=ref.ayahs.find(x=>x.s===2 && x.a===102).waqf[6][0];
  say(form.slice(0,-1),false);
  v.pause();
  assert.equal(tr.marks.size,0);
  say(form.slice(-1),false);
  v.pause();
  assert.equal(tr.current,at(102,7));
});

test('2:136 bleibt nach einem fremden Schlusswort verankert, auch bei sicheren Sprungmeldungen',()=>{
  const {tr,v,lock,read}=setup(136,24);
  read(136,24,30);
  lock(138,10,8,.99);
  v.events([{type:'checker',state:'confirmed',errorClass:'skipped_passage',location:id(136,29)}]);
  read(138,10,10);
  assert.equal(tr.current,at(136,30));
  assert.equal(tr.checking.g,at(136,31));
  assert.equal(tr.marks.has(at(136,31)),false);
  read(137,1,3);
  assert.equal(tr.current,at(137,3));
  assert.deepEqual(tr.summary().wordIssues,[{word:'2:136:31',kind:'wrong_word'}]);
  assert.equal(tr.marks.has(at(138,10)),false);
});

test('Korrektur des Schlussworts direkt oder ab وَنَحْنُ löscht den Hinweis',()=>{
  for(const restart of [29,31]){
    const {tr,v,lock,read}=setup(136,24);
    read(136,24,30);
    lock(138,10,8,.64);
    read(138,10,10);
    read(136,restart,31);
    read(137,1,2);
    v.finish();
    assert.equal(tr.current,at(137,2));
    assert.deepEqual(tr.summary().wordIssues,[]);
    assert.deepEqual(tr.summary().approximateWords,[]);
    assert.equal(tr.counts().memory,10);
  }
});

test('Bei Wiederholung ab Ayah-Anfang keine Freigabe des nächsten Worts und keine doppelte Wertung',()=>{
  const {tr,read,lock}=setup(102);
  read(102,1,7);
  for(const start of [1,5,6,7]){
    lock(102,8,1);
    read(102,start,7);
    assert.equal(tr.current,at(102,7));
    assert.equal(tr.counts().memory,7);
    assert.equal(tr.marks.has(at(102,8)),false);
    assert.equal(tr.checking,undefined);
    assert.equal(tr.issues.size,0);
  }
  read(102,8,10);
  assert.equal(tr.counts().memory,10);
});

test('Auslassung bleibt bei Bestätigung der Fortsetzung am richtigen Wort',()=>{
  const {tr,read,v}=setup(102);
  read(102,1,6);
  read(102,8,11);
  v.finish();
  assert.deepEqual(tr.summary().missedWords,['2:102:7']);
  assert.equal(tr.summary().wordIssues[0].kind,'omitted_word');
  assert.equal(tr.current,at(102,11));
});

test('Verlauf zeigt Wörter je Ayah und räumt nach einer sauberen Wiederholung auf',()=>{
  const failed={wordIssues:[{word:'2:136:31',kind:'wrong_word'}],missedWords:['2:136:31'],approximateWords:['2:136:6']};
  const fixed={from:'2:136',to:'2:136',complete:true,scope:{kind:'focused'},counts:{memory:31}};
  assert.deepEqual(reviewAyat([failed],ix)[0].words,[6,31]);
  assert.deepEqual(reviewAyat([fixed,failed],ix),[]);
  assert.deepEqual(reviewAyat([failed,fixed,failed],ix)[0].count,1);
});

test('Ein einzelnes fremdes Wort und eine Pause geben keine andere Ayah frei',()=>{
  const {tr,lock,read,say,v}=setup(136,29);
  read(136,29,30);
  lock(138,10,8);
  say(phones(138,10),false);
  v.pause();
  assert.equal(tr.current,at(136,30));
  assert.equal(tr.checking.g,at(136,31));
  assert.equal(tr.issues.size,0);
  v.finish();
  assert.deepEqual(tr.summary().wordIssues,[{word:'2:136:31',kind:'wrong_word'}]);
  assert.equal(tr.current,at(136,30));
  assert.deepEqual(tr.anchor(),id(136,31));
});

test('Beim Einstieg ohne Wortanfang kein roter Fehler am ersten Wort',()=>{
  for (const focused of [false,true]) {
    const tr=new LiveTracker(ix);
    const v=new WordVerifier(book,event=>tr.accept({event,runId:1,reading:false}),focused?id(136,1):null);
    if (!focused) v.events([{type:'position',state:'locked',observed:[{
      word:id(136,2),span:{start:id(136,1)},confidence:.9,per:0
    }]}]);
    let frame=0;
    for (const text of [phones(136,1).slice(2),phones(136,2),phones(136,3)]) {
      for (const p of text+'|') v.phone({p,end:frame++},40);
    }
    v.finish();
    assert.equal(tr.issues.size,0);
    assert.deepEqual(tr.summary().approximateWords,focused?['2:136:1']:[]);
    assert.equal(tr.counts().memory,2);
  }
});

test('Gedrucktes Wort aus zwei Lautgruppen braucht beide im selben Durchgang',()=>{
  for(const [surah,ayah,word] of [[2,181,3],[8,6,4],[13,37,8]]) {
    const tr = new LiveTracker(ix);
    const speak=(word,runId=1,reading=false)=>tr.accept({event:{type:'word',word:{surah,ayah,word}},runId,reading});
    speak(word-1);
    const g=ix.wordOf(surah,ayah,word);
    speak(word);
    assert.equal(tr.marks.has(g),false);
    assert.deepEqual(tr.anchor(),{surah,ayah,word});
    speak(word+1,2);
    assert.equal(tr.marks.has(g),false);
    speak(word,2,true);
    speak(word+1,2);
    assert.equal(tr.marks.get(g),'read');
    assert.deepEqual(tr.anchor(),{surah,ayah,word:word+2});
  }
});

test('Unvollständige, mitgelesene und unterstützte Wiederholungen bleiben in der Liste',()=>{
  const failed={missedWords:['2:136:31']};
  const fixed={from:'2:136',to:'2:136',complete:true,scope:{kind:'focused',from:'2:136',to:'2:136'},counts:{memory:31}};
  for (const partial of [{complete:false},{counts:{memory:30}},{peeks:1},{hints:1},{ayahHints:1},
    {counts:{memory:30,read:1}},{counts:{memory:30,assisted:1}},{scope:{...fixed.scope,from:'2:135'}},
    {approximateWords:['2:136:1']},{wordIssues:[{word:'2:136:3',kind:'added_word'}]}]) {
    assert.ok(reviewAyat([{...fixed,...partial},failed],ix)[0].words.includes(31));
  }
  assert.equal(reviewAyat([fixed,failed],ix).length,0);
});

test('Fortlaufende Lautdaten werden genau einmal ausgewertet und danach freigegeben',async()=>{
  const cells=[],events=[];
  const phonemes=[...phones(136,1)].map((p,end)=>({p,end}));
  const take=verifiedTake({
    evidence:()=>cells,
    async pushAudio(){ cells.push({frameMs:40,phonemes}); return []; },
    async end(){ cells.push({frameMs:40,phonemes:[{p:'|',end:phonemes.length}]}); return []; }
  },book,e=>events.push(e),id(136,1));
  await take.pushAudio(new Float32Array(1600));
  assert.equal(cells.length,0);
  assert.equal(events.length,0);
  await take.end();
  assert.equal(cells.length,0);
  assert.deepEqual(events.map(x=>x.word),[id(136,1)]);
});

test('Bei einer erkannten Rückkehr innerhalb der Ayah erzeugt ein Anlaut keine Aufforderung',()=>{
  const {tr,lock,read,say,output}=setup(102);
  read(102,1,7);
  lock(102,5,1);
  say(phones(102,5).slice(1));
  assert.equal(tr.current,at(102,7));
  read(102,6,9);
  assert.equal(tr.current,at(102,9));
  assert.equal(tr.counts().memory,9);
  assert.equal(output.some(e=>e.type==='checker'),false);
});

test('Nur ein bestätigter Einschub bleibt beim nächsten korrekten Wort erhalten',()=>{
  const {tr,v,read}=setup(136,29);
  read(136,29,30);
  read(138,10,10);
  v.events([{type:'checker',state:'confirmed',errorClass:'added_word',location:id(136,31)}]);
  read(136,31,31);
  assert.equal(tr.counts().memory,3);
  assert.deepEqual(tr.summary().wordIssues,[{word:'2:136:31',kind:'added_word'}]);
  assert.equal(tr.summary().missedWords.length,0);
});
