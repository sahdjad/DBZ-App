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

test('Ein vom Modell ergänzter Schlusslaut ohne Ausklang zählt weder bei Pause noch bei Stopp', async()=>{
  const text=ref.ayahs.find(x=>x.s===2 && x.a===102).waqf[6][0];
  const samples=ms=>new Float32Array(ms*16).fill(.05);
  for(const [tail,pause,expected] of [[100,true,0],[140,true,0],[160,false,0],[200,false,0],[240,true,1],[340,false,1]]){
    const events=[],cells=[];
    const result=verifiedTake({
      evidence:()=>cells,
      async pushAudio(){ return []; },
      async end(){ return []; }
    },book,e=>events.push(e),id(102,7));
    cells.push({frameMs:40,phonemes:[...text].map((p,j)=>({p,start:j,end:j,conf:.99}))});
    await result.pushAudio(samples((text.length-1)*40+tail));
    if(pause) await result.pushAudio(new Float32Array(400*16));
    if(pause && !expected) assert.ok(events.some(e=>e.reason==='ending'));
    await result.end();
    assert.equal(events.filter(e=>e.type==='word').length,expected);
    assert.ok(!events.some(e=>e.state==='confirmed'));
  }
});

test('Beim neuen Anlauf nach einem abgebrochenen Wort bleibt der Zähler bis zum Wortende stehen',async()=>{
  const text=ref.ayahs.find(x=>x.s===2 && x.a===102).waqf[6][0];
  const events=[],cells=[];
  const take=verifiedTake({evidence:()=>cells,async pushAudio(){return [];},async end(){return [];}},
    book,e=>events.push(e),id(102,7));
  const say=async(start,tail)=>{
    cells.push({frameMs:40,phonemes:[...text].map((p,j)=>({p,start:start+j,end:start+j}))});
    await take.pushAudio(new Float32Array(16*((text.length-1)*40+tail)).fill(.04));
    await take.pushAudio(new Float32Array(16*400));
  };
  await say(0,120);
  assert.deepEqual(events.map(e=>e.state),['suspected']);
  await say(text.length+12,240);
  await take.end();
  assert.deepEqual(events.map(e=>e.state||e.type),['suspected','resolved','word']);
  assert.deepEqual(events.at(-1).word,id(102,7));
});

test('Zwei Auslassungen brauchen eine eindeutige Fortsetzung und erhalten getrennte Positionen',()=>{
  const {tr,read}=setup(102);
  read(102,1,6);
  read(102,9,10);
  assert.equal(tr.current,at(102,6));
  read(102,11,11);
  assert.deepEqual(tr.summary().wordIssues,[7,8].map(w=>({word:'2:102:'+w,kind:'omitted_word'})));
  assert.equal(tr.current,at(102,11));
});

test('Zusätzlicher Lautprüfer annotiert nur die erkannte Stelle und lässt einen neuen Versuch zu',()=>{
  const {v,tr,read}=setup(102);
  read(102,1,7);
  const event={type:'checker',state:'confirmed',errorClass:'consonant_qaf_kaf',location:id(102,7),confidence:.96,timeMs:v.clock,occurrence:1};
  v.events([{...event,location:id(138,10)},{...event,state:'uncertain'},{...event,confidence:.6},{...event,errorClass:'ghunna'}]);
  assert.equal(tr.approximate.size,0);
  v.events([event]);
  assert.equal(tr.current,at(102,7));
  assert.deepEqual(tr.summary().approximateWords,['2:102:7']);
  assert.deepEqual(tr.summary().wordIssues,[]);
  read(102,7,8);
  v.events([event]);
  assert.equal(tr.approximate.size,0);
  assert.equal(tr.counts().memory,8);
});

test('Bei einer schwachen Konsonantenverwechslung an einer Stelle bleibt die Wertung offen',()=>{
  for (const confidence of [.3,.97]) {
    const {v,tr,read,lock}=setup(102);
    read(102,1,8);
    lock(102,9,1);
    const changed=phones(102,9).replace('ف','س');
    assert.notEqual(changed,phones(102,9));
    for (const p of changed+'|') v.phone({p,conf:p==='س'?confidence:1,end:v.clock/40},40);
    assert.equal(tr.current,at(102,8));
    assert.equal(tr.checking.g,at(102,9));
    read(102,10,11);
    assert.equal(tr.marks.get(at(102,9)),confidence<.5?undefined:'missed');
    assert.equal(tr.approximate.has(at(102,9)),confidence<.5);
    assert.equal(tr.current,at(102,11));
  }
});

