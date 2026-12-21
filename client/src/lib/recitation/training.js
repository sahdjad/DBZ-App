import { isCleanReview, reviewAyat } from './review.js';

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

// Aus der vorhandenen Historie ableiten. Kein separates Profil, keine Audiodaten.
// Nach der ersten sauberen Wiederholung folgen drei zeitversetzte Kontrollen.
export const intervals=[1,3,7];
export function practicePlan(list,index,now=new Date()) {
  const today=day(now), records=new Map(), seen=new Set();
  const recent=[...list].sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt));
  let clean=0, previous=0;
  for (const s of recent) {
    const d=day(new Date(s.startedAt));
    if (!Number.isFinite(d) || d>today || (s.id && seen.has(s.id))) continue;
    if (s.id) seen.add(s.id);
    if (isCleanReview(s,index)) {
      if (d>=today-6) clean++;
      else if (d>=today-13) previous++;
      const item=records.get(s.from);
      if (!item) continue;
      if (!item.active) { records.delete(s.from); continue; }
      if (d<item.due || item.done) continue;
      const interval=intervals[item.stage++];
      if (interval) item.due=d+interval;
      else item.done=true;
      continue;
    }
    const issues=new Map((s.wordIssues || []).map(x=>[x.word,x.kind]));
    for (const id of s.missedWords || []) if (!issues.has(id)) issues.set(id,'missed');
    for (const [id,kind] of issues) {
      const [surah,ayah,word]=id.split(':').map(Number);
      if (!(index.surahAyat[surah-1]>=ayah && ayah>0 && Number.isInteger(word) && word>0)) continue;
      const [from,to]=index.ayahRange(surah,ayah,ayah);
      if (word>to-from) continue;
      const key=surah+':'+ayah;
      let item=records.get(key);
      if (!item || item.done) item={key,surah,ayah,from,to,words:new Map()};
      const count=(item.words.get(word)?.count || 0)+1;
      item.words.set(word,{count,kind});
      if (count>=2) item.active=true;
      item.stage=0;
      item.done=false;
      item.due=d;
      records.set(key,item);
    }
  }
  const due=[],later=[];
  let done=0;
  for (const item of records.values()) {
    if (!item.active) continue;
    if (item.done) {done++;continue;}
    const words=[...item.words].sort((a,b)=>b[1].count-a[1].count);
    const [word,{count,kind}]=words[0];
    const {surah,ayah,from,to,stage,key}=item;
    const round={kind:'focused',from,to,surah,ayah,last:ayah,weak:true,length:1,test:true,
      reviewWords:words.map(([n])=>n),stage};
    const days=item.due-today;
    (days<=0?due:later).push({key,word,count,kind,round,days});
  }
  due.sort((a,b)=>b.count-a.count || a.days-b.days);
  later.sort((a,b)=>a.days-b.days);
  return {due,later,done,clean,previous};
}

// Ein Durchgang zählt je Fehlertyp und Ayah einmal. Offene Stellen
// bleiben bis zur nächsten sauberen Einzelversübung im Fokus.
export function focusRounds(list,index,now=new Date()) {
  const today=day(now);
  const recent=[...list].sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt));
  const seen=new Set(), resolved=new Set(), groups=new Map();
  for (const s of recent) {
    const d=day(new Date(s.startedAt));
    if (!Number.isFinite(d) || d>today || d<today-13 || (s.id && seen.has(s.id))) continue;
    if (s.id) seen.add(s.id);
    if (isCleanReview(s,index)) { resolved.add(s.from); continue; }
    const touched=new Set();
    for (const {word:id,kind} of s.wordIssues || []) {
      if (!['wrong_word','added_word','omitted_word'].includes(kind) || !/^\d+:\d+:\d+$/.test(id)) continue;
      const [surah,ayah,word]=id.split(':').map(Number);
      const key=surah+':'+ayah;
      if (resolved.has(key) || !(index.surahAyat[surah-1]>=ayah && ayah>0)) continue;
      const [from,to]=index.ayahRange(surah,ayah,ayah);
      if (word<1 || word>to-from) continue;
      if (!groups.has(kind)) groups.set(kind,{kind,count:0,verses:new Map()});
      const group=groups.get(kind);
      const item=group.verses.get(key) || {surah,ayah,from,to,words:new Set(),count:0};
      if (!touched.has(kind)) group.count++;
      if (!touched.has(kind+key)) item.count++;
      touched.add(kind); touched.add(kind+key);
      item.words.add(word);
      group.verses.set(key,item);
    }
  }
  return [...groups.values()].filter(g=>g.count>=2).sort((a,b)=>b.count-a.count).map(({kind,count,verses})=>({
    kind,count,rounds:[...verses.values()].sort((a,b)=>b.count-a.count).slice(0,3)
      .map(({surah,ayah,from,to,words})=>({kind:'focused',test:true,weak:true,from,to,surah,ayah,last:ayah,
        length:1,reviewWords:[...words].sort((a,b)=>a-b)}))
  }));
}
