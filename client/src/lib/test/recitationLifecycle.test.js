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
  emit({type:'recitation',runId:3,events:[{type:'word',timeMs:100},{type:'word',timeMs:160}]});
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

test('Mikrofon und erste Silben warten nicht auf die Modellinitialisierung', async () => {
  const calls = [];
  let stopped = 0;
  globalThis.Worker = class {
    postMessage(m) { calls.push(m.type); }
    terminate() {}
  };
  globalThis.AudioContext = class {
    state = 'running';
    sampleRate = 16000;
    audioWorklet = { addModule: async () => {} };
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createGain() { return { gain: {}, connect() {} }; }
    addEventListener() {}
    removeEventListener() {}
    async close() {}
  };
  globalThis.AudioWorkletNode = class {
    port = {};
    connect(dest) { return dest; }
    disconnect() {}
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    mediaDevices: { getUserMedia: async () => {
      calls.push('mic');
      return { getTracks: () => [{ stop: () => stopped++ }], getAudioTracks: () => [] };
    } },
  } });
  const n = new LiveSpeech({onState: state => calls.push(state)});
  const start = n.start('a');
  assert.deepEqual(calls,['init','requesting','mic']);
  await start;
  assert.equal(n.ready,false);
  n.audio.node.port.onmessage({data:Float32Array.of(.2)});
  n.audio.node.port.onmessage({data:Float32Array.of(.3)});
  assert.deepEqual(calls.slice(-3),['reset','listening','audio']);
  n.worker.onmessage({data:{type:'ready'}});
  n.worker.onmessage({data:{type:'consumed',runId:n.runId}});
  assert.equal(calls.filter(x=>x==='audio').length,2);
  n.dispose();
  assert.equal(stopped,1);
  await n.start('b');
  n.worker.onmessage({data:{type:'error',message:'model'}});
  await Promise.resolve();
  assert.equal(stopped,2);
  assert.equal(n.audio,null);
  assert.equal(calls.at(-1),'error');
});

test('Stoppen gibt das Mikrofon sofort frei und wartet auf bereits aufgenommene Restsamples', async () => {
  const calls = [];
  const n = new LiveSpeech();
  let stopped = 0;
  n.worker = { postMessage(m) { calls.push(m.type==='audio' ? Array.from(m.data) : m.type); } };
  const port = { postMessage(m){ calls.push(m); } };
  n.audio = {node:{port},stream:{getTracks:()=>[{stop(){stopped++;}}]}};
  const done = n.stop();
  assert.equal(stopped,1);
  assert.equal(n.stop(),done);
  assert.deepEqual(calls,['finish']);
  n.queue.push(Float32Array.of(7,8));
  n.finishCapture();
  assert.deepEqual(calls,['finish',[7,8],'flush']);
  n.endFlush();
  await done;
  assert.equal(stopped,1);
});

test('Stoppen blockiert bei fehlender Worklet-Antwort keine neue Aufnahme', async () => {
  const n = new LiveSpeech();
  const calls=[];
  n.worker={postMessage(m){calls.push(m.type); n.endFlush();}};
  n.audio={node:{port:{postMessage(){}}}};
  await n.stop();
  assert.deepEqual(calls,['flush']);
  assert.equal(n.finishCapture,null);
});

test('Worklet sendet den unvollständigen Block exakt einmal ohne aufgefüllte Stille',async()=>{
  const {readFileSync}=await import('node:fs');
  const {runInNewContext}=await import('node:vm');
  const messages=[];
  let worklet;
  runInNewContext(readFileSync(new URL('../../../public/asr-capture-worklet.js',import.meta.url),'utf8'),{
    sampleRate:16000,
    AudioWorkletProcessor:class {port={postMessage(data){messages.push(data);}};},
    registerProcessor(name,Processor){worklet=new Processor();},
  });
  worklet.process([[new Float32Array(1600).fill(.25)]]);
  worklet.process([[new Float32Array(128).fill(.5)]]);
  worklet.port.onmessage({data:'finish'});
  worklet.port.onmessage({data:'finish'});
  assert.equal(worklet.process([[new Float32Array(32)]]),false);
  assert.equal(messages.length,4);
  assert.equal(messages[0].length,800);
  assert.equal(messages[1].length,800);
  assert.equal(messages[2].length,128);
  assert.equal(messages[2][127],.5);
  assert.equal(messages[3],'finished');
});

test('Mikrofonfilter ist optional und lässt die automatische Rauschunterdrückung aus',async()=>{
  for (const filtered of [false,true]) {
    let settings;
    Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{
      async getUserMedia({audio}) { settings=audio; throw Object.assign(new Error(),{name:'NotAllowedError'}); }
    }}});
    globalThis.AudioContext=class {
      audioWorklet={addModule:async()=>{}};
      async close() {}
    };
    const n=new LiveSpeech();
    Object.defineProperty(n,'supported',{value:true});
    n.ready=true;
    if(filtered) n.filtered=true;
    await n.start('mic');
    assert.equal(settings.noiseSuppression,false);
    assert.equal(settings.echoCancellation,filtered);
    assert.equal(settings.autoGainControl,false);
  }
});

