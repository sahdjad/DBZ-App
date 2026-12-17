import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSpeech } from '../asr/liveSpeech.js';
import { StreamingTranscriber } from '../asr/streamingCtc.js';
import { sendSession, retrySessions } from '../recitation/outbox.js';

test('Fehler im AudioWorklet gibt das Mikrofon frei', async () => {
  let stopped = 0;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => stopped++ }] }) },
  } });
  globalThis.AudioContext = class {
    createMediaStreamSource() { return {}; }
    audioWorklet = { addModule: async () => { throw Error('Modulfehler'); } };
    async close() {}
  };
  const n = new LiveSpeech();
  Object.defineProperty(n, 'supported', { value: true });
  n.ready = true;
  await n.start('a');
  assert.equal(stopped, 1);
  assert.equal(n.audio, null);
});

test('Verspätete Endergebnisse behalten Sitzung und Sichtbarkeit der Aufnahme', async () => {
  globalThis.Worker = class {
    postMessage(m) { this.last = m; }
    terminate() {}
  };
  const segments = [];
  const n = new LiveSpeech({ onRecitation: s => segments.push(s) });
  const ready = n.preload();
  const emit = data => n.worker.onmessage({ data });
  emit({ type: 'ready' });
  await ready;
  n.session = 'a';
  n.runId = 3;
  n.audio = { node: {port:{}}, stream: { getTracks: () => [] } };
  n.previousPosition = 0;
  n.modes = [{at:0,reading:true},{at:1600,reading:false}];
  const end = n.stop();
  assert.equal(n.worker.last.type, 'flush');
  const position = (runId, timeMs) => emit({ type: 'recitation', runId, event: { type:'position', state:'locked', timeMs } });
  position(2, 300);
  position(3, 100);
  position(3, 160);
  emit({type:'flushed',runId:3});
  await end;
  assert.equal(n.session,null);
  assert.deepEqual(segments.map(s=>[s.session,s.reading]),[['a',true],['a',false]]);
});

test('Erste Dekodierung nach 400 ms mit 100-ms-Blöcken', async () => {
  let calls = 0;
  const t = new StreamingTranscriber({run: async () => { calls++; return {timeSteps:0,logprobs:[],vocabSize:1}; },vocab:{blankId:0,tokens:[]}});
  await t.push(new Float32Array(1600));
  for (let i=0;i<4;i++) await t.push(new Float32Array(1600).fill(0.1));
  assert.equal(calls,1);
});

test('Offline gespeicherte Übung wird nur im richtigen Konto übertragen', async () => {
  globalThis.localStorage = Object.create({
    getItem(k){return this[k];},setItem(k,v){this[k]=v;},removeItem(k){delete this[k];},
  });
  let calls = 0;
  globalThis.fetch = async () => { throw Error('offline'); };
  assert.equal(await sendSession({owner:'a',id:'1'}),'queued');
  globalThis.fetch = async () => { calls++; return {ok:true,json:async()=>({ok:true})}; };
  await retrySessions('b');
  assert.equal(calls,0);
  await retrySessions('a');
  await retrySessions('a');
  assert.equal(calls,1);
});

test('Ein Buchstabe allein bestätigt رب nicht', async () => {
  const { matchesWord } = await import('../hifzEngine.js');
  assert.equal(matchesWord('ر', {token:'رب',alt:'رب'}),false);
});

test('Sofortiger Stimmeinsatz und begrenztes Fenster ohne erkennbare Wörter', async () => {
  const windows = [];
  const t = new StreamingTranscriber({run: async audio => {
    windows.push(audio.length);
    return {timeSteps:0,logprobs:[],vocabSize:1};
  },vocab:{blankId:0,tokens:[]}});
  for (let i=0;i<300;i++) await t.push(new Float32Array(1600).fill(0.1));
  assert.equal(windows[0],6400);
  assert.ok(Math.max(...windows) <= 16000 * 10);
});

test('Audio-Rückstand wird in Reihenfolge gebündelt und vor dem Stoppen geleert', async () => {
  const calls = [];
  globalThis.Worker = class {
    postMessage(m) { calls.push(m.type === 'audio' ? Array.from(m.data) : m.type); }
  };
  const n = new LiveSpeech();
  const ready = n.preload();
  const emit = data => n.worker.onmessage({ data });
  emit({type:'ready'});
  await ready;
  n.runId = 3;
  n.audio = {node:{port:{}},stream:{getTracks:()=>[]}};
  n.queue.push(Float32Array.of(1,2), Float32Array.of(3));
  emit({type:'consumed',runId:2});
  assert.deepEqual(calls,['init']);
  emit({type:'consumed',runId:3});
  n.queue.push(Float32Array.of(4,5));
  const end = n.stop();
  assert.deepEqual(calls,['init',[1,2,3],[4,5],'flush']);
  emit({type:'flushed',runId:3});
  await end;
});
