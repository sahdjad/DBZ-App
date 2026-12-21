import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildQuranIndex } from '../recitation/quranIndex.js';
import { comparisons, verseWords } from '../recitation/similarAyat.js';
import { createWordBook, WordVerifier } from '../asr/wordVerifier.js';
import { LiveTracker } from '../recitation/liveTracker.js';
import { AcousticEvidence, WordEnd } from '../asr/wordEnd.js';

const json=path=>JSON.parse(fs.readFileSync(new URL('../../../'+path,import.meta.url)));
const ix=buildQuranIndex(json('public/quran/index-v2.json'));
const ref=json('node_modules/@tilawa/core/assets/ref-v3.json');
const book=createWordBook(ref);
const id=(surah,ayah,word=1)=>({surah,ayah,word});
const phones=(s,a)=>ref.ayahs.find(x=>x.s===s&&x.a===a).p.split('|');
function exercise(start,focused=false) {
  const events=[];
  const v=new WordVerifier(book,e=>events.push(e),focused?start:null);
  const lock=word=>v.events([{type:'position',state:'locked',observed:[{word,span:{start:word},confidence:1,per:0}]}]);
  lock(start);
  let frame=0;
  function read(words) {
    for(const word of words) for(const p of word+'|') v.phone({p,conf:.98,end:frame++},40);
  }
  return {v,events,read,lock,words:()=>events.filter(e=>e.type==='word').map(e=>e.word)};
}

test('Beide Juzʾ enthalten nur vollständige Ayat mit gültigen Wortpositionen',()=>{
  for(const [juz,pairs] of Object.entries(comparisons)){
    const [start,end]=ix.juzRange(+juz);
    for(const pair of pairs) for(const [s,a,marks] of pair){
      const [from,to]=ix.ayahRange(s,a,a);
      assert.ok(from>=start && to<=end);
      const page=ix.pageOfAyah(s,a);
      const text=verseWords(json('public/mushaf/qpc-v2/pages/'+String(page).padStart(3,'0')+'.json'),[s,a]);
      assert.equal(text.length,to-from);
      assert.ok(marks.every(i=>i>=1 && i<=text.length));
    }
  }
});

test('Alle exakt mehrfach vorkommenden Ayat bleiben beim isolierten Einstieg ohne Wertung',()=>{
  const counts=new Map();
  for(const {p} of ref.ayahs) counts.set(p,(counts.get(p)||0)+1);
  let n=0;
  for(const {s,a,p} of ref.ayahs){
    if(counts.get(p)<2) continue;
    const x=exercise(id(s,a));
    x.read(p.split('|'));
    x.v.finish();
    assert.equal(x.events.some(e=>['word','checker'].includes(e.type)),false,s+':'+a);
    n++;
  }
  assert.equal(n,282);
});

test('Eine Folgestelle löst den falschen ersten Suchtreffer in Ar-Raḥmān auf',()=>{
  const x=exercise(id(55,13));
  x.read(phones(55,30));
  assert.deepEqual(x.words(),[]);
  x.read(phones(55,31));
  assert.deepEqual(x.words()[0],id(55,30));
  assert.deepEqual(x.words().at(-1),id(55,31,phones(55,31).length));
});

test('Gesicherte Position bleibt trotz identischer Ayah und fremder Modellmeldung bestehen',()=>{
  const x=exercise(id(55,29));
  x.read(phones(55,29));
  x.lock(id(55,13));
  x.read(phones(55,30));
  assert.equal(x.words().at(-1).ayah,30);
  assert.equal(x.events.some(e=>e.type==='checker'),false);
});

test('Gezieltes Üben kennt die Position und wartet nicht auf eine Folge-Ayah',()=>{
  const x=exercise(id(2,141),true);
  x.read(phones(2,141));
  assert.equal(x.words().length,phones(2,141).length);
});

