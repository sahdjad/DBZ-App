import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {modelCached} from '../asr/liveModel.js';

test('Service Worker entfernt alte persönliche Lesezeichen und speichert nur allgemeine Lesedaten',async()=>{
  const events={},removed=[],waiting=[];
  const caches={keys:async()=>[],open:async()=>({delete:async key=>removed.push(key)})};
  const origin='https://example.test';
  const self={location:{origin},clients:{claim(){}},addEventListener:(name,fn)=>{events[name]=fn;}};
  runInNewContext(readFileSync(new URL('../../../public/sw.js',import.meta.url),'utf8'),{self,caches,URL});
  events.activate({waitUntil:p=>waiting.push(p)});
  await Promise.all(waiting);
  assert.deepEqual(removed,['/api/quran/me']);
  for (const path of ['/api/quran/me','/api/quran/me?x=1','/api/auth/me','/api/recitation-sessions?limit=200']) {
    events.fetch({request:{method:'GET',url:origin+path},respondWith:()=>assert.fail(path)});
  }
});

test('Vorladeprüfung liest nur die Dateinamen der installierten Modelle',async()=>{
  const files=['tilawa-v3-lite-c16-l256-int8@1/model.onnx','reference/ref-v3.json','tilawa-v5-word-microscope-int8@1/model.onnx'];
  globalThis.caches={open:async()=>({keys:async()=>files.map(f=>({url:'https://example.test/ort/cache/'+f}))})};
  assert.equal(await modelCached(),true);
  files.pop();
  assert.equal(await modelCached(),false);
});