test('Zweite Lautspur ergänzt einen verschmolzenen Konsonanten nur mit vollständigem Beleg',()=>{
  const text=phones(102,11);
  const fragment=text.replace('ن','');
  assert.notEqual(fragment,text);
  for(const full of [true,false]){
    const {v,tr,say}=setup(102,11);
    const vocab=ref.inventory.vocab;
    const seq=full?text:fragment;
    const inter1=new Float32Array(seq.length*vocab.length).fill(-20);
    [...seq].forEach((p,k)=>{inter1[vocab.length*k+vocab.findIndex(x=>x.char===p)]=-.02;});
    v.evidence.add({vocab:vocab.length,inter1,nFrames:seq.length,startFrame:0},40);
    say(fragment);
    assert.equal(tr.current,full?at(102,11):null);
  }
});

test('Ähnliches Folgewort während einer Selbstkorrektur löst keine doppelte Auslassung aus',()=>{
  const {tr,read}=setup(102);
  read(102,1,6);
  read(102,9,9);
  read(102,7,10);
  assert.equal(tr.current,at(102,10));
  assert.equal(tr.counts().memory,10);
  assert.equal(tr.issues.size,0);
});

test('Ein später Zusatzhinweis gilt nur bei derselben Lautfolge und ergibt keine Lücke',()=>{
  for(const [observed,expected] of [[phones(138,10),true],['unpassend',false]]){
    const {tr,v,read}=setup(136,29);
    read(136,29,30);
    read(138,10,10);
    read(136,31,31);
    assert.equal(tr.approximate.size,0);
    v.events([{type:'checker',state:'uncertain',location:id(136,31),timeMs:v.clock,
      errorClass:'added_word',observed}]);
    assert.equal(tr.approximate.has(at(136,31)),expected);
    assert.equal(tr.counts().missed,0);
    assert.equal(tr.issues.size,0);
  }
});

test('2:102 – deutlicher Austausch vor einer Pause zeigt sofort Wort 12 und erlaubt Korrektur',()=>{
  for (const action of ['stop','continue','correct','rewind']) {
    const {v,tr,read,say}=setup(102);
    read(102,1,11);
    say('ظAلiمIن',false);
    v.pause();
    assert.equal(tr.current,at(102,11));
    assert.equal(tr.checking?.reason,'different');
    assert.equal(tr.checking.g,at(102,12));
    assert.equal(tr.marks.has(at(102,12)),false);
    assert.equal(tr.issues.size,0);
    if (action==='continue') read(102,13,15);
    if (action==='correct') read(102,12,15);
    if (action==='rewind') read(102,10,15);
    v.finish();
    assert.equal(tr.checking,undefined);
    assert.deepEqual(tr.summary().wordIssues,['stop','continue'].includes(action)
      ? [{word:'2:102:12',kind:'wrong_word'}] : []);
    if (action!=='stop') assert.equal(tr.current,at(102,15));
  }
});

test('Verschmolzenes Wortende und abweichendes Wort bleiben an der richtigen Position',()=>{
  const {v,tr,read,say}=setup(102);
  read(102,1,10);
  say(phones(102,11).slice(0,-1)+'ظلiمIن',false);
  v.pause();
  assert.equal(tr.checking?.g,at(102,12));
  assert.equal(tr.current,at(102,11));
  read(102,11,14);
  assert.equal(tr.current,at(102,14));
  assert.equal(tr.issues.size,0);
});

test('Erneuter Einstieg bleibt ohne Fehler, schwache Signale zählen nicht als klares Fremdwort',()=>{
  const {v,tr,read}=setup(102);
  read(102,1,11);
  read(102,7,10);
  assert.equal(tr.checking,undefined);
  assert.equal(tr.current,at(102,10));
  for (const p of 'ظAلiمIن|') v.phone({p,conf:.35,end:v.clock/40},40);
  assert.notEqual(tr.checking?.reason,'different');
});

test('Pausierter Fehlversuch bleibt getrennt von der direkten Korrektur',()=>{
  const {v,tr,read,lock}=setup(102);
  read(102,1,11);
  lock(102,11,1);
  for (const p of 'AلiمIن') v.phone({p,conf:.4,end:v.clock/40},40);
  v.pause();
  assert.equal(tr.checking?.reason,'mismatch');
  assert.equal(tr.issues.size,0);
  read(102,12,13);
  assert.equal(tr.current,at(102,13));
  assert.equal(tr.issues.size,0);
  assert.equal(tr.checking,undefined);
});

test('Doppelt erkannter Konsonant (Decoder-Artefakt) ergibt keinen roten Wortfehler, nur einen unsicheren Hinweis',()=>{
  // Messung 19.12.: In 2:137 hörte das Modell الله einmal als „لAههu“ (ه doppelt),
  // die Folgewörter passten – bisher rot als falsches Wort markiert.
  const {tr,read,say,v}=setup(137);
  read(137,1,15);
  say('لAههu');
  read(137,17,19);
  v.finish();
  assert.deepEqual(tr.summary().wordIssues,[]);
  assert.equal(tr.marks.has(at(137,19)),true);
  assert.equal(tr.approximate.has(at(137,16)),true);
});

