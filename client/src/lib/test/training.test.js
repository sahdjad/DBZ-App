import { reviewAyat } from '../recitation/review.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildQuranIndex } from '../recitation/quranIndex.js';
import { progress, trainingRound, nextPractice, practicePlan } from '../recitation/training.js';
import { ClipBuffer } from '../recitation/clips.js';
import { LiveTracker } from '../recitation/liveTracker.js';
import { createWordBook, WordVerifier } from '../asr/wordVerifier.js';
import { soundLabels, practiceDetail } from '../asr/liveModel.js';

const ix=buildQuranIndex(JSON.parse(fs.readFileSync(new URL('../../../public/quran/index-v2.json',import.meta.url))));
const ref=JSON.parse(fs.readFileSync(new URL('../../../node_modules/@tilawa/core/assets/ref-v3.json',import.meta.url)));
const book=createWordBook(ref);
test('Übungstage lokal, ohne leere Sitzungen und ohne Doppelzählung',()=>{
  const now=new Date(2026,2,30,16);
  const sessions=[30,30,29,28,21].map(day=>({startedAt:new Date(2026,2,day,10),activeSec:70,counts:{memory:5}}));
  sessions.push({startedAt:now,activeSec:93,counts:{memory:0}});
  assert.deepEqual(progress(sessions,now),{today:140,week:280,words:20,activeDays:3,streak:3,sessions:4});
  assert.equal(progress(sessions,new Date(2026,2,31)).streak,3);
  assert.equal(progress(sessions,new Date(2026,3,1)).streak,0);
});
test('Selbsttest bleibt in der Sure, rotiert und priorisiert bestätigte Stellen',()=>{
  const list=[{approximateWords:['62:2:5']},{approximateWords:['62:2:5']},{missedWords:['62:11:1']}];
  const r=trainingRound(list,ix,62,15);
  assert.equal(r.ayah,11);
  assert.equal(r.to,ix.surahRange(62)[1]);
  assert.equal(trainingRound(list,ix,62,2,11).ayah,2);
  assert.equal(trainingRound(list,ix,1,1),null);
  assert.equal(trainingRound(null,ix,1,1,1,()=>0).ayah,2);
  assert.equal(trainingRound(null,ix,114,15).last,6);
  assert.equal(trainingRound(null,ix,1,16),null);
});
test('Ausschnitte sind begrenzt, kein Ton aus einem anderen Lauf, Löschung',()=>{
  const b=new ClipBuffer();
  b.push(new Float32Array(16000*17).fill(.4),1);
  b.capture(1,1000,1);
  assert.equal(b.clips.size,0);
  for(let i=0;i<10;i++) b.capture(i,12000,1);
  assert.equal(b.clips.size,8);
  assert.equal(b.clips.has(0),false);
  const c=b.clips.get(9);
  assert.equal(c.length,96000);
  b.push(new Float32Array(1600).fill(-1),2);
  b.capture(11,80,1);
  assert.equal(b.clips.has(11),false);
  b.capture(12,80,2);
  assert.equal(b.clips.get(12).length,1600);
  b.clear();
  assert.equal(b.clips.size,0);
  assert.ok(c.every(x=>x===0));
});
test('Lauthinweise erst bei bestätigtem passendem Wort, nur lokal und ohne Fehlerpunkte',()=>{
  const location={surah:62,ayah:2,word:1};
  for (const errorClass of Object.keys(soundLabels)) {
    const tr=new LiveTracker(ix);
    const v=new WordVerifier(book,event=>tr.accept({runId:1,event}),location);
    const e={type:'checker',state:'confirmed',errorClass,location,timeMs:200,confidence:.955};
    v.commit(book.index(location),180);
    const saved=tr.summary();
    v.events([e]);
    assert.equal(tr.pronunciation.size,0);
    v.events([{...e,confidence:.995,timeMs:8000}]);
    assert.equal(tr.pronunciation.size,0);
    v.events([{...e,confidence:.995}]);
    assert.equal(tr.pronunciation.get(ix.wordOf(62,2)),errorClass);
    assert.deepEqual(tr.summary(),saved);
    tr.accept({event:{type:'word',word:location},runId:1});
    assert.equal(tr.pronunciation.size,0);
  }
});

test('Konkrete Vokale nur bei einer eindeutigen Abweichung und passender Referenz',()=>{
  const e={errorClass:'short_vowel',expected:'بiسمi',observed:'بaسمi'};
  assert.match(practiceDetail(e,[e.expected]),/Vokal 1 .*Kasra.*Fatḥa/);
  assert.equal(practiceDetail(e,[e.expected,e.observed]),undefined);
  assert.equal(practiceDetail({...e,observed:'بaسمu'},[e.expected]),undefined);
  assert.equal(practiceDetail(e,['ءa']),undefined);
});