test('Lokale Übungen gehören zum aktiven Konto und überschreiben nur ältere Zwischenstände',async()=>{
  const {pendingSessions,mergeSessions}=await import('../recitation/outbox.js');
  const storage=globalThis.localStorage=Object.create({
    getItem(k){return this[k];},setItem(k,v){this[k]=v;},removeItem(k){delete this[k];},
  });
  const a={owner:'a',id:'rs_abcdefgh',counts:{memory:5},startedAt:'2026-03-10T10:00:00Z',endedAt:'2026-03-10T10:05:00Z'};
  const b={...a,owner:'b',id:'rs_ijklmnop'};
  globalThis.fetch=async()=>{throw Error('offline');};
  storage.setItem('dbz:recitation:a:bad','invalid');
  await sendSession(a);
  await sendSession(b);
  assert.deepEqual(pendingSessions('a'),[a]);
  assert.deepEqual(pendingSessions('b'),[b]);
  assert.deepEqual(pendingSessions(null),[]);
  assert.deepEqual(mergeSessions([{...a,endedAt:'2026-03-10T10:01:00Z',counts:{memory:2}}],[a]),[a]);
  const final={...a,endedAt:'2026-03-10T10:10:00Z',counts:{memory:10}};
  assert.deepEqual(mergeSessions([final],[a]),[final]);
});

test('SIMD vor dem Download erkennen, auch bei gesperrtem WebAssembly',async()=>{
  const {supportsSimd}=await import('../asr/liveSpeech.js');
  assert.equal(supportsSimd(),true);
  assert.equal(supportsSimd(null),false);
  assert.equal(supportsSimd({validate:()=>false}),false);
  assert.equal(supportsSimd({validate(){throw Error();}}),false);
});

test('Audioblöcke nach vier Sekunden umstellen, ohne Samples zu verlieren',async()=>{
  const {readFileSync}=await import('node:fs');
  const {runInNewContext}=await import('node:vm');
  const n=new LiveSpeech();
  let worklet;
  runInNewContext(readFileSync(new URL('../../../public/asr-capture-worklet.js',import.meta.url),'utf8'),{
    sampleRate:44100,
    AudioWorkletProcessor:class {port={postMessage(data){if(typeof data!=='string') n.queue.push(data);}};},
    registerProcessor(name,Processor){worklet=new Processor();},
  });
  const samples=Float32Array.from({length:44100*4.2+40},(_,i)=>i);
  for(let i=0;i<samples.length;i+=128) worklet.process([[samples.subarray(i,i+128)]]);
  worklet.port.onmessage({data:'finish'});
  assert.equal(n.queue.length,83);
  assert.equal(n.queue[79].length,2205);
  assert.equal(n.queue[80].length,4410);
  assert.equal(n.queue.at(-1).length,40);
  let at=0;
  for (const chunk of n.queue) for(const x of chunk) assert.equal(x,at++);
  assert.equal(at,samples.length);
  n.queue=[new Float32Array(800),new Float32Array(1600)];
  assert.equal(n.backlog,.15);
});

test('Tartil liest nur die unveränderte gespeicherte Referenz und verwirft beschädigte Kopien', async () => {
  const { savedReference } = await import('../asr/startup.js');
  const { createHash, webcrypto } = await import('node:crypto');
  if (!globalThis.crypto) globalThis.crypto = webcrypto;
  const bytes = new TextEncoder().encode('{"ayahs":[1]}');
  const ref = { path: 'ref', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  let deleted = 0;
  const storage = { get: async () => bytes, delete: async path => { assert.equal(path, 'ref'); deleted++; } };
  assert.deepEqual(await savedReference(storage, ref), { ayahs: [1] });
  assert.equal(deleted, 0);
  bytes[10] ^= 1;
  assert.equal(await savedReference(storage, ref), null);
  assert.equal(deleted, 1);
});

test('Stockende zusätzliche Lautprüfung blockiert den Wortvergleich nicht', async () => {
  const { optionalVerifier } = await import('../asr/startup.js');
  assert.equal(await optionalVerifier(Promise.resolve({bytes: 'ready'})), 'ready');
  await assert.rejects(optionalVerifier(new Promise(() => {}), 10), /nicht verfügbar/);
  await assert.rejects(optionalVerifier(Promise.resolve(null)), /nicht verfügbar/);
});

test('Vorbereitung kann nach blockiertem Worker, Initialisierungsfehler und Stillstand neu starten', async () => {
  const previous = globalThis.Worker;
  const nativeTimeout = globalThis.setTimeout;
  let timeout;
  try {
    globalThis.setTimeout = cb => { timeout = cb; return 0; };
    const n = new LiveSpeech();
    globalThis.Worker = class { constructor() { throw Error('blockiert'); } };
    await assert.rejects(n.preload(), /blockiert/);
    globalThis.Worker = class { postMessage() { throw Error('init'); } terminate() {} };
    await assert.rejects(n.preload(), /init/);
    globalThis.Worker = class { postMessage() {} terminate() {} };
    const stalled = n.preload();
    const old = n.worker;
    timeout();
    await assert.rejects(stalled, /antwortet nicht/);
    const retry = n.preload();
    old.onmessage({data:{type:'ready'}});
    assert.equal(n.ready,false);
    n.worker.onmessage({data:{type:'ready', hasVerifier:true}});
    await retry;
    assert.equal(n.ready,true);
    n.dispose();
  } finally { globalThis.setTimeout = nativeTimeout; globalThis.Worker = previous; }
});
