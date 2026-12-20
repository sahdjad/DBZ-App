import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildQuranIndex } from '../recitation/quranIndex.js';
import { LiveTracker, wordIndex } from '../recitation/liveTracker.js';
import { reviewAyat } from '../recitation/review.js';
import { KIND } from '../recitation/record.js';

const ix = buildQuranIndex(JSON.parse(fs.readFileSync(new URL('../../../public/quran/index-v2.json', import.meta.url))));
const at = word => ix.wordOf(2, 102, word);
const ref = word => ({ surah: 2, ayah: 102, word });
const position = (word, start = 1, confidence = 1, per = 0) => ({
  type: 'position', state: 'locked', observed: [{ word: ref(word), span: { start: ref(start), end: ref(word) }, confidence, per }],
});
const check = (state, errorClass = 'wrong_word', word = 4) => ({
  type: 'checker', id: 'check' + word, location: ref(word), state, errorClass,
});
const spoken = word => ({type:'word',word:ref(word)});
const read = (tr,first,last,runId=1) => {
  for (let word=first;word<=last;word++) send(tr,spoken(word),runId);
};
const send = (tr, event, runId = 1, reading = false) => tr.accept({ runId, event, reading });

test('Lautreferenz deckt alle 6236 Ayat ohne verschobene DBZ-Wortnummern ab', () => {
  const reference = JSON.parse(fs.readFileSync(new URL('../../../node_modules/@tilawa/core/assets/ref-v3.json', import.meta.url)));
  assert.equal(reference.ayahs.length, 6236);
  let next = 0;
  for (const {s, a, w} of reference.ayahs) {
    const ids = new Set(w.map((_, i) => wordIndex(ix, {surah:s, ayah:a, word:i + 1})));
    for (const g of ids) assert.equal(g, next++);
    assert.equal(wordIndex(ix, {surah:s, ayah:a, word:w.length+1}),null);
  }
  assert.equal(next, ix.total);
  assert.equal(wordIndex(ix, {surah:2, ayah:181, word:4}), ix.wordOf(2,181,3));
  assert.equal(wordIndex(ix, ref(0)), null);
});

test('Freier Start holt den eindeutigen Anfang nach und hält die Position bei einem schwachen Sprung', () => {
  const tr = new LiveTracker(ix);
  send(tr, {...position(1), state:'ambiguous'});
  assert.equal(tr.current,null);
  send(tr,position(3));
  assert.equal(tr.marks.size,0);
  read(tr,1,3);
  assert.equal(tr.counts().memory,3);
  assert.equal(tr.cursor,at(4));
  send(tr,position(17,17,.22));
  send(tr,{type:'position',state:'lost',observed:[]});
  assert.equal(tr.current,at(3));
  send(tr,position(24,22));
  assert.equal(tr.current,at(3));
  send(tr,spoken(24));
  assert.equal(tr.current,at(24));
  assert.equal(tr.marks.size,4);
  assert.equal(tr.gaps.size,0);
});

test('Kontrollfolge 2:102 bestätigt 28 Wörter ohne falsche Kette von Wort 9 bis 20', () => {
  const tr = new LiveTracker(ix);
  read(tr,1,28);
  assert.equal(tr.counts().memory,28);
  assert.deepEqual(tr.summary().missedWords,[]);
  assert.deepEqual(tr.summary().wordIssues,[]);
});

test('Vorläufige Auslassung, Selbstkorrektur, unklare Stelle und endgültige Abweichung bleiben getrennt', () => {
  const tr = new LiveTracker(ix);
  read(tr,1,4);
  send(tr,check('suspected','omitted_word'));
  assert.equal(tr.gaps.size,0);
  read(tr,5,6);
  assert.equal(tr.checking.g,at(4));
  send(tr,check('resolved','omitted_word'));
  assert.equal(tr.checking,undefined);
  assert.equal(tr.gaps.size,0);
  send(tr,check('uncertain'));
  assert.deepEqual(tr.summary().approximateWords,['2:102:4']);
  send(tr,check('confirmed'));
  send(tr,check('confirmed'));
  assert.deepEqual(tr.summary().missedWords,['2:102:4']);
  assert.deepEqual(tr.summary().wordIssues,[{ word:'2:102:4',kind:'wrong_word' }]);
  assert.equal(tr.counts().memory,5);
  send(tr,position(6));
  assert.equal(tr.gaps.size,1);
  read(tr,1,5,2);
  assert.equal(tr.gaps.size,0);
  assert.equal(tr.marks.get(at(4)),KIND.ASSISTED);
});

