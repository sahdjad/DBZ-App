#!/usr/bin/env bash
# Öffentliche Alafasy-Aufnahmen von EveryAyah. Alles läuft lokal.
set -euo pipefail
export LC_ALL=C
if [[ $# != 5 ]]; then
  echo "Aufruf: $0 lite.onnx v5.onnx 011006.mp3 006038.mp3 062001.mp3" >&2
  exit 2
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for i in 3 4 5; do
  filters=adelay=300:all=1
  if [[ $i == 5 ]]; then filters="aformat=channel_layouts=mono,atempo=1.0,$filters"; fi
  ffmpeg -nostdin -loglevel error -i "${!i}" -af "$filters" -ar 16000 -ac 1 -f f32le "$work/$i.raw"
done
node --input-type=module - "$work" <<'JS'
import fs from 'node:fs';
const path=process.argv[2];
const read=i=>fs.readFileSync(path+'/'+i+'.raw');
const silence=ms=>Buffer.alloc(ms*64);
const cases=[];
// Schnitte in Millisekunden. Die Wortzahlen beziehen sich auf die Ausschnitte.
for (const [file,verse,start,end,word,total] of [
  [3,'11:6',8380,9290,6,10], [4,'6:38',8460,9040,6,8], [5,'62:1',5260,6020,9,12],
]) {
  const audio=read(file);
  const clip=(a,b)=>audio.subarray(a*64,b*64);
  const add=(name,count,...parts)=>{
    const i=String(cases.length).padStart(2,'0');
    fs.writeFileSync(path+'/probe'+i+'.raw',Buffer.concat([...parts,silence(1300)]));
    cases.push({verse,name,count});
  };
  const shared=clip(0,start);
  add('gemeinsam',0,shared);
  for(const fraction of [.35,.72]) {
    add('abgebrochen '+fraction,0,clip(0,Math.floor(start+fraction*(end-start))));
  }
  add('fremdes Wort',0,shared,silence(200),read(3).subarray(10400*64,11800*64));
  add('Wortende',word,clip(0,end));
  add('Ausklang',word,clip(0,end+120));
  add('Pause davor',total,shared,silence(2000),clip(start,end+4800));
  add('Pause danach',total,clip(0,end),silence(2000),clip(end,end+4800));
  add('von vorn',total,shared,silence(700),clip(0,end+4800));
  add('mitten im Wort',total,shared,silence(700),clip(1800,end+4800));
}
fs.writeFileSync(path+'/cases.json',JSON.stringify(cases));
JS
VERIFIER="$2" node "$(dirname "$0")/tartil-benchmark.mjs" "$1" "$work"/probe*.raw >"$work/report"
node --input-type=module - "$work" <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
const path=process.argv[2];
const cases=JSON.parse(fs.readFileSync(path+'/cases.json'));
const rows=fs.readFileSync(path+'/report','utf8').trim().split('\n').map(line=>JSON.parse(line));
assert.equal(rows.length,cases.length);
for (const [i,{verse,name,count}] of cases.entries()) {
  const r=rows[i];
  console.log(verse,name,r.firstMs,r.counts.memory);
  assert.equal(r.from,count?verse:null);
  assert.equal(r.to,r.from);
  assert.equal(r.counts.memory,count);
  assert.equal(r.counts.missed,0);
  assert.equal(r.suspected,0);
  assert.deepEqual(r.wordIssues,[]);
  assert.deepEqual(r.approximateWords,[]);
  if (!count) assert.equal(r.firstMs,null);
  if (name==='Pause davor') assert.ok(r.firstMs>0 && r.firstMs<12000);
}
JS
