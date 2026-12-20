import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildQuranIndex } from '../recitation/quranIndex.js';
import { progress, trainingRound } from '../recitation/training.js';
import { ClipBuffer } from '../recitation/clips.js';
import { LiveTracker } from '../recitation/liveTracker.js';
import { createWordBook, WordVerifier } from '../asr/wordVerifier.js';
import { soundLabels } from '../asr/liveModel.js';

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
