#!/usr/bin/env bash
# Öffentliche Alafasy-Aufnahmen von EveryAyah, lokal und ohne Audio-Upload.
set -euo pipefail
if [[ $# != 4 ]]; then
  echo "Aufruf: $0 lite.onnx v5.onnx 006038.mp3 011006.mp3" >&2
  exit 2
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
samples=()
for source in "$3" "$4"; do
  file="$work/${#samples[@]}"
  ffmpeg -nostdin -loglevel error -i "$source" -af 'adelay=300:all=1' -ar 16000 -ac 1 -f f32le "$file.raw"
  # Abbruch nach 7,2 Sekunden im gemeinsamen Teil, dann eine Sekunde Pause.
  node --input-type=module - "$file" <<'JS'
import fs from 'node:fs';
const path=process.argv[2];
const prefix=fs.readFileSync(path+'.raw').subarray(0,7200*64);
fs.writeFileSync(path+'-cut.raw',Buffer.concat([prefix,Buffer.alloc(64000)]));
JS
  samples+=("$file.raw" "$file-cut.raw")
done
VERIFIER="$2" node "$(dirname "$0")/tartil-benchmark.mjs" "$1" "${samples[@]}" >"$work/report"
node --input-type=module - "$work/report" <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
const rows=fs.readFileSync(process.argv[2],'utf8').trim().split('\n').map(line=>JSON.parse(line));
assert.equal(rows.length,4);
for(const [i,r] of rows.entries()){
  const cut=i%2===1;
  const verse=cut?null:i===0?'6:38':'11:6';
  console.log(i+1,r.previewMs,r.firstMs,r.from,r.counts.memory);
  assert.ok(r.previewMs>0 && r.previewMs<=3500);
  if(cut) assert.equal(r.firstMs,null);
  else assert.ok(r.firstMs>r.previewMs);
  assert.equal(r.from,verse);
  assert.equal(r.to,verse);
  assert.equal(r.counts.memory,cut?0:i===0?22:16);
  assert.equal(r.counts.missed,0);
  assert.equal(r.suspected,0);
  assert.deepEqual(r.approximateWords,[]);
  assert.deepEqual(r.wordIssues,[]);
}
JS