test('Ein echtes fremdes Wort an derselben Stelle bleibt ein Wortfehler',()=>{
  const {tr,read,say,v}=setup(137);
  read(137,1,15);
  say('كiتAبu');
  read(137,17,19);
  v.finish();
  assert.deepEqual(tr.summary().wordIssues,[{word:'2:137:16',kind:'wrong_word'}]);
});

test('Artikel am Ayah-Anfang ohne Hamzat al-Waṣl (über das Ayah-Ende weitergelesen) zählt normal',()=>{
  // Messung 19.12.: In 1:3 kam ٱلرَّحْمَٰن als „رaحمAنi“ ohne „ءa“ – bisher rot.
  const {tr,read,say,v}=setup(2);
  read(2,1,ref.ayahs.find(x=>x.s===2 && x.a===2).p.split('|').length);
  assert.equal(phones(3,1),'ءaلaذIنa');
  say('لaذIنa');
  read(3,2,4);
  v.finish();
  assert.deepEqual(tr.summary().wordIssues,[]);
  assert.equal(tr.marks.has(at(3,1)),true);
});

test('Hamzat al-Qaṭʿ am Ayah-Anfang (أُولَٰئِكَ, إِنَّ) bleibt Pflicht',()=>{
  for (const ayah of [5,6]) {
    const {tr,say,read,v}=setup(ayah);
    say(phones(ayah,1).slice(2));
    read(ayah,2,4);
    v.finish();
    assert.equal(tr.marks.has(at(ayah,1)),false,`2:${ayah}:1 darf ohne Hamza nicht als gelesen zählen`);
  }
});

test('Hūd → Al-Baqarah auch bei stehen gebliebenem Sucher, gezielte Übung bleibt gebunden',()=>{
  const anchor={surah:11,ayah:6,word:11};
  for (const free of [false,true]) {
    const out=[];
    const v=new WordVerifier(book,e=>out.push(e),anchor,null,free);
    let frame=0;
    for(let w=1;w<=6;w++){
      for (const p of phones(102,w)+'|') v.phone({p,conf:.95,end:frame++},40);
      if (w<5) assert.equal(out.filter(e=>e.type==='word').length,0);
    }
    const words=out.filter(e=>e.type==='word');
    assert.equal(words.length,free?6:0);
    if(free) assert.deepEqual(words.at(-1).word,id(102,6));
    assert.equal(out.some(e=>e.state==='confirmed'),false);
  }
});

test('Identische vier Wörter in mehreren Suren reichen trotz Suchtreffer nicht für einen Sprung',()=>{
  const {v,tr,read,say}=setup(102);
  read(102,1,6);
  const a=ref.ayahs.find(x=>x.s===26 && x.a===9);
  const first=a.p.split('|').slice(0,4);
  assert.equal(first.length,4);
  assert.equal(book.uniqueStart(first.map(text=>({text}))),null);
  v.events([{type:'position',state:'locked',observed:[{word:{surah:26,ayah:9,word:4},confidence:.99,per:0}]}]);
  for(const text of first) say(text);
  assert.equal(tr.current,at(102,6));
});

test('Freier Einstieg mitten in 2:102 wartet auf zwei eindeutige ganze Wörter',()=>{
  for (const [ayah,first,unique] of [[102,5,true],[136,2,false]]) {
    const out=[];
    const v=new WordVerifier(book,e=>{if(e.type==='word') out.push(e.word.word);});
    v.events([{type:'position',state:'ambiguous',observed:[{
      word:id(ayah,first+1),span:{start:id(ayah,first)},confidence:.63,per:0}]}]);
    let frame=0;
    for(const p of phones(ayah,first)+'|'+phones(ayah,first+1)) v.phone({p,conf:.9,end:frame++},40);
    assert.deepEqual(out,[]);
    v.phone({p:'|',conf:.9,end:frame++},40);
    assert.deepEqual(out,unique?[first,first+1]:[]);
  }
});

