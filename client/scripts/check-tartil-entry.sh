#!/usr/bin/env bash
# Lokaler Test mit zwei öffentlichen Aufnahmen. Keine Mikrofon- oder Kontodaten.
set -euo pipefail
if [[ $# != 4 ]]; then
  echo "Aufruf: $0 lite.onnx v5.onnx 062002.mp3 062005.mp3" >&2
  exit 2
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
samples=()
for source in "$3" "$4"; do
  for delay in 0 300 700 1500; do
    file="$work/${#samples[@]}.raw"
    # Erst Mono mischen, dann die gesamte Spur verzögern. Bei Stereo erzeugt
    # adelay ohne all=1 sonst versehentlich ein Echo auf nur einem Kanal.
    ffmpeg -nostdin -loglevel error -i "$source" -af "aformat=channel_layouts=mono,adelay=$delay:all=1,apad=pad_dur=1" -ar 16000 -f f32le "$file"
    samples+=("$file")
  done
done
VERIFIER="$2" node "$(dirname "$0")/tartil-benchmark.mjs" "$1" "${samples[@]}" > "$work/report"
node --input-type=module - "$work/report" <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
const rows=fs.readFileSync(process.argv[2],'utf8').trim().split('\n').map(line=>JSON.parse(line));
assert.equal(rows.length,8);
for (const [i,r] of rows.entries()) {
  const verse = i<4?'62:2':'62:5';
  const label = verse+' · '+[0,300,700,1500][i%4]+' ms Vorlauf';
  console.log(label,r.firstMs,r.counts.memory);
  assert.equal(r.from,verse,label);
  assert.equal(r.to,verse,label);
  assert.equal(r.counts.memory,i<4?21:23,label);
  assert.equal(r.counts.missed,0,label);
  assert.deepEqual(r.wordIssues,[],label);
  assert.deepEqual(r.approximateWords,[],label);
}
JS