test('Mehrere schwache Wörter geben genau einen Hinweis, kein rotes Wort und keinen Fehler am vorherigen Wort', () => {
  const tr = new LiveTracker(ix);
  read(tr,1,6);
  send(tr,check('suspected','skipped_passage',7));
  send(tr,position(7,1,.28,.1));
  send(tr,check('resolved','skipped_passage',7));
  assert.deepEqual(tr.summary().approximateWords,[]);
  send(tr,position(8,1,.06,.12));
  send(tr,position(9,1,.04,.14));
  assert.equal(tr.current,at(6));
  send(tr,check('uncertain','wrong_word',7));
  assert.deepEqual(tr.summary().approximateWords,['2:102:7']);
  assert.equal(tr.counts().missed,0);
  read(tr,7,8,2);
  assert.deepEqual(tr.summary().approximateWords,[]);
  send(tr,position(9,1,.2,.1));
  send(tr,position(10,1,.06,.12),3);
  assert.deepEqual(tr.summary().approximateWords,[]);
});

test('Zusätzliches Wort und übersprungener Abschnitt erscheinen im Verlauf ohne doppelte Wertung', () => {
  const tr = new LiveTracker(ix);
  read(tr,1,5);
  send(tr,check('confirmed','added_word'));
  assert.equal(tr.counts().memory,5);
  assert.equal(tr.counts().missed,0);
  assert.equal(reviewAyat([tr.summary()],ix).length,1);
  send(tr,check('confirmed','skipped_passage',6));
  send(tr,spoken(22));
  assert.equal(tr.counts().missed,1);
  assert.equal(tr.issues.size,2);
  assert.equal(reviewAyat([tr.summary()],ix)[0].count,1);
});

test('Gezielter Bereich, Hilfen, sichtbarer Text und Ende auch bei später Korrektur', () => {
  const [from,to] = ix.ayahRange(2,102,102);
  const tr = new LiveTracker(ix,{scope:{kind:'focused',from,to}});
  assert.deepEqual(tr.passage(),{surah:2,fromAyah:102,toAyah:102});
  tr.hintNext();
  read(tr,1,3);
  assert.equal(tr.marks.get(from),KIND.ASSISTED);
  send(tr,spoken(4),1,true);
  assert.equal(tr.marks.get(at(4)),KIND.READ);
  send(tr,check('confirmed','omitted_word',1000));
  assert.equal(tr.gaps.size,0);
  read(tr,5,to-from);
  send(tr,check('confirmed','omitted_word'));
  assert.equal(tr.summary().complete,true);
  assert.equal(tr.counts().missed,1);
});

test('Zurückgezogener Vers zählt nicht, auch nach erneutem Start werden keine Wörter erfunden', () => {
  const tr = new LiveTracker(ix);
  send(tr,position(3));
  send(tr,{...position(7,7),withdrawn:[ref(1),ref(2),ref(3)]});
  assert.equal(tr.marks.size,0);
  send(tr,spoken(7));
  assert.equal(tr.marks.size,1);
  assert.equal(tr.current,at(7));
  tr.searchAgain();
  assert.equal(tr.current,null);
  send(tr,position(3,1,.1),2);
  assert.equal(tr.current,null);
});

test('Nach App-Wechsel oder längerer Pause frei suchen und bisherige Wörter behalten',()=>{
  const free=new LiveTracker(ix);
  read(free,1,6);
  assert.equal(free.shouldSearchOnResume(false,800),false);
  assert.equal(free.shouldSearchOnResume(true,800),true);
  assert.equal(free.shouldSearchOnResume(false,15000),true);
  free.searchAgain();
  assert.equal(free.anchor(),null);
  assert.equal(free.current,null);
  assert.equal(free.counts().memory,6);
  const focused=new LiveTracker(ix,{scope:{kind:'focused',from:at(1),to:at(12)}});
  assert.equal(focused.shouldSearchOnResume(true,30000),false);
});

test('2:102 mitten in der Ayah zeigt den ganzen Vers, wertet nur gesprochene Wörter', () => {
  const tr = new LiveTracker(ix);
  const [from,to] = ix.ayahRange(2,102,102);
  send(tr,position(7,5));
  assert.equal(tr.showsAyah(at(5)),false);
  for (const word of [5,6,7]) {
    tr.accept({event:{...spoken(word),timeMs:word*500},capturedMs:3600,runId:1});
  }
  for (let g=from;g<to;g++) assert.equal(tr.showsAyah(g),true);
  assert.equal(tr.showsAyah(from-1),true);
  assert.equal(tr.showsAyah(to),false);
  assert.equal(tr.cursor,at(8));
  assert.deepEqual(tr.counts(),{memory:3,read:0,assisted:0,missed:0});
  send(tr,{...spoken(8),timeMs:4100});
  assert.equal(tr.marks.get(at(8)),KIND.READ);
  send(tr,check('confirmed','wrong_word',9));
  assert.equal(tr.marks.get(at(9)),KIND.MISSED);
  assert.equal(tr.marks.size,5);
  assert.equal(tr.hints.size,0);
});