test('62:2 eindeutiger Beginn bei stockender Suche, 62:1 bleibt bei gemeinsamem Anfang offen',()=>{
  for (const ayah of [1,2,5]) {
    const tr=new LiveTracker(ix);
    const v=new WordVerifier(book,event=>tr.accept({event,runId:1,reading:false}));
    const start={surah:62,ayah,word:1};
    const words=ref.ayahs.find(x=>x.s===62 && x.a===ayah).p.split('|');
    let frame=0;
    for(const word of words.slice(0,3)) {
      for(const p of word+'|') v.phone({p,conf:.9,end:frame++},40);
    }
    assert.equal(tr.current,null);
    v.events([{type:'position',state:'ambiguous',observed:[{
      word:{...start,word:3},span:{start},confidence:.05,per:.28}]}]);
    assert.equal(tr.current,ayah===1 ? null : ix.wordOf(62,ayah,3));
    assert.equal(tr.showsAyah(ix.wordOf(62,1)),ayah!==1);
  }
});

test('62:2 fehlender Gleitlaut und doppelt erkanntes Folgewort bleiben unsicher',()=>{
  const tr=new LiveTracker(ix);
  const start={surah:62,ayah:2,word:1};
  const v=new WordVerifier(book,event=>tr.accept({event,runId:1,reading:false}),start);
  const words=ref.ayahs.find(x=>x.s===62 && x.a===2).p.split('|');
  let frame=0;
  for(const word of [...words.slice(0,4),words[4].replace('iيI','iI'),words[5],words[5],words[6]]) {
    for(const p of word+'|') v.phone({p,conf:.9,end:frame++},40);
  }
  assert.deepEqual(tr.summary().approximateWords,['62:2:5']);
  assert.deepEqual(tr.summary().wordIssues,[]);
  assert.equal(tr.current,ix.wordOf(62,2,7));
});

test('Wortvergleich zeigt eine eindeutige Lesung erst nach Anschluss und bleibt lokal',()=>{
  const {tr,read}=setup(136,24);
  read(136,24,30);
  read(138,10,10);
  assert.equal(tr.issues.size,0);
  read(137,1,3);
  const issue=tr.issues.get(at(136,31));
  assert.equal(issue.expected,ref.ayahs.find(x=>x.s===2&&x.a===136).w[30]);
  assert.equal(issue.candidate,'عَـٰبِدُونَ');
  assert.equal(JSON.stringify(tr.summary()).includes(issue.candidate),false);
  assert.equal(JSON.stringify(tr.summary()).includes(issue.expected),false);
});

test('Keine Lesung aus mehrdeutiger Pausenform oder abgeschnittener Lautfolge',()=>{
  const sample=createWordBook({ayahs:[{s:1,a:1,w:['كِتَابٌ','كِتَابٍ'],p:'كiتAبuن|كiتAبiن',
    waqf:[['كiتAب'],['كiتAب']],iso:[[],[]]}]});
  assert.equal(sample.exactReading('كiتAب'),undefined);
  assert.equal(sample.exactReading('كiتAبuن'),'كِتَابٌ');
  assert.equal(book.exactReading('AلiمIن'),undefined);
});

test('2:102 – kein geratenes Ersatzwort nach Auslassung oder sofortiger Korrektur',()=>{
  for (const action of ['omit','correct','unknown']) {
    const {tr,read,say,v}=setup(102);
    read(102,1,11);
    if (action!=='omit') say('AلiمIن');
    if (action==='correct') read(102,12,12);
    read(102,13,16);
    v.finish();
    const issue=tr.issues.get(at(102,12));
    if (action==='correct') assert.equal(issue,undefined);
    else {
      assert.ok(issue.expected);
      assert.equal(issue.candidate,undefined);
      assert.equal(issue.kind,action==='omit'?'omitted_word':'wrong_word');
    }
  }
});

test('2:120 – eindeutiges Anfangspaar reagiert auf die zweite Grenze im selben Block',()=>{
  const words=[];
  const v=new WordVerifier(book,e=>{if(e.type==='word')words.push(e.word.word);});
  let frame=0;
  const say=s=>{for(const p of s) v.phone({p,start:frame,end:frame++,conf:.95},40);};
  say(phones(120,1)+'|');
  v.events([{type:'position',state:'ambiguous',observed:[{
    word:id(120,2),span:{start:id(120,1)},confidence:.8,per:0}]}]);
  say(phones(120,2));
  assert.deepEqual(words,[]);
  say('|');
  assert.deepEqual(words,[1,2]);
});

test('2:120 – die frühe Spur muss das fehlende Ende vor der Wortgrenze vollständig belegen',()=>{
  for (const w of [7,9]) for (const mode of ['full','cut','late','open']) {
    const {v,tr,read,say,lock}=setup(120);
    read(120,1,w-1);
    const text=phones(120,w);
    const base=v.clock;
    lock(120,w,1);
    v.evidence.peaks=[...text].map((p,j)=>({p,ms:base+40*j}));
    if(mode==='cut') v.evidence.peaks.pop();
    if(mode==='late') v.evidence.peaks.at(-1).ms+=600;
    say(text.slice(0,-1),mode!=='open');
    assert.equal(tr.current,at(120,mode==='full'?w:w-1));
  }
});

