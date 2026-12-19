import { useState, useEffect } from 'react';
import { ChevronLeft, ChevronRight, Mic } from 'lucide-react';
import { Button, Segmented } from '../components/ui.jsx';
import { fetchPage } from '../lib/mushafPages.js';
import { comparisons, verseWords } from '../lib/recitation/similarAyat.js';

export default function SimilarAyat({index, surahName, begin}) {
  const [juz,setJuz] = useState(30);
  const [position,setPosition] = useState(0);
  const [hidden,setHidden] = useState(false);
  const [result,setResult] = useState(null);
  const [retry,setRetry] = useState(0);
  const pairs = comparisons[juz];
  const pair = pairs[position];
  const select = n => { setPosition(n); setHidden(false); };
  useEffect(()=>{
    let active=true;
    Promise.all(pair.map(async ref=>{
      const [s,a] = ref;
      const words=verseWords(await fetchPage(index.pageOfAyah(s,a)),ref);
      const [from,to]=index.ayahRange(s,a,a);
      if (words.length!==to-from) throw Error('Unvollständige Ayah');
      return words;
    })).then(text=>{if(active)setResult({pair,text});})
      .catch(()=>{if(active)setResult({pair,error:true});});
    return ()=>{active=false;};
  },[pair,index,retry]);

  return <>
    <Segmented className="w-full" options={[['30','30 · ʿAmma'],['29','29 · Tabārak']]} value={String(juz)}
      onChange={v=>{setJuz(Number(v));select(0);}} />
    <div className="flex items-center justify-between my-3 text-sage">
      <button className="w-11 h-11 grid place-items-center disabled:opacity-30" disabled={!position} aria-label="Vorheriges Paar" onClick={()=>select(position-1)}><ChevronLeft size={20}/></button>
      <span className="text-footnote font-medium tabular-nums" aria-live="polite">Paar {position+1} von {pairs.length}</span>
      <button className="w-11 h-11 grid place-items-center disabled:opacity-30" disabled={position===pairs.length-1} aria-label="Nächstes Paar" onClick={()=>select(position+1)}><ChevronRight size={20}/></button>
    </div>
    {result?.pair!==pair ? <p role="status">Ayat werden geladen …</p> : result.error ?
      <Button onClick={()=>{setResult(null);setRetry(n=>n+1);}}>Ayat erneut laden</Button> : <>
      <div className="divide-y divide-line border-y border-line">
        {pair.map(([s,a,marks],j)=>{
          const label=surahName(s)+' · '+s+':'+a;
          const [from,to]=index.ayahRange(s,a,a);
          return <section key={label} className="py-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-subhead font-semibold text-ivory">{label}</h4>
              {begin && <button className="inline-flex items-center gap-1 min-h-11 text-footnote text-mint font-semibold" aria-label={label+' üben'}
                onClick={()=>begin({kind:'focused',from,to,label,reviewWords:marks})}><Mic size={16}/> Üben</button>}
            </div>
            <p dir="rtl" lang="ar" className="font-arabic text-2xl leading-loose text-ivory pb-2">
              {result.text[j].map((word,i)=><span key={i}>{i>0?' ':''}{marks.includes(i+1) ?
                (hidden ? <span className="inline-block w-14 border-b border-mint" aria-label="Lücke" /> :
                  <span className="text-mint underline decoration-1 underline-offset-8">{word}</span>) : word}</span>)}
            </p>
          </section>;
        })}
      </div>
      <p className="text-footnote text-sage mt-4 mb-3">{hidden ? 'Ergänze die fehlenden Wörter aus dem Gedächtnis.' : 'Vergleiche die unterstrichenen Wörter. Welche gehören zu welcher Ayah?'}</p>
      <Button className="w-full" onClick={()=>setHidden(v=>!v)}>{hidden ? 'Lösung zeigen' : 'Unterschiede verdecken'}</Button>
      {!begin && <p className="mt-3 text-caption text-sage">Der Vergleich funktioniert ohne Mikrofon.</p>}
    </>}
  </>;
}
