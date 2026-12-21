#!/usr/bin/env bash
# Lokale Schnittproben mit Alafasy (EveryAyah). Keine Nutzeraufnahmen.
set -euo pipefail
export LC_ALL=C
if [[ $# != 6 ]]; then
  echo "Aufruf: $0 lite.onnx v5.onnx 002102.mp3 002120.mp3 002124.mp3 002136.mp3" >&2
  exit 2
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for i in 3 4 5 6; do
  args=()
  if [[ $i == 4 || $i == 6 ]]; then
    args=(-af 'aformat=channel_layouts=mono,atempo=1.0,adelay=300:all=1,apad=pad_dur=1')
  fi
  ffmpeg -nostdin -loglevel error -i "${!i}" "${args[@]}" -ar 16000 -ac 1 -f f32le "$work/$i.raw"
done
node --input-type=module - "$work" <<'JS'
import fs from 'node:fs';
const path=process.argv[2];
const read=i=>fs.readFileSync(path+'/'+i+'.raw');
const [a,b,c,d]=[3,4,5,6].map(read);
const cut=(x,start,end)=>x.subarray(64*start,end==null?undefined:64*end);
const pause=ms=>Buffer.alloc(64*ms);
const cases=[];
function add(verse,name,marks,...parts) {
  fs.writeFileSync(path+'/probe'+String(cases.length).padStart(2,'0')+'.raw',Buffer.concat(parts));
  cases.push({verse,name,marks});
}
// 2:102, Wort 12 durch die letzte Wortform aus 2:124 ersetzen.
const wrong=[cut(a,0,12200),cut(c,23800),pause(1200)];
add(102,'Stopp',[-12],...wrong);
add(102,'Weiterlesen',[-12],...wrong,cut(a,13500,17400));
add(102,'Neuer Anlauf',[],...wrong,cut(a,10700,17400));
add(102,'Zwei ausgelassen',[8,9],cut(a,0,8340),cut(a,9440,17800),pause(950));
const attempt=pause(2660);
cut(c,24040).copy(attempt);
add(102,'Direkte Korrektur',[],cut(a,0,12120),pause(100),attempt,pause(400),cut(a,12120,17800),pause(950));
// 2:120, einzelne Auslassungen und ein Austausch neben sehr kurzen Wörtern.
for (const [n,start,end] of [[6,5580,6790],[8,7600,8590],[10,10080,10540],[12,11700,12280]]) {
  const before=cut(b,0,start);
  const after=cut(b,end,15700);
  add(120,'Lücke '+n,[n],before,after,pause(950));
  if (n<10) continue;
  const substitute=[before,pause(80),cut(a,9440,10600)];
  add(120,'Austausch '+n,[-n],...substitute,pause(80),after,pause(950));
  add(120,'Korrektur '+n,[],...substitute,pause(420),cut(b,start,15700),pause(950));
}
add(120,'Kurzes Wort 11',[11],cut(b,0,10540),cut(b,11700,15700),pause(950));
// 2:136, identische Wortpaare vor und nach der Lücke.
for (const [n,again,start,end,stop] of [[6,5540,8900,9890,16790],[18,22240,25740,26760,32500]]) {
  add(136,'Lücke '+n,[n],cut(d,0,start),cut(d,end,stop),pause(950));
  add(136,'Wiederholung '+n,[],cut(d,0,start),cut(d,again,stop),pause(950));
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
const counts=[11,14,15,14,16,15,14,15,15,16,15,15,16,15,9,10,21,22];
assert.equal(counts.length,cases.length);
for (const [i,{verse,name,marks}] of cases.entries()) {
  const r=rows[i];
  const id='2:'+verse;
  console.log(id,name,r.counts.memory,r.wordIssues,r.approximateWords);
  assert.equal(r.from,id);
  assert.equal(r.to,id);
  assert.equal(r.counts.memory,counts[i]);
  assert.deepEqual(r.wordIssues,marks.map(n=>({word:id+':'+Math.abs(n),kind:n<0?'wrong_word':'omitted_word'})));
  assert.deepEqual(r.approximateWords,[]);
}
JS
