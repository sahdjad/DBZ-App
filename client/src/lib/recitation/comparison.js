// Gleiche Hafs-Zählung und Quelle wie beim Ayah-Player. Die URL wird erst
// nach dem Antippen geladen. Sie enthält nur die öffentliche Ayah-Nummer.
export const references = {
  ajmi: {edition:'ar.ahmedajamy',name:'Ahmad Al-Ajmi'},
  hudhaify: {edition:'ar.hudhaify',name:'Ali Al-Hudhaifi'},
};
export function referenceUrl(number, reciter) {
  if (!Number.isInteger(number) || number<1 || number>6236 || !Object.prototype.hasOwnProperty.call(references,reciter)) return null;
  return 'https://cdn.islamic.network/quran/audio/128/'+references[reciter].edition+'/'+number+'.mp3';
}

// Auch bereits erfolgreich wiederholte Stellen zählen für den Rückblick.
// Ein bestätigter Befund hat innerhalb einer Sitzung Vorrang vor Unsicherheit.
export function frequentWords(sessions,index) {
  const result=new Map(), seen=new Set();
  for (const session of sessions) {
    if (session.id && seen.has(session.id)) continue;
    if (session.id) seen.add(session.id);
    const confirmed=new Set([...(session.missedWords || []),...(session.wordIssues || []).map(x=>x.word)]);
    for (const id of new Set([...confirmed,...(session.approximateWords || [])])) {
      if (!/^\d+:\d+:\d+$/.test(id)) continue;
      const [surah,ayah,word]=id.split(':').map(Number);
      if (!ayah || !(index.surahAyat[surah-1]>=ayah) || !word) continue;
      const [from,to]=index.ayahRange(surah,ayah,ayah);
      if (word>to-from) continue;
      const row=result.get(id) || {id,surah,ayah,word,count:0,uncertain:0};
      if (confirmed.has(id)) row.count++;
      else row.uncertain++;
      result.set(id,row);
    }
  }
  return [...result.values()].filter(r=>r.count>=2).sort((a,b)=>b.count-a.count);
}