test('2:120 – doppelte Anlautsilbe nur mit Lautbeleg wiederherstellen',()=>{
  const text=phones(120,8);
  for(const full of [true,false]){
    const {v,tr,say}=setup(120,8);
    const decoded=text.slice(2);
    v.evidence.peaks=[...(full?text:decoded)].map((p,j)=>({p,ms:j*25}));
    say(decoded);
    assert.equal(tr.current,full?at(120,8):null);
  }
});

test('2:120 – nach überlagerter Auslassung nur das belegte Folgewort zählen',()=>{
  const {v,tr,read,say}=setup(120,6);
  read(120,6,6);
  const next=phones(120,8);
  v.evidence.peaks=[...next].map((p,j)=>({p,ms:v.clock+j*40}));
  say(phones(120,7)+next.slice(-4));
  read(120,9,10);
  assert.equal(tr.marks.has(at(120,7)),false);
  assert.deepEqual(tr.summary().approximateWords,['2:120:7']);
  assert.equal(tr.counts().memory,4);
  assert.equal(tr.current,at(120,10));
});

test('2:120 – verspätetes Wortende nur im ursprünglichen Sprachfenster prüfen',()=>{
  for (const mode of ['late','outside','retry']) {
    const start=id(120,31), events=[];
    const v=new WordVerifier(book,e=>events.push(e),start,{complete:()=>false,lastVoice:340,pauseMs:340});
    const text=phones(120,31);
    for(const [j,p] of [...text].entries()) v.phone({p,start:j,end:j,conf:.99},40);
    v.pause();
    assert.ok(!events.some(e=>e.type==='word'));
    if(mode==='retry') v.phone({p:'ن',start:18,end:18,conf:.99},40);
    v.evidence.peaks=[...text].map((p,j)=>({p,ms:j*40}));
    v.evidence.peaks.at(-1).ms=mode==='outside'?380:320;
    v.checkEnd();
    v.checkEnd();
    assert.equal(events.filter(e=>e.type==='word').length,mode==='late'?1:0);
  }
});

test('2:136 – zwei Fragmente vor dem Wiederholen und eine fehlende Grenze verschlucken Wort 28 nicht',()=>{
  const {tr,read,say,v}=setup(136,24);
  read(136,24,27);
  say(phones(136,28).slice(0,-1));
  say('ل');
  read(136,25,26);
  say(phones(136,27)+phones(136,28));
  assert.equal(tr.current,at(136,28));
  read(136,29,31);
  v.finish();
  assert.equal(tr.counts().memory,8);
  assert.deepEqual(tr.summary().approximateWords,[]);
  assert.deepEqual(tr.summary().wordIssues,[]);
});

test('2:120 – frühes Auffinden trotz unklarer Position braucht zwei vollständige akustische Belege',()=>{
  for (const full of [true,false]) {
    const words=[];
    const v=new WordVerifier(book,e=>{if(e.type==='word')words.push(e.word);});
    let frame=0;
    const say=s=>{for(const p of s) v.phone({p,start:frame,end:frame++,conf:.95},40);};
    const pair=phones(120,1)+phones(120,2);
    v.evidence.peaks=[...pair].map((p,j)=>({p,ms:j*40}));
    if (!full) v.evidence.peaks.pop();
    say(phones(120,1)+'|');
    v.events([{type:'position',state:'ambiguous',observed:[{
      word:id(120,8),span:{start:id(120,8)},confidence:.5,per:0}]}]);
    say(phones(120,2));
    assert.deepEqual(words,[]);
    say('|');
    assert.deepEqual(words,full?[id(120,1),id(120,2)]:[]);
  }
});

test('2:120 – überlagerte Lücke erst bei passendem Prüfbefund und zwei Folgewörtern bestätigen',()=>{
  for (const confidence of [.95,.75]) {
    const {v,tr,read,say}=setup(120,6);
    read(120,6,6);
    const next=phones(120,8);
    v.evidence.peaks=[...next].map((p,j)=>({p,ms:v.clock+j*40}));
    say(phones(120,7)+next.slice(-4));
    assert.equal(tr.checking.reason,'omitted');
    v.events([{type:'checker',location:id(120,8),errorClass:'wrong_word',state:'confirmed',
      expected:next,observed:next.slice(-4),timeMs:v.clock,confidence}]);
    read(120,9,9);
    assert.deepEqual(tr.summary().wordIssues,[]);
    read(120,10,10);
    assert.equal(tr.counts().memory,4);
    assert.deepEqual(tr.summary().wordIssues,confidence>.9?[{word:'2:120:7',kind:'omitted_word'}]:[]);
    assert.deepEqual(tr.summary().approximateWords,confidence>.9?[]:['2:120:7']);
  }
});