test('Madd-Messwert nur außerhalb des gültigen Bereichs und bei passender Richtung',()=>{
  const detail=held=>practiceDetail({errorClass:'madd_natural',madd:{held,expected:{min:4,max:5},direction:'short'}});
  assert.match(detail(2.5),/2,5 .*4–5/);
  for(const n of [4,6,-1,NaN]) assert.equal(detail(n),undefined);
});

test('Persönliche Empfehlung erst ab zwei Übungen mit demselben Wort und bis zur sauberen Wiederholung',()=>{
  const s={wordIssues:[{word:'62:2:5',kind:'wrong_word'}],missedWords:['62:2:5']};
  const get=list=>nextPractice(reviewAyat(list,ix),ix);
  assert.equal(get([s,{approximateWords:['62:2:5']},{missedWords:['62:2:6']}]),undefined);
  const rec=get([s,s]);
  assert.equal(rec.count,2);
  assert.equal(rec.word,5);
  const {from,to}=rec.round;
  assert.deepEqual([from,to],ix.ayahRange(62,2,2));
  assert.equal(get([{complete:true,from:'62:2',to:'62:2',scope:{kind:'focused'},counts:{memory:to-from}},s,s]),undefined);
});

test('Vokalvergleich in der Auswertung verschwindet beim Neulesen und bleibt aus dem Verlauf',()=>{
  const location={surah:1,ayah:1,word:1};
  const tr=new LiveTracker(ix);
  const v=new WordVerifier(book,event=>tr.accept({runId:1,event}),location);
  v.commit(book.index(location),180);
  const saved=tr.summary();
  v.events([{type:'checker',state:'confirmed',errorClass:'short_vowel',location,timeMs:200,
    confidence:.99,expected:'بiسمi',observed:'بaسمi'}]);
  assert.match(tr.soundDetails.get(0),/Kasra.*Fatḥa/);
  assert.deepEqual(tr.summary(),saved);
  tr.accept({event:{type:'word',word:location},runId:1});
  assert.equal(tr.soundDetails.size,0);
});

test('Zulässige Pausenform löst auch bei hoher Modellkonfidenz keinen Vokalhinweis aus',()=>{
  const location={surah:1,ayah:1,word:1};
  const events=[];
  const v=new WordVerifier(book,event=>events.push(event),location);
  v.commit(book.index(location),180);
  v.events([{type:'checker',state:'confirmed',errorClass:'short_vowel',location,timeMs:200,
    confidence:.99,expected:'بiسمi',observed:'بiسم'}]);
  assert.equal(events.some(e=>e.type==='pronunciation'),false);
});

test('Lernplan zählt getrennte Übungen und nur vollständige Wiederholungen zum fälligen Termin',()=>{
  const date=d=>new Date(2026,3,d,12);
  const mistake=(d,word=5)=>({id:'m'+d,startedAt:date(d),missedWords:['62:2:'+word],
    wordIssues:[{word:'62:2:'+word,kind:'wrong_word'}]});
  const clean=d=>({id:'c'+d,startedAt:date(d),from:'62:2',to:'62:2',complete:true,
    scope:{kind:'focused'},counts:{memory:21}});
  const sessions=[mistake(1),mistake(1),{startedAt:date(2),approximateWords:['62:2:5']},mistake(2,6)];
  const plan=d=>practicePlan([...sessions].reverse(),ix,date(d));
  assert.equal(plan(2).due.length,0);
  sessions.push(mistake(3));
  assert.equal(plan(3).due[0].count,2);
  assert.equal(plan(3).due[0].word,5);
  assert.equal(plan(3).due[0].kind,'wrong_word');
  sessions.push({...clean(4),peeks:1},{...clean(5),counts:{memory:20,read:1}});
  assert.equal(plan(5).due[0].round.stage,0);
  sessions.push(clean(6));
  assert.equal(plan(6).later[0].days,1);
  assert.equal(plan(7).due[0].round.stage,1);
  sessions.push(clean(7),clean(8));
  assert.equal(plan(8).later[0].days,2);
  assert.equal(plan(10).due[0].round.stage,2);
  sessions.push(clean(10));
  assert.equal(plan(10).later[0].days,7);
  assert.equal(plan(17).due[0].round.stage,3);
  assert.equal(plan(17).previous,4);
  sessions.push(clean(17));
  assert.deepEqual(plan(17),{due:[],later:[],clean:1,previous:4,done:1});
  sessions.push(mistake(18,6));
  assert.equal(plan(18).due.length,0);
  sessions.push(mistake(19,6));
  assert.equal(plan(19).due[0].word,6);
  sessions.push(clean(20),clean(21),mistake(22,6));
  assert.equal(plan(22).due[0].round.stage,0);
});

