import { reviewAyat } from './review.js';

// Lokale Kalendertage ohne Sommerzeit-Sprünge.
function day(date) {
  return Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()) / 86400000;
}

export function progress(list, now = new Date()) {
  const today = day(now);
  const days = new Set();
  const result = {today:0,week:0,words:0,activeDays:0,streak:0,sessions:0};
  for (const s of list) {
    const d = day(new Date(s.startedAt));
    const duration = Number(s.activeSec);
    if (!Number.isFinite(d) || d>today || !Number.isFinite(duration) || duration<=0 ||
        !(s.counts?.memory || s.counts?.read || s.counts?.assisted)) continue;
    days.add(d);
    if (d===today) result.today+=duration;
    if (d>=today-6) {
      result.week+=duration;
      result.words+=s.counts.memory || 0;
      result.sessions++;
    }
  }
  result.activeDays = [...days].filter(x=>x>=today-6).length;
  for (let d=days.has(today)?today:today-1;days.has(d);d--) result.streak++;
  return result;
}

// Eine Runde bleibt in einer Sure. Eindeutige Wortabweichungen vor
// unsicheren Stellen, bei Gleichstand die zuletzt gemeldete Stelle.
export function trainingRound(list,index,surah,length,previous,random=Math.random) {
  const size = index.surahAyat[surah-1];
  if (!size || !Number.isInteger(length) || length<1 || length>15) return null;
  let ayah;
  if (list) {
    const rows = reviewAyat(list,index).filter(r=>r.surah===surah);
    const score = row => [...row.frequency.values()].reduce((n,f)=>n+f.deviations,0);
    rows.sort((a,b)=>score(b)-score(a));
    const row = rows.find(r=>r.ayah!==previous) || rows[0];
    if (!row) return null;
    ayah=row.ayah;
  } else {
    const starts = Math.max(1,size-length+1);
    ayah=1+Math.floor(random()*starts);
    if (ayah===previous && starts>1) ayah=ayah%starts+1;
  }
  const last = Math.min(size,ayah+length-1);
  const [from,to] = index.ayahRange(surah,ayah,last);
  return {kind:'focused',from,to,test:true,ayah,last,surah,length,weak:!!list};
}

// Nur dieselbe bestätigte Stelle in mindestens zwei getrennten Übungen.
export function nextPractice(rows,index) {
  let best;
  for (const {surah,ayah,frequency} of rows) {
    for (const [word,{deviations}] of frequency) {
      if (deviations<2 || deviations<=(best?.count || 0)) continue;
      const [from,to]=index.ayahRange(surah,ayah,ayah);
      best={count:deviations,word,round:{kind:'focused',from,to,surah,ayah,last:ayah,
        weak:true,length:1,test:true,reviewWords:[word]}};
    }
  }
  return best;
}