test('2:102 – nur bei passender Bestätigung reicht ein Folgewort für den Wortfehler',()=>{
  for(const confidence of [.98,.7]){
    const {v,tr,say,read}=setup(102);
    read(102,1,11);
    const observed='ظAلiمIن';
    say(observed);
    v.events([{type:'checker',location:id(102,12),errorClass:'wrong_word',state:'confirmed',
      observed,timeMs:v.clock,confidence}]);
    read(102,13,13);
    const issue=[{word:'2:102:12',kind:'wrong_word'}];
    assert.deepEqual(tr.summary().wordIssues,confidence>.9?issue:[]);
    read(102,14,14);
    assert.deepEqual(tr.summary().wordIssues,issue);
  }
});

test('2:102 – ein wiederholtes Wort bleibt trotz Prüfermeldung ohne Zusatzfehler',()=>{
  const {v,tr,say,read}=setup(102);
  read(102,1,7);
  const observed=phones(102,5);
  say(observed);
  v.events([{type:'checker',location:id(102,8),errorClass:'added_word',state:'confirmed',
    observed,timeMs:v.clock,confidence:.99}]);
  read(102,8,9);
  assert.equal(tr.current,at(102,9));
  assert.deepEqual(tr.summary().wordIssues,[]);
});

test('62:2 – ohne Suchposition nur bei drei eindeutigen ganzen Wörtern aus beiden Lautspuren starten',()=>{
  for (const [ayah,full] of [[1,true],[2,false],[2,true]]) {
    const out=[];
    const v=new WordVerifier(book,e=>{if(e.type==='word')out.push(e.word);});
    const words=ref.ayahs.find(x=>x.s===62 && x.a===ayah).p.split('|').slice(0,3);
    let frame=0;
    for(const text of words) {
      for(const p of text) {
        if (full || frame>1) v.evidence.peaks.push({p,ms:frame*40});
        v.phone({p,start:frame,end:frame++,conf:.95},40);
      }
      assert.equal(out.length,0);
      v.phone({p:'|',start:frame,end:frame++,conf:.9},40);
    }
    assert.equal(out.length,ayah===2 && full ? 3 : 0);
  }
});

test('Surenwechsel nach drei Wörtern nur mit passender Position und zweiter Lautspur im freien Modus',()=>{
  for(const [free,lock,full] of [[true,true,true],[true,false,true],[true,true,false],[false,true,true]]) {
    const out=[];
    const v=new WordVerifier(book,e=>{if(e.type==='word')out.push(e.word);},{surah:11,ayah:6,word:11},null,free);
    if (lock) v.events([{type:'position',state:'locked',observed:[{
      word:id(120,3),span:{start:id(120,1)},confidence:.99,per:0}]}]);
    let frame=0;
    for(let w=1;w<=3;w++) {
      for(const p of phones(120,w)+'|'){
        if (full && p!=='|') v.evidence.peaks.push({p,ms:frame*40});
        v.phone({p,start:frame,end:frame++,conf:.95},40);
      }
    }
    assert.equal(out.length,free && lock && full ? 3 : 0);
  }
});

test('Rücksprung in den gerade gelesenen vorherigen Vers bleibt ohne Fehler und Doppelzählung',()=>{
  const {tr,read}=setup(136,24);
  read(136,24,31);
  read(137,1,3);
  assert.equal(tr.current,at(137,3));
  read(136,26,27);
  // Dasselbe Wortpaar kommt auch in 3:84 vor.
  assert.equal(tr.current,at(137,3));
  read(136,28,28);
  assert.equal(tr.current,at(136,28));
  read(136,29,31);
  read(137,1,4);
  assert.equal(tr.current,at(137,4));
  assert.equal(tr.counts().memory,12);
  assert.deepEqual(tr.summary().wordIssues,[]);
});

test('2:136 – identisches Wortpaar erst durch die Fortsetzung als Auslassung oder Wiederholung werten',()=>{
  for (const [missing,earlier] of [[6,4],[18,15]]) {
    for (const repeat of [true,false]) {
      const {tr,read,v}=setup(136);
      read(136,1,missing-1);
      const start=repeat?earlier:missing+1;
      read(136,start,start+1);
      assert.equal(tr.current,at(136,missing-1));
      assert.equal(tr.issues.size,0);
      read(136,start+2,missing+4);
      v.finish();
      assert.equal(tr.current,at(136,missing+4));
      assert.deepEqual(tr.summary().wordIssues,repeat?[]:[{word:'2:136:'+missing,kind:'omitted_word'}]);
      assert.equal(tr.counts().memory,missing+4-Number(!repeat));
    }
  }
});

