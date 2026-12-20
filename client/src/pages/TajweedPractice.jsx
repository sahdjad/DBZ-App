import { useState } from 'react';
import { fetchPage } from '../lib/mushafPages.js';
import { verseWords } from '../lib/recitation/similarAyat.js';
import { practiceRules } from '../lib/recitation/tajweedPractice.js';

export default function TajweedPractice({index, surah, ayah}) {
  const [groups,setGroups] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(false);
  const load = async () => {
    if (busy || groups) return;
    setBusy(true);
    setError(false);
    try {
      const page = await fetchPage(index.pageOfAyah(surah,ayah));
      const words = verseWords(page,[surah,ayah]);
      const [from,to] = index.ayahRange(surah,ayah,ayah);
      if (words.length !== to-from) throw Error('Wortzuordnung unklar');
      setGroups(practiceRules(words));
    } catch { setError(true); }
    finally { setBusy(false); }
  };
  return <details className="text-footnote text-sage" onToggle={e=>{ if (e.currentTarget.open) load(); }}>
    <summary className="cursor-pointer min-h-11 py-3 font-medium text-mint-light">Tadschwīd üben · {surah}:{ayah}</summary>
    <p className="text-caption text-sage-muted">Beispiele aus dem Text der letzten Ayah. Deine Aussprache wurde hier nicht bewertet.</p>
    {busy && <p role="status">Text wird geladen …</p>}
    {error && <button className="min-h-11" onClick={load}>Text erneut laden</button>}
    {groups?.length===0 && <p>Keine eindeutigen Beispiele für Ghunna mit Schadda oder Qalqala mit Sukūn gefunden.</p>}
    {groups?.map(({name,examples,tip})=><div key={name} className="mt-3">
      <strong className="text-ivory">{name}</strong>
      <p>{tip}</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1">
        {examples.map(({word,number})=><span key={number} className="inline-flex items-center gap-2">
          <span className="text-caption text-sage-muted">Wort {number}</span>
          <bdi lang="ar" dir="rtl" className="text-2xl leading-loose text-ivory">{word}</bdi>
        </span>)}
      </div>
    </div>)}
  </details>;
}