test('Bei Al-Falaq und An-Nās entscheidet das vierte Wort',()=>{
  const x=exercise(id(113,1));
  x.read(phones(114,1).slice(0,3));
  assert.deepEqual(x.words(),[]);
  x.read(phones(114,1).slice(3));
  assert.deepEqual(x.words().at(-1),id(114,1,4));
});

test('Ähnliches Schlusswort erhält nur einen Hinweis und verschwindet nach Korrektur',()=>{
  for (const correct of [true,false]){
    const x=exercise(id(113,1),true);
    x.read(phones(114,1));
    const note=x.events.find(e=>e.state==='suspected');
    assert.equal(note.reason,'similar');
    assert.deepEqual(note.alternative,id(114,1,4));
    assert.deepEqual(note.location,id(113,1,4));
    if(correct) x.read(phones(113,1).slice(3));
    x.v.finish();
    assert.equal(x.events.some(e=>e.state==='confirmed'),false);
    assert.equal(x.events.some(e=>e.state==='uncertain'),!correct);
    assert.equal(x.words().length,correct?4:3);
  }
});

test('Gehaltene Positionsmeldung alleine bestätigt kein Wort, die vollständige Lautfolge löst sie auf',()=>{
  const events=[];
  const v=new WordVerifier(book,e=>events.push(e));
  v.events([{type:'position',state:'locked',spanHold:true,observed:[{
    word:id(114,1,4),span:{start:id(114,1)},confidence:1,per:0}]}]);
  let frame=0;
  for(const [j,word] of phones(114,1).entries()){
    assert.equal(events.filter(e=>e.type==='word').length,0,j);
    for(const p of word+'|') v.phone({p,conf:.98,end:frame++},40);
  }
  assert.deepEqual(events.at(-1).word,id(114,1,4));
});

test('Vorläufiger Treffer für Al-Falaq lässt erst das vierte vollständige Wort von An-Nās entscheiden',()=>{
  for (const confidence of [.98,.4]) {
    const events=[];
    const v=new WordVerifier(book,e=>events.push(e));
    v.events([{type:'position',state:'ambiguous',observed:[{
      word:id(113,1,3),span:{start:id(113,1)},confidence:.9,per:0}]}]);
    let frame=0;
    for(const word of phones(114,1)){
      assert.equal(events.some(e=>e.type==='word'),false);
      for(const p of word+'|') v.phone({p,conf:confidence,end:frame++},40);
    }
    const words=events.filter(e=>e.type==='word').map(e=>e.word);
    assert.deepEqual(words,confidence>.7 ? [1,2,3,4].map(n=>id(114,1,n)) : []);
  }
});

test('Al-Dschumuʿa und At-Taghābun bleiben bei vorläufiger Suche bis zum neunten Wort offen',()=>{
  for (const surah of [62,64]) {
    const events=[];
    const v=new WordVerifier(book,e=>events.push(e));
    v.events([{type:'position',state:'acquiring',observed:[{
      word:id(64,1,5),span:{start:id(64,1)},confidence:.9,per:0}]}]);
    let frame=0;
    for(const word of phones(surah,1).slice(0,9)){
      assert.equal(events.some(e=>e.type==='word'),false);
      for(const p of word+'|') v.phone({p,conf:.98,end:frame++},40);
    }
    const words=events.filter(e=>e.type==='word').map(e=>e.word);
    assert.deepEqual(words,Array.from({length:9},(_,j)=>id(surah,1,j+1)));
    assert.equal(events.some(e=>e.type==='checker'),false);
  }
});

function previewRun(start, focused=false) {
  const tr=new LiveTracker(ix);
  const events=[];
  const v=new WordVerifier(book,event=>{
    events.push(event);
    tr.accept({event,runId:1});
  },focused?start:null);
  v.events([{type:'position',state:'locked',observed:[{word:start,span:{start},confidence:1,per:0}]}]);
  let frame=0;
  function say(s,proof=true,conf=.95) {
    for(const p of s) {
      if(proof && p!=='|') v.evidence.peaks.push({p,ms:frame*40});
      v.phone({p,start:frame,end:frame++,conf},40);
    }
  }
  function pause() {
    v.signal=new WordEnd();
    v.signal.lastVoice=frame*40+80;
    frame+=16;
    v.signal.samples=frame*40*16;
    v.pause();
  }
  return {tr,v,events,say,pause};
}