test('2:102 und 2:120 – wiederkehrende Wörter nach zwei oder drei Auslassungen behalten ihre Position',()=>{
  for(const [a,i] of [[102,8],[102,15],[120,24]]) {
    for (const count of [2,3]) {
      const {tr,read,v}=setup(a);
      read(a,1,i-1);
      read(a,i+count,i+count+3);
      v.finish();
      assert.deepEqual(tr.summary().wordIssues,Array.from({length:count},(_,j)=>({
        word:'2:'+a+':'+(i+j),kind:'omitted_word',
      })));
      assert.equal(tr.current,at(a,i+count+3));
    }
  }
});

function prove(v,text,start=v.clock) {
  for (const [n,p] of [...text].entries()) v.evidence.peaks.push({p,ms:start+n*40});
}

test('2:120 – zusammenhängende Wörter trennen, ohne das richtige Wort davor rot zu markieren',()=>{
  for (const i of [9,11]) {
    const {v,tr,read,say}=setup(120);
    const first=phones(120,i);
    const wrong=phones(102,10);
    read(120,1,i-1);
    prove(v,first+wrong);
    say((i===9?first.slice(0,-1):first)+wrong);
    assert.equal(tr.current,at(120,i));
    assert.equal(tr.checking?.g,at(120,i+1));
    read(120,i+2,i+3);
    v.finish();
    assert.deepEqual(tr.summary().wordIssues,[{word:'2:120:'+(i+1),kind:'wrong_word'}]);
  }
});

test('Verschmolzene kurze Wörter brauchen beide Lautbelege in der richtigen Reihenfolge',()=>{
  const first=phones(120,11);
  const wrong=phones(102,10);
  for (const evidence of [first,wrong,wrong+first]) {
    const {v,tr,read,say}=setup(120);
    read(120,1,10);
    prove(v,evidence);
    say(first+wrong);
    assert.equal(tr.current,at(120,10));
  }
});

test('Nach einer Atempause und Selbstkorrektur bleibt kein später Zusatzwortfehler',()=>{
  const {v,tr,read,say}=setup(102);
  read(102,1,11);
  const observed='ظAلiمIن';
  say(observed,false);
  const timeMs=v.clock;
  v.signal={pauseMs:400,complete:()=>true};
  v.pause();
  read(102,12,12);
  v.events([{type:'checker',state:'confirmed',location:id(102,12),timeMs,observed,errorClass:'added_word'}]);
  read(102,13,14);
  assert.equal(tr.issues.size,0);
  assert.equal(tr.counts().memory,14);
});

test('2:102 – Korrektur mit verdoppeltem Laut braucht unabhängigen Beleg und den nächsten Treffer',()=>{
  const {v,tr,read,say}=setup(102);
  read(102,1,11);
  say('ظAلiمIن');
  const actual=phones(102,12);
  prove(v,actual);
  say(actual.replace('ي','يي'));
  assert.equal(tr.current,at(102,11));
  read(102,13,13);
  assert.equal(tr.issues.size,0);
  assert.equal(tr.counts().memory,13);
  assert.equal(tr.checking,undefined);
});

test('2:102 – ein Lautrest neben Sulaymān darf nur belegte Auslassungen markieren',()=>{
  for(const both of [true,false]){
    const {v,tr,read,say}=setup(102);
    read(102,1,7);
    const expected=(both?phones(102,8):'')+phones(102,9);
    const spoken='وa'+phones(102,10);
    prove(v,spoken);
    say(spoken);
    v.events([{type:'checker',state:'suspected',location:id(102,both?8:9),timeMs:v.clock,
      confidence:.86,errorClass:'omitted_word',expected}]);
    read(102,11,12);
    assert.deepEqual(tr.summary().wordIssues,(both?[8,9]:[9]).map(n=>({word:'2:102:'+n,kind:'omitted_word'})));
    assert.deepEqual(tr.summary().approximateWords,both?[]:['2:102:8']);
    assert.equal(tr.current,at(102,12));
  }
});

test('2:120 – kurzer Ausfall vor Hudā braucht lückenlose Zeit und eine unabhängige Lautfolge',()=>{
  for (const mode of ['clear','consonant','pause','missing']) {
    const {v,tr,read}=setup(120);
    read(120,1,10);
    const start=v.clock+(mode==='pause'?400:40);
    v.evidence.peaks=mode==='missing'?[]:[...phones(120,12)].map((p,j)=>({p,ms:start+80+j*40}));
    if (mode==='consonant') v.evidence.peaks.unshift({p:'ن',ms:start});
    let frame=start/40;
    for (const p of 'ءa'+phones(120,12)+'|'+phones(120,13)+'|'+phones(120,14)+'|')
      v.phone({p,start:frame,end:frame++,conf:frame<=start/40+2 ? .38 : .94},40);
    if (mode==='clear') {
      assert.deepEqual(tr.summary().wordIssues,[{word:'2:120:11',kind:'omitted_word'}]);
      assert.equal(tr.current,at(120,14));
    } else assert.equal(tr.issues.size,0,mode);
  }
});

