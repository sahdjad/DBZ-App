#!/usr/bin/env bash
# Lokaler Vergleich mit den öffentlichen 002120.mp3 von EveryAyah.
set -euo pipefail
if [[ $# != 5 ]]; then
  echo "Aufruf: $0 lite.onnx v5.onnx Alafasy.mp3 Husary.mp3 Minshawy.mp3" >&2
  exit 2
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
samples=()
for source in "$3" "$4" "$5"; do
  for rate in 1.0 1.25 1.45; do
    file="$work/${#samples[@]}.raw"
    ffmpeg -nostdin -loglevel error -i "$source" -af "aformat=channel_layouts=mono,atempo=$rate,adelay=300:all=1,apad=pad_dur=1" -ar 16000 -f f32le "$file"
    samples+=("$file")
  done
done
# Abbruch mitten im Wort und zwei künstliche Auslassungen in Alafasys Aufnahme.
node --input-type=module - "$work" <<'JS'
import fs from 'node:fs';
const path=process.argv[2];
const a=fs.readFileSync(path+'/0.raw');
for(const [file,x,y] of [['cut8',8260],['cut9',9440],['skip7',6790,7600],['skip9',8590,10080]]) {
  fs.writeFileSync(path+'/'+file+'.raw',Buffer.concat([a.subarray(0,x*64),y?a.subarray(y*64):Buffer.alloc(64000)]));
}
JS
VERIFIER="$2" node "$(dirname "$0")/tartil-benchmark.mjs" "$1" "${samples[@]}" "$work"/{cut8,cut9,skip7,skip9}.raw >"$work/report"
node --input-type=module - "$work/report" <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
const rows=fs.readFileSync(process.argv[2],'utf8').trim().split('\n').map(line=>JSON.parse(line));
assert.equal(rows.length,13);
for(const [i,r] of rows.entries()){
  console.log(i+1,r.firstMs,r.counts.memory,r.wordIssues,r.approximateWords);
  assert.equal(r.from,'2:120');
  assert.equal(r.to,'2:120');
  if (i<9) {
    assert.equal(r.counts.memory,31);
    assert.deepEqual(r.approximateWords,[]);
    assert.deepEqual(r.wordIssues,[]);
  }
}
assert.equal(rows[9].counts.memory,7);
assert.equal(rows[10].counts.memory,8);
for (const [i,word] of [[11,'2:120:7'],[12,'2:120:9']]) {
  const r=rows[i];
  assert.equal(r.counts.memory,30);
  assert.deepEqual(r.approximateWords,[]);
  assert.deepEqual(r.wordIssues,[{word,kind:'omitted_word'}]);
}
JS
