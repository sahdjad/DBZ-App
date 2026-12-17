// Pro Übung jede Ayah nur einmal zählen. Eine erfolgreiche gezielte Wiederholung
// entfernt ältere Hinweise für diese Ayah. Die Liste ist keine Fehlerbewertung.
export function reviewAyat(sessions, index) {
  const resolved = new Set();
  const counts = new Map();
  for (const s of sessions) {
    const seen = new Set();
    for (const id of [...(s.missedWords || []), ...(s.approximateWords || []), ...(s.wordIssues || []).map(x => x.word)]) {
      const [surah, ayah] = id.split(':').map(Number);
      const key = surah + ':' + ayah;
      if (!(index.surahAyat[surah - 1] >= ayah && ayah > 0) || seen.has(key) || resolved.has(key)) continue;
      seen.add(key);
      const count = (counts.get(key)?.count || 0) + 1;
      counts.set(key, {key, surah, ayah, count});
    }
    if (s.complete && s.scope?.kind === 'focused' && s.from === s.to &&
        !s.approximateWords?.length && !s.wordIssues?.length && s.counts.memory > 0 && !s.counts.missed && !s.counts.assisted && !s.counts.read && !s.hints && !s.ayahHints && !s.peeks) {
      const [n,a] = (s.from || '').split(':').map(Number);
      if (index.surahAyat[n - 1] >= a && a > 0) {
        const [from,to] = index.ayahRange(n,a,a);
        if (to - from === s.counts.memory) resolved.add(s.from);
      }
    }
  }
  return [...counts.values()].sort((a,b) => b.count - a.count);
}