test('Versanfang, kurze Pause und Wiederholung behalten die Wortanzeige', () => {
  const tr = new LiveTracker(ix);
  read(tr,1,6);
  read(tr,4,8,2);
  assert.equal(tr.showsAyah(at(9)),false);
  tr.searchAgain();
  send(tr,spoken(14),3);
  assert.equal(tr.showsAyah(at(1)),true);
  assert.equal(new LiveTracker(ix).showsAyah(at(1)),false);
});

test('Freier Wechsel mitten in eine neue Ayah zeigt nur diese vollständig', () => {
  const tr = new LiveTracker(ix);
  send(tr,{type:'word',word:{surah:11,ayah:2,word:1}});
  send(tr,spoken(5));
  assert.equal(tr.showsAyah(at(1)),true);
  assert.equal(tr.showsAyah(ix.wordOf(11,2,2)),false);
  assert.equal(tr.counts().memory,2);
});

test('Al-Dschumuʿa ab Ayah 2 oder 5 zeigt nur den vorherigen Kontext derselben Sure', () => {
  for (const ayah of [2,5]) {
    const tr = new LiveTracker(ix);
    const start = ix.wordOf(62,ayah);
    const first = ix.wordOf(62,1);
    send(tr,{type:'signal',state:'ambiguous'});
    assert.equal(tr.showsAyah(first),false);
    send(tr,{type:'word',word:{surah:62,ayah,word:1}});
    for (let g=first;g<start;g++) assert.equal(tr.showsAyah(g),true);
    assert.equal(tr.showsAyah(first-1),false);
    assert.equal(tr.showsAyah(start+1),false);
    assert.equal(tr.showsAyah(ix.wordOf(62,ayah+1)),false);
    assert.deepEqual(tr.counts(),{memory:1,read:0,assisted:0,missed:0});
    assert.equal(tr.summary().from,'62:'+ayah);
    assert.equal(tr.hints.size,0);
    send(tr,{type:'word',word:{surah:62,ayah:1,word:1}});
    assert.equal(tr.marks.get(first),KIND.READ);
  }
});

test('Vorherige Seiten sind sichtbar, Übungsgrenzen und Neustart bleiben erhalten', () => {
  const tr = new LiveTracker(ix);
  send(tr,spoken(5));
  assert.equal(tr.showsAyah(ix.wordOf(2,1)),true);
  assert.equal(tr.showsAyah(ix.wordOf(2,102)),true);
  assert.deepEqual(tr.summary().pages,[ix.pageOf(at(5))]);
  tr.searchAgain();
  send(tr,{type:'word',word:{surah:62,ayah:5,word:3}},2);
  assert.equal(tr.showsAyah(ix.wordOf(62,1)),true);
  assert.equal(tr.showsAyah(ix.wordOf(62,5)),true);
  assert.equal(tr.showsAyah(ix.wordOf(62,6)),false);
  const focused = new LiveTracker(ix,{scope:{kind:'focused',from:at(1),to:at(10)}});
  send(focused,spoken(1));
  assert.equal(focused.showsAyah(at(1)-1),false);
  assert.equal(new LiveTracker(ix).showsAyah(ix.wordOf(62,1)),false);
});

test('Häufigkeit zählt jede Wortstelle je Übung einmal und trennt unsichere Hinweise', () => {
  const id = '62:2:5';
  const [row] = reviewAyat([
    {wordIssues:[{word:id,kind:'wrong_word'}], missedWords:[id], approximateWords:[id]},
    {approximateWords:[id,id]},
    {missedWords:[id]},
  ],ix);
  assert.deepEqual(row.frequency.get(5),{deviations:2,uncertain:1});
  assert.equal(row.count,3);
});

test('Kurze Lücken beim Weiterlesen sichtbar halten, ohne sie als rezitiert zu verbuchen',()=>{
  const tr=new LiveTracker(ix);
  read(tr,1,6);
  send(tr,check('uncertain','skipped_passage',7));
  assert.equal(tr.passed.size,0);
  read(tr,10,11);
  assert.deepEqual([...tr.passed],[at(7),at(8),at(9)]);
  assert.equal(tr.counts().memory,8);
  assert.equal(tr.gaps.size,0);
  read(tr,7,9);
  assert.equal(tr.passed.size,0);
  assert.equal(tr.counts().memory,8);
  assert.equal(tr.counts().read,3);
  send(tr,spoken(21));
  assert.equal(tr.passed.size,0);
});