test('Eine einzelne Abweichung vor einer sauberen Wiederholung bleibt erledigt',()=>{
  const mistake=d=>({startedAt:new Date(2026,2,d),missedWords:['62:2:5']});
  const review={startedAt:new Date(2026,2,2),from:'62:2',to:'62:2',complete:true,
    scope:{kind:'focused'},counts:{memory:21}};
  assert.equal(practicePlan([mistake(1),review,mistake(3)],ix,new Date(2026,2,3)).due.length,0);
});

test('Mehrere lokale Lauthinweise bleiben bis zum Neulesen am selben Wort',()=>{
  const location={surah:1,ayah:1,word:1};
  const tr=new LiveTracker(ix);
  const v=new WordVerifier(book,event=>tr.accept({runId:1,event}),location);
  const e={type:'checker',state:'confirmed',location,timeMs:200,confidence:.995};
  v.events([{...e,errorClass:'short_vowel',expected:'بiسمi',observed:'بaسمi'},
    {...e,errorClass:'missing_shadda'}]);
  assert.equal(tr.soundDetails.size,0);
  v.commit(book.index(location),180);
  assert.match(tr.soundDetails.get(0),/Kasra.*Fatḥa.*\nSchadda/);
  assert.ok(tr.soundWords.get(0));
  assert.doesNotMatch(JSON.stringify(tr.summary()),/Kasra|Schadda|[بسم]/);
  tr.accept({event:{type:'word',word:location},runId:1});
  assert.equal(tr.soundWords.size,0);
  assert.equal(tr.soundDetails.size,0);
});

test('Konkreter Lautvergleich braucht genau eine belegte Abweichung',()=>{
  const e={errorClass:'consonant_qaf_kaf',expected:'قuل',observed:'كuل'};
  assert.match(practiceDetail(e,[e.expected]),/Erwartet ق.*ك/);
  assert.equal(practiceDetail({...e,observed:'كaل'},[e.expected]),undefined);
  assert.match(practiceDetail({errorClass:'short_vowel',expected:'بiسمi',observed:'بسمi'},['بiسمi']),/Kasra.*kaum hörbar/);
  assert.match(practiceDetail({errorClass:'madd_natural',madd:{
    held:5,expected:{min:2,max:2},direction:'long',rule:'tabii'}}),/natürlich.*Verkürze/);
});

test('Keine Hinweise für Grenzwerte, mehrdeutige Lautpaare oder fremde Referenz',()=>{
  const location={surah:1,ayah:1,word:1};
  const out=[];
  const v=new WordVerifier(book,e=>out.push(e),location);
  v.commit(book.index(location),180);
  const event={type:'checker',state:'confirmed',location,timeMs:200,confidence:.999};
  v.events([
    {...event,errorClass:'madd_natural',madd:{held:3.98,direction:'short',expected:{min:4,max:5}}},
    {...event,errorClass:'short_vowel',expected:'بiسمi',observed:'بaسمu'},
    {...event,errorClass:'consonant_qaf_kaf',expected:'قuل',observed:'كuل'},
    {...event,errorClass:'ghunna',timeMs:NaN}
  ]);
  assert.deepEqual(out.map(e=>e.type),['word']);
});

test('Ringpuffer übernimmt überlange Blöcke und löscht ersetzte sowie korrigierte Ausschnitte',()=>{
  const b=new ClipBuffer();
  const data=Float32Array.from({length:16000*18},(_,i)=>i);
  b.push(data.subarray(0,410),1);
  b.push(data.subarray(410),1);
  b.capture(1,14500,1);
  const old=b.clips.get(1);
  assert.deepEqual(old,data.slice(9500*16,15500*16));
  b.capture(1,16000,1);
  assert.ok(old.every(x=>x===0));
  const current=b.clips.get(1);
  b.remove(1);
  assert.ok(current.every(x=>x===0));
  assert.equal(b.clips.size,0);
});