test('2:102 – schwacher Laut in einem kurzen Wort bleibt offen, klare Abweichung bleibt rot',()=>{
  for (const [confidence,early,red] of [[.63,false,false],[.94,true,false],[.94,false,true]]) {
    const {v,tr,read}=setup(102);
    read(102,1,14);
    const word=phones(102,15);
    let frame=v.clock/40;
    if(early)v.evidence.peaks=[...word].map((p,j)=>({p,ms:(frame+j)*40}));
    for (const p of word.replace('س','ف')+'|')
      v.phone({p,start:frame,end:frame++,conf:p==='ف'?confidence:.98},40);
    for(const n of [16,17])for(const p of phones(102,n)+'|')v.phone({p,start:frame,end:frame++,conf:.95},40);
    assert.equal(tr.issues.has(at(102,15)),red);
    assert.equal(tr.approximate.has(at(102,15)),!red);
  }
});

test('2:136 – echte Pause und fehlende Lautspur verhindern das Zusammenkleben zweier Anläufe',()=>{
  for(const [delta,early,recover] of [[120,true,true],[650,true,false],[120,false,false]]){
    const text=phones(136,12), events=[];
    const v=new WordVerifier(book,e=>events.push(e),id(136,12),{complete:()=>false,pauseMs:340,lastVoice:180});
    let frame=0;
    for(const p of text.slice(0,5))v.phone({p,start:frame,end:frame++,conf:.97},40);
    v.pause();
    frame+=Math.floor(delta/40);
    if(early)v.evidence.peaks=[...text].map((p,j)=>({p,ms:j*40+(j>=5?delta:0)}));
    for(const p of text.slice(5)+'|')v.phone({p,start:frame,end:frame++,conf:.94},40);
    assert.equal(events.some(e=>e.type==='word'),recover);
  }
});

test('2:102 – bei dreifacher Lücke zwischen gleichen Wörtern nur eindeutige Stellen markieren',()=>{
  const {v,read,tr}=setup(102);
  read(102,1,7); read(102,11,12); v.finish();
  assert.deepEqual(tr.summary().wordIssues,[8,9].map(n=>({word:'2:102:'+n,kind:'omitted_word'})));
  assert.deepEqual(tr.summary().approximateWords,['2:102:10']);
  assert.equal(tr.current,at(102,12));
});

test('Mitten im Vers – 2:136, 2:285 und 3:84 trotz sicherer Positionsmeldung auseinanderhalten',()=>{
  const out=[];
  const v=new WordVerifier(book,e=>out.push(e));
  v.events([{type:'position',state:'locked',observed:[{
    word:id(285,17),span:{start:id(285,15)},confidence:1,per:0}]}]);
  let frame=0;
  const say=text=>{for(const p of text+'|') v.phone({p,start:frame,end:frame++,conf:.95},40);};
  for(let n=24;n<=26;n++)say(phones(136,n));
  assert.equal(out.some(e=>e.type==='word'||e.type==='checker'),false);
  for(let n=27;n<=31;n++) say(phones(136,n));
  for(let n=1;n<=4;n++) say(phones(137,n));
  assert.deepEqual(out.filter(e=>e.type==='word')[0]?.word,id(136,24));
  assert.equal(out.some(e=>e.type==='checker'),false);
});

test('Freie Suche nach Lesepause findet entfernte Ayah derselben Sure bei veralteter Position',()=>{
  for(const [free,pause] of [[true,960],[false,960],[true,0]]) {
    const {v,tr,read}=setup(120);
    v.free=free;
    read(120,1,5);
    let frame=(v.clock+pause)/40;
    for(let n=1;n<=5;n++){
      for (const p of phones(102,n)+'|') v.phone({p,start:frame,end:frame++,conf:.96},40);
      if (n<5) assert.equal(tr.current,at(120,5));
    }
    assert.equal(tr.current,free&&pause?at(102,5):at(120,5));
    assert.equal(tr.issues.size,0);
  }
});

test('Unklare Laute vor einem neuen Vers ergeben keine künstliche Pause',()=>{
  const {v,tr,read,say}=setup(120);
  read(120,1,5);
  say('ظAلiمIن'.repeat(3));
  read(102,1,5);
  assert.equal(tr.current,at(120,5));
  assert.equal(v.started,true);
});