test('Hūd und Al-Anʿām zeigen nur gemeinsame vollständige Wörter, ohne vorzeitig zu werten',()=>{
  for (const [s,a,other] of [[11,6,id(6,38)],[6,38,id(11,6)]]) {
    const {tr,say}=previewRun(other);
    const words=phones(s,a);
    const arabic=ref.ayahs.find(x=>x.s===s&&x.a===a).w;
    say(words[0]+'|'+words[1]);
    assert.equal(tr.preview,null);
    say('|');
    assert.equal(tr.preview,arabic.slice(0,2).join(' '));
    say(words.slice(2,6).join('|'));
    assert.equal(tr.preview,arabic.slice(0,5).join(' '));
    assert.equal(tr.current,null);
    assert.equal(tr.marks.size,0);
    assert.equal(JSON.stringify(tr.summary()).includes(tr.preview),false);
    say('|');
    assert.equal(tr.preview,null);
    assert.equal(tr.current,ix.wordOf(s,a,6));
    assert.equal(tr.issues.size,0);
    assert.equal(tr.marks.size,6);
  }
});

test('Keine Vorschau ohne zweiten Lautbeleg, bei schwachem Wort oder gezieltem Start',()=>{
  for(const [proof,conf,focused] of [[false,.95,false],[true,.42,false],[true,.95,true]]){
    const {events,say}=previewRun(id(11,6),focused);
    say(phones(11,6).slice(0,2).join('|')+'|',proof,conf);
    assert.ok(!events.some(e=>e.type==='preview'));
  }
});

test('Neue Suche und verlorener Anschluss entfernen den ungewerteten Text',()=>{
  for(const reason of ['reset','lost','new']){
    const {tr,say}=previewRun(id(11,6));
    say(phones(11,6).slice(0,2).join('|')+'|');
    assert.ok(tr.preview);
    if(reason==='reset') tr.searchAgain();
    else tr.accept({event:{type:'signal',state:reason},runId:reason==='new'?2:1});
    assert.equal(tr.preview,null);
    assert.equal(tr.marks.size,0);
  }
});

test('Ein schwächerer Schlusslaut muss gewinnen und zählt nur in der Vorschau',()=>{
  const evidence=new AcousticEvidence(['','|','م','i','ں'].map(char=>({char})));
  evidence.peaks.push({p:'م',ms:0},{p:'i',ms:40});
  const frame=(startFrame,silence)=>evidence.add({
    inter1:Float32Array.of(Math.log(silence),-10,-10,-10,Math.log(.48)),startFrame,nFrames:1,vocab:5,
  },40,true);
  frame(2,.52);
  assert.equal(evidence.previewEnding('مiں',0,80),false);
  frame(3,.4);
  assert.equal(evidence.previewEnding('مiں',0,120),true);
  assert.equal(evidence.previewEnding('مiں',0,500),false);
  assert.equal(evidence.sequence('مiں',0,120),false);
  assert.equal(evidence.heard('ں',0,120),false);
});

test('Unsicheres Folgewort lässt bisherige Vorschau und Wertung unverändert',()=>{
  const {tr,say}=previewRun(id(11,6));
  const words=phones(11,6);
  say(words.slice(0,2).join('|')+'|');
  const previous=tr.preview;
  assert.ok(previous);
  say(words[2]+'|',false);
  assert.equal(tr.preview,previous);
  assert.equal(tr.marks.size,0);
});