test('Wortfrequenz bleibt nach sauberer Wiederholung erhalten, ohne doppelte oder unsichere Treffer',async()=>{
  const {frequentWords,referenceUrl}=await import('../recitation/comparison.js');
  const a={id:'a',missedWords:['62:2:5'],wordIssues:[{word:'62:2:5'}],approximateWords:['62:2:5','62:2:6']};
  const b={...a,id:'b'};
  const c={id:'c',approximateWords:['62:2:5'],missedWords:['62:2:99']};
  const clean={complete:true,from:'62:2',to:'62:2',scope:{kind:'focused'},counts:{memory:21}};
  assert.deepEqual(frequentWords([clean,c,b,a,a],ix),[{id:'62:2:5',surah:62,ayah:2,word:5,count:2,uncertain:1}]);
  const ayah=ix.ayahNo[ix.wordOf(2,120)];
  assert.equal(referenceUrl(ayah,'ajmi'),'https://cdn.islamic.network/quran/audio/128/ar.ahmedajamy/127.mp3');
  assert.match(referenceUrl(ayah,'hudhaify'),/ar.hudhaify\/127.mp3$/);
  for(const n of [0,6237,NaN,'2:120']) assert.equal(referenceUrl(n,'ajmi'),null);
  assert.equal(referenceUrl(127,'toString'),null);
});

test('Tadschwīd-Klassen aus der Modellreferenz nur bei passendem Schriftbild lokal einordnen',async()=>{
  const {articulationTip}=await import('../asr/liveModel.js');
  const e={errorClass:'ghunna',expected:'held',observed:'nasal'};
  assert.match(articulationTip(e,'إِنَّ'),/Ghunna/);
  assert.equal(articulationTip(e,'مِنۡ'),undefined);
  assert.equal(articulationTip({...e,observed:'held'},'إِنَّ'),undefined);
  assert.match(articulationTip({errorClass:'qalqalah',expected:'sughra',observed:'none'},'قَبْلِ'),/Qalqala/);
  assert.match(articulationTip({errorClass:'tafkheem',expected:'mofakham',observed:'moraqaq'},'قَدْ'),/ق/);
  const location={surah:2,ayah:120,word:11};
  const tr=new LiveTracker(ix);
  const v=new WordVerifier(book,event=>tr.accept({runId:1,event}),location);
  v.commit(book.index(location),180);
  const before=tr.summary();
  const event={...e,type:'checker',state:'confirmed',location,timeMs:200,confidence:.999};
  v.events([{...event,confidence:.97},{...event,observed:'unknown'}]);
  assert.equal(tr.soundDetails.size,0);
  v.events([event]);
  assert.match(tr.soundDetails.get(tr.current),/Ghunna/);
  assert.deepEqual(tr.summary(),before);
});

test('Schwerpunkte aus 14 Tagen – zwei unabhängige Übungen, höchstens drei Ayat, saubere Wiederholung löst auf',async()=>{
  const {focusRounds}=await import('../recitation/training.js');
  const now=new Date(2026,3,15);
  const session=(id,d,words)=>({id,startedAt:new Date(2026,3,d),wordIssues:words.map(word=>({word,kind:'omitted_word'}))});
  const first=session('first',2,['2:120:11','2:120:7','2:120:7','2:136:8','2:136:99']);
  const list=[first,first,session('stale',1,['2:120:11']),session('future',16,['2:120:11']),
    {startedAt:now,approximateWords:['2:120:11']}];
  assert.deepEqual(focusRounds(list,ix,now),[]);
  list.push(session('second',7,['2:120:11','2:102:3','2:136:8','2:138:1']));
  const [g]=focusRounds(list,ix,now);
  assert.equal(g.count,2);
  assert.equal(g.rounds.length,3);
  assert.deepEqual(g.rounds[0].reviewWords,[7,11]);
  assert.deepEqual([g.rounds[0].from,g.rounds[0].to],ix.ayahRange(2,120,120));
  for (const [ayah,count] of [[120,31],[136,31]]) list.push({startedAt:now,complete:true,from:'2:'+ayah,to:'2:'+ayah,scope:{kind:'focused'},counts:{memory:count}});
  assert.deepEqual(focusRounds(list,ix,now),[]);
});

test('Harakāt – Vokalwechsel und reine Längenabweichung trennen',()=>{
  const tip=(errorClass,expected,observed)=>practiceDetail({errorClass,expected,observed},[expected]);
  assert.match(tip('vowel_length','قAل','قaل'),/langes ā/);
  assert.match(tip('long_vowel','قAل','قIل'),/langes ī/);
  assert.equal(tip('vowel_length','قAل','قiل'),undefined);
  assert.equal(tip('short_vowel','قAل','قIل'),undefined);
  assert.equal(tip('long_vowel','قaل','قiل'),undefined);
});
