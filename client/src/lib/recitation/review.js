export function isCleanReview(s, index) {
  if (!s?.complete || !s.from || s.from !== s.to || s.scope?.kind !== 'focused' ||
      (s.scope.from && s.from !== s.scope.from) || (s.scope.to && s.to !== s.scope.to) ||
      s.missedWords?.length || s.approximateWords?.length || s.wordIssues?.length ||
      !s.counts?.memory || s.counts.missed || s.counts.assisted || s.counts.read ||
      s.hints || s.ayahHints || s.peeks) return false;
  const [surah,ayah] = s.from.split(':').map(Number);
  if (!(index.surahAyat[surah-1] >= ayah && ayah > 0)) return false;
  const [from,to] = index.ayahRange(surah,ayah,ayah);
  return to - from === s.counts.memory;
}

// Pro Übung jede Ayah nur einmal zählen. Eine erfolgreiche gezielte Wiederholung
// entfernt ältere Hinweise für diese Ayah. Die Liste ist keine Fehlerbewertung.
export function reviewAyat(sessions, index) {
  const resolved = new Set();
  const counts = new Map();
  for (const s of sessions) {
    const seen = new Set();
    const confirmed = new Set([...(s.missedWords || []), ...(s.wordIssues || []).map(x => x.word)]);
    for (const id of new Set([...confirmed, ...(s.approximateWords || [])])) {
      const [surah, ayah, word] = id.split(':').map(Number);
      const key = surah + ':' + ayah;
      if (!(index.surahAyat[surah - 1] >= ayah && ayah > 0) || resolved.has(key)) continue;
      const row = counts.get(key) || {key,surah,ayah,count:0,words:new Set(),frequency:new Map()};
      if (!seen.has(key)) row.count++;
      seen.add(key);
      const [from,to] = index.ayahRange(surah,ayah,ayah);
      if (Number.isInteger(word) && word>0 && word<=to-from) {
        row.words.add(word);
        const freq = row.frequency.get(word) || {deviations:0, uncertain:0};
        if (confirmed.has(id)) freq.deviations++;
        else freq.uncertain++;
        row.frequency.set(word,freq);
      }
      counts.set(key,row);
    }
    if (isCleanReview(s,index)) resolved.add(s.from);
  }
  return [...counts.values()].map(row=>({...row,words:[...row.words].sort((a,b)=>a-b)})).sort((a,b) => b.count - a.count);
}
