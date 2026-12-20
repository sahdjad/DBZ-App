import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildQuranIndex } from '../recitation/quranIndex.js';
import { comparisons, verseWords } from '../recitation/similarAyat.js';
import { createWordBook, WordVerifier } from '../asr/wordVerifier.js';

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