test('Fehlender Schlusslaut des zweiten Wortes lässt nur das belegte erste Wort sichtbar',()=>{
  for (const [proof,conf] of [[false,.95],[true,.48]]) {
    const {tr,say}=previewRun(id(11,6));
    const [a,b]=phones(11,6);
    say(a+'|'+b.slice(0,-1));
    say(b.at(-1)+'|',proof,conf);
    assert.equal(tr.preview,book.at(book.index(id(11,6))).arabic);
    assert.equal(tr.marks.size,0);
    assert.equal(tr.current,null);
  }
});

test('Bei abweichender Schreibweise trotz gleicher Lautfolge erscheint keine Vorschau',()=>{
  const row=ref.ayahs.find(x=>x.s===11 && x.a===6);
  const local=createWordBook({ayahs:[row,{...row,s:1,w:['X',...row.w.slice(1)]}]});
  assert.equal(local.sharedReading(phones(11,6).slice(0,2).map(text=>({text}))),null);
});

test('Später Lautbeleg trennt beim Atemholen den gemeinsamen Teil vom nächsten Wort',()=>{
  for (const [s,a] of [[11,6],[6,38]]) {
    const {tr,v,say,pause}=previewRun(id(6,38));
    const words=phones(s,a);
    say(words.slice(0,4).join('|')+'|');
    const fifth=words[4].slice(0,-1);
    say(fifth.slice(0,-1));
    say(fifth.at(-1),false);
    pause();
    assert.equal(tr.current,null);
    assert.equal(v.buffer.length,4);
    v.evidence.peaks.push({p:fifth.at(-1),ms:v.signal.lastVoice-80});
    v.checkEnd();
    assert.equal(v.buffer.length,5);
    assert.equal(tr.marks.size,0);
    say(words[5]+'|');
    assert.equal(tr.current,ix.wordOf(s,a,6));
    assert.equal(tr.marks.size,6);
    assert.equal(tr.issues.size,0);
  }
});

test('Abbruch am entscheidenden Laut bleibt ohne Wertung, auch bei späterer Sprache',()=>{
  const {tr,v,say,pause}=previewRun(id(11,6));
  const words=phones(11,6);
  say(words.slice(0,5).join('|')+'|'+words[5].slice(0,-1));
  say(words[5].at(-1),false);
  pause();
  v.evidence.peaks.push({p:words[5].at(-1),ms:v.signal.lastVoice+40});
  v.checkEnd();
  v.finish();
  assert.equal(tr.current,null);
  assert.equal(tr.marks.size,0);
  assert.equal(tr.issues.size,0);
});

test('Neuanlauf ab Wort eins oder mitten im gemeinsamen Teil zählt jedes Wort genau einmal',()=>{
  for (const [s,a,n] of [[11,6,5],[6,38,5],[62,1,8]]) {
    for(const start of [0,2]) {
      const {tr,say,pause,events}=previewRun(id(s,a));
      const words=phones(s,a);
      say(words.slice(0,n).join('|')+'|');
      pause();
      say(words.slice(start,n).join('|')+'|');
      assert.equal(tr.marks.size,0,s+':'+a+' ab '+(start+1));
      say(words[n]+'|');
      assert.deepEqual(events.filter(e=>e.type==='word').map(e=>e.word),
        Array.from({length:n+1},(_,i)=>id(s,a,i+1)));
      assert.equal(tr.issues.size,0);
    }
  }
});

test('Reguläre Wortwiederholungen bleiben auch nach einer Pause im Text',()=>{
  for(const [s,a,n] of [[2,136,6],[4,108,4],[4,137,6]]) {
    const {v}=previewRun(id(s,a));
    v.buffer=phones(s,a).slice(0,n+2).map((text,j)=>({text,startMs:j*100,boundary:true,lowest:.95}));
    v.searchBreak=(n-1)*100;
    assert.equal(book.hasReading(v.buffer),true);
    v.foldRestart();
    assert.equal(v.buffer.length,n+2);
  }
});
