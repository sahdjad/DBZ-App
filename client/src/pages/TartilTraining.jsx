import { useState, useEffect, useRef, useMemo } from 'react';
import { Mic, Award, Play, Square } from 'lucide-react';
import { Button } from '../components/ui.jsx';
import { useSessions } from '../lib/recitation/useSessions.js';
import { progress, trainingRound, practicePlan, focusRounds, intervals } from '../lib/recitation/training.js';
import { reviewAyat, isCleanReview } from '../lib/recitation/review.js';
import { referenceUrl, references, frequentWords } from '../lib/recitation/comparison.js';
import { issueLabels } from '../lib/recitation/liveTracker.js';
import { soundLabels, soundCategory, soundCategoryLabels } from '../lib/asr/liveModel.js';

export default function TartilTraining({index,owner,surahName,begin,clips,setClips,previous}) {
  const key='tartil-goal-'+owner;
  const [goal,setGoal]=useState(()=>{
    try {return Number(localStorage.getItem(key)) || 5;} catch {return 5;}
  });
  const chosen=useRef(false);
  const {list,error}=useSessions(owner);
  const [weak,setWeak]=useState(!!previous?.weak);
  const [surah,setSurah]=useState(previous?.surah || 1);
  const [length,setLength]=useState(previous?.length || 1);
  useEffect(()=>{
    if (list && !previous && !chosen.current) setSurah(Number(list[0]?.from?.split(':')[0]) || 1);
  },[list,previous]);
  const stats=useMemo(()=>progress(list || []),[list]);
  const rows=useMemo(()=>reviewAyat(list || [],index),[list,index]);
  const plan=useMemo(()=>practicePlan(list || [],index),[list,index]);
  const focus=useMemo(()=>focusRounds(list || [],index),[list,index]);
  const frequent=useMemo(()=>frequentWords(list || [],index),[list,index]);
  const available=[...new Set(rows.map(r=>r.surah))];
  const options=weak ? available : Array.from({length:114},(_,i)=>i+1);
  const selected=options.includes(surah)?surah:options[0];
  const badges=[stats.streak>=3 && '3 Tage in Folge',stats.activeDays>=5 && '5 von 7 Tagen',stats.words>=100 && '100 Wörter in 7 Tagen'].filter(Boolean);
  function start() {
    const round=trainingRound(weak?list:null,index,selected,length,previous?.surah===selected?previous.ayah:null);
    if(!round) return;
    const label=surahName(selected)+' · '+round.ayah+(round.last===round.ayah?'':'–'+round.last);
    begin({...round,label});
  }
  return <div className="space-y-4">
    <section className="pb-4 border-b border-line">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-body font-semibold">Tagesziel</h3>
        <select aria-label="Tagesziel" className="bg-transparent min-h-11 text-mint-light font-medium" value={goal}
          onChange={e=>{setGoal(+e.target.value);try{localStorage.setItem(key,e.target.value);}catch{/* nur diese Sitzung */}}}>
          {[1,3,5,10,15,20,30,45,60].map(n=><option key={n} value={n}>{n} Min.</option>)}
        </select>
      </div>
      {list ? <>
        <div className="text-subhead text-sage">{Math.floor(stats.today/60)} Min. {stats.today%60} s heute {stats.today>=goal*60 && '· Ziel erreicht'}</div>
        <div className="h-2 bg-line rounded-full mt-2 overflow-hidden"><div className="h-full bg-mint-light" style={{width:Math.min(100,stats.today/(goal*60)*100)+'%'}} /></div>
        <div className="grid grid-cols-3 gap-2 my-3">
          {[[stats.streak,'Tage in Folge'],[stats.sessions,'Übungen · 7 Tage'],[stats.words,'Auswendig erkannte Wörter · 7 Tage']].map(([value,label])=>
            <div key={label}><div className="text-title2 font-semibold">{value}</div><div className="text-caption text-sage-muted">{label}</div></div>)}
        </div>
        {badges.map(b=><div key={b} className="flex items-center gap-1 text-mint-light text-footnote"><Award size={16}/>{b}</div>)}
        <p className="text-caption text-sage-muted">Aus bis zu 200 gespeicherten Übungen mit erkannten Wörtern. Das Ziel gilt auf diesem Gerät.</p>
      </> : <p role="status">{error?'Verlauf nicht erreichbar. Zufallsübungen bleiben verfügbar.':'Verlauf wird geladen …'}</p>}
    </section>
    {list && error && <p className="text-footnote text-sage">Letzter verfügbarer Stand. Der Verlauf ist möglicherweise unvollständig.</p>}
    {!!focus.length && <FocusPractice groups={focus} begin={begin} surahName={surahName}/>}
    {list && <PracticePlan plan={plan} begin={begin} surahName={surahName}/>}
    {!!frequent.length && <details className="border-b border-line pb-2">
      <summary className="cursor-pointer min-h-11 py-3 font-semibold">Häufige Wortabweichungen · {frequent.length}</summary>
      <p className="text-caption text-sage">Auch nach erfolgreicher Wiederholung. Pro Wort und Übung einmal gezählt.</p>
      {frequent.slice(0,10).map(({id,surah,ayah,word,count,uncertain})=>{
        const [from,to]=index.ayahRange(surah,ayah,ayah);
        const label=surahName(surah)+' · Ayah '+ayah;
        return <button key={id} type="button" disabled={!begin} className="block text-left py-3 w-full min-h-11"
          onClick={()=>begin({kind:'focused',from,to,surah,ayah,label,reviewWords:[word],test:true,length:1})}>
          <span className="block text-subhead font-medium">{label} · Wort {word}</span>
          <span className="text-footnote text-sage">{count}× Abweichung{uncertain?' · '+uncertain+'× unsicher':''} · Ayah üben ›</span>
        </button>;
      })}
    </details>}
    <h3 className="text-body font-semibold">Selbsttest</h3>
    <div className="flex gap-2 rounded-xl bg-elevated p-1">
      {['Zufall','Wiederholen'].map((name,i)=><button type="button" className={'flex-1 rounded-lg min-h-11 text-subhead '+(weak===!!i?'bg-mint text-onaccent font-semibold':'text-sage')} aria-pressed={weak===!!i} key={name} onClick={()=>setWeak(!!i)}>{name}</button>)}
    </div>
    {selected ? <div className="flex gap-3">
      <label className="flex-1 min-w-0 text-footnote text-sage">Sure
        <select className="input w-full mt-1 min-h-11" value={selected} onChange={e=>{chosen.current=true; setSurah(+e.target.value);}}>
          {options.map(n=><option key={n} value={n}>{n} · {surahName(n)}</option>)}
        </select>
      </label>
      <label className="text-footnote text-sage">Max. Ayat
        <select className="input mt-1 min-h-11" value={length} onChange={e=>setLength(+e.target.value)}>
          {Array.from({length:15},(_,i)=><option key={i+1}>{i+1}</option>)}
        </select>
      </label>
    </div> : <p className="text-footnote">{error?'Verlauf nicht verfügbar.':list?'Keine offenen Stellen im Verlauf.':'Verlauf wird geladen …'}</p>}
    <p className="text-footnote text-sage">{weak?'Häufige Abweichungen haben Vorrang.':'Der Startvers wird beim Start ausgelost.'} Der Text bleibt zunächst verdeckt. Experimentelle Lauthinweise erscheinen nur bei ausreichender Sicherheit.</p>
    <label className="flex items-start gap-3 min-h-11 text-subhead">
      <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={clips} onChange={e=>setClips(e.target.checked)}/>
      <span>Stellen nachhören<span className="block text-caption text-sage-muted">Nur für diese Runde. Bis zu acht kurze Ausschnitte bleiben bis zum Schließen der Auswertung im Arbeitsspeicher.</span></span>
    </label>
    <Button className="w-full" disabled={!selected || !begin} onClick={start}><Mic size={17}/>Runde starten</Button>
  </div>;
}

const prompts={
  wrong_word:'Achte besonders auf die Wortwahl.',
  omitted_word:'Verbinde die Wörter vor und nach der Lücke langsam.',
  added_word:'Übe den Übergang ohne zusätzliches Wort.',
  skipped_passage:'Lies den Abschnitt einmal langsam, dann auswendig.',
  missed:'Wiederhole den Vers ohne Hilfe.',
};
const focusLabels={wrong_word:'Wortwahl',omitted_word:'Auslassungen',added_word:'Zusätzliche Wörter'};
function FocusPractice({groups,begin,surahName}) {
  const [choice,choose]=useState(null);
  const {kind,count,rounds}=groups.find(g=>g.kind===choice) || groups[0];
  const [first,...queue]=rounds.map(r=>({...r,label:surahName(r.surah)+' · Ayah '+r.ayah}));
  return <section className="space-y-2 border-b border-line pb-4">
    <h3 className="font-semibold text-body">Dein Übungsschwerpunkt</h3>
    {groups.length>1 ? <div className="flex flex-wrap gap-x-4">
      {groups.map(g=><button type="button" className={'min-h-11 text-subhead '+(kind===g.kind?'text-mint-light underline underline-offset-4 font-semibold':'text-sage')}
        key={g.kind} onClick={()=>choose(g.kind)} aria-pressed={kind===g.kind}>{focusLabels[g.kind]}</button>)}
    </div> : <p className="font-medium text-mint-light">{focusLabels[kind]}</p>}
    <p className="text-footnote text-sage">In {count} Übungen der letzten 14 Tage erkannt. {prompts[kind]}</p>
    <p className="text-subhead">{first.label}{queue.length>0 && ' und '+queue.length+' weitere'}</p>
    <Button className="w-full" disabled={!begin} onClick={()=>begin({...first,queue})}>
      <Mic size={17}/> {rounds.length===1?'Ayah gezielt üben':rounds.length+' Ayat gezielt üben'}
    </Button>
  </section>;
}
function PracticePlan({plan,begin,surahName}) {
  const {due,later,clean,previous,done}=plan;
  const tasks=due.slice(0,3);
  const title=r=>surahName(r.surah)+' · Ayah '+r.ayah;
  const rounds=tasks.map(({round})=>({...round,label:title(round)}));
  const next=later[0];
  return <section className="pb-4 border-b border-line space-y-3">
    <h3 className="font-semibold text-body">Dein Lernplan</h3>
    {tasks.length>0 && <>
      <div className="divide-y divide-line">
        {tasks.map(({key,word,count,kind,round},i)=><button type="button" className="block text-left w-full py-3 first:pt-0" key={key}
          disabled={!begin} onClick={()=>begin(rounds[i])}>
          <span className="flex items-center justify-between gap-2 font-semibold text-subhead">
            {title(round)}<span className="font-medium text-mint-light">Üben ›</span>
          </span>
          <span className="block text-footnote text-sage mt-1">{round.stage
            ? 'Wiederholung '+round.stage+' von '+intervals.length+' · Auswendig ohne Hilfe'
            : 'Wort '+word+' · Abweichung in '+count+' Übungen. '+prompts[kind]}</span>
        </button>)}
      </div>
      <Button className="w-full" disabled={!begin} onClick={()=>begin({...rounds[0],queue:rounds.slice(1)})}>
        <Mic size={17}/>{tasks.length===1?'Ayah üben':'Selbsttest starten · '+tasks.length+' Ayat'}
      </Button>
      {due.length>tasks.length && <p className="text-caption text-sage">Weitere fällige Ayat nach dieser Runde · {due.length-tasks.length}</p>}
    </>}
    {next && <p className="text-footnote text-sage">Als Nächstes {next.days===1?'morgen':'in '+next.days+' Tagen'} · {title(next.round)}</p>}
    {!tasks.length && !next && <p className="text-footnote text-sage">{done?'Deine geplanten Wiederholungen sind abgeschlossen.':'Sobald dasselbe Wort in zwei Übungen auffällt, bekommst du hier eine passende Übung.'}</p>}
    <details className="text-footnote text-sage">
      <summary className="cursor-pointer min-h-11 py-3">{clean} {clean===1?'Versübung':'Versübungen'} ohne Hilfe · letzte 7 Tage</summary>
      <p>Vorwoche · {previous} erfolgreiche Versübungen. Abgeschlossene Lernfolgen · {done}.</p>
      <p className="mt-2">Es zählen vollständige Einzelversübungen aus dem Gedächtnis ohne Hinweise oder offene Stellen. Nach einer erfolgreichen Übung folgen Kontrollen nach 1, 3 und 7 Tagen. Bei einer erneuten Abweichung beginnt die Folge von vorn.</p>
    </details>
  </section>;
}

export function NextPractice({tracker,begin,onTraining,saving}) {
  const {queue,stage}=tracker.scope;
  const [next,...rest]=queue || [];
  const summary=tracker.summary();
  const clean=isCleanReview(summary,tracker.index);
  return <div className="space-y-2">
    {stage!=null && <p className="text-footnote text-sage">{!clean?'Für den nächsten Schritt übe die Ayah noch einmal auswendig ohne Hilfe.':
      stage===intervals.length?'Lernfolge abgeschlossen.':stage===0?'Nächste Wiederholung morgen.':'Nächste Wiederholung in '+intervals[stage]+' Tagen.'}</p>}
    {next && <Button className="w-full" disabled={saving} onClick={()=>begin({...next,queue:rest})}>Weiter · {next.label}</Button>}
    <Button variant={next?'ghost':undefined} className="w-full" disabled={saving} onClick={onTraining}>{stage!=null?'Zum Lernplan':'Nächste Runde'}</Button>
  </div>;
}

export function SoundReview({tracker,clips}) {
  const active=useRef(null);
  const [reciter,setReciter]=useState('ajmi');
  const [playing,setPlaying]=useState(null);
  const [error,setError]=useState(null);
  const stop=()=>{
    active.current?.();
    active.current=null;
    setPlaying(null);
  };
  useEffect(()=>{
    const hide=()=>{if(document.hidden) stop();};
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      document.removeEventListener('visibilitychange',hide);
      active.current?.();
      active.current=null;
    };
  },[]);
  const play=async (g,own)=>{
    const key=(own?'own':'ref')+g;
    stop();
    setError(null);
    if(playing===key) return;
    let dispose;
    const finish=failed=>{
      if (active.current!==dispose) return;
      stop();
      if(failed) setError(g);
    };
    setPlaying(key);
    try {
      if (!own) {
        const player=new Audio();
        dispose=active.current=()=>{
          player.onended=player.onerror=null;
          player.pause();
          player.removeAttribute('src');
          player.load();
        };
        player.onended=()=>finish(false);
        player.onerror=()=>finish(true);
        player.src=referenceUrl(tracker.index.ayahNo[g],reciter);
        await player.play();
      } else {
        const samples=clips.clips.get(g);
        const ctx=new (window.AudioContext || window.webkitAudioContext)();
        dispose=active.current=()=>ctx.close().catch(()=>{});
        const buffer=ctx.createBuffer(1,samples.length,16000);
        buffer.copyToChannel(samples,0);
        const source=ctx.createBufferSource();
        source.buffer=buffer;
        source.connect(ctx.destination);
        source.onended=()=>finish(false);
        await ctx.resume();
        if(active.current===dispose) source.start();
      }
    } catch {
      if(dispose) finish(true);
      else {setPlaying(null);setError(g);}
    }
  };
  const entries=[...new Set([...tracker.issues.keys(),...tracker.soundRules.keys(),
    ...tracker.approximate,...(clips?.clips.keys() || [])])].sort((a,b)=>a-b);
  if (!entries.length) return null;
  const control=(g,own,label)=>{
    const current=playing===(own?'own':'ref')+g;
    return <button type="button" className="inline-flex items-center gap-1 min-h-11 font-medium text-mint-light"
      aria-pressed={current} onClick={()=>play(g,own)}>
      {current?<Square size={15}/>:<Play size={15}/>}{current?'Stopp · '+(own?'Ich':'Referenz'):label}
    </button>;
  };
  const row=g=>{
    const issue=tracker.issues.get(g);
    const categories=new Set([...(tracker.soundRules.get(g) || [])].map(soundCategory));
    const samples=clips?.clips.get(g);
    return <div key={g} className="pt-3">
      <div className="flex flex-wrap gap-2 font-semibold items-center">
        <span>{tracker.index.verseKey(g)} · Wort {tracker.index.pos[g]}</span>
        {issue && <span className="text-status-absent">{issueLabels[issue.kind]}</span>}
        {!issue && !categories.size && <span className="text-sage">Unsicher</span>}
        {[...categories].map(c=><span key={c} className={'text-footnote tartil-label-'+c}>{soundCategoryLabels[c]}</span>)}
      </div>
      {issue?.expected && <dl className="grid grid-cols-2 mt-3 text-center">
        <div><dt className="text-caption text-sage">Erwartet</dt>
          <dd className="text-2xl leading-loose text-brand"><bdi lang="ar" dir="rtl">{issue.expected}</bdi></dd></div>
        <div className="border-l border-line"><dt className="text-caption text-sage">Mögliche Lesung</dt>
          {issue.candidate?<dd className="text-2xl leading-loose text-status-late"><bdi lang="ar" dir="rtl">{issue.candidate}</bdi></dd>
            :<dd className="text-sage py-3">{issue.kind==='omitted_word'?'Ausgelassen':'Nicht eindeutig'}</dd>}</div>
      </dl>}
      {tracker.soundWords.has(g) && <bdi lang="ar" dir="rtl" className="block text-2xl leading-loose">{tracker.soundWords.get(g)}</bdi>}
      <p className="text-footnote text-sage whitespace-pre-line">{tracker.soundDetails.get(g) || soundLabels[tracker.pronunciation.get(g)]}</p>
      <div className="flex gap-x-6 flex-wrap">
        {samples && control(g,true,'Ich · '+Math.ceil(samples.length/16000)+' s')}
        {control(g,false,'Ayah anhören')}
      </div>
      {error===g && <p role="alert" className="text-footnote">Wiedergabe fehlgeschlagen. Für die Referenz ist Internet nötig.</p>}
    </div>;
  };
  return <section className="border-y border-line py-3 space-y-2 text-subhead">
    <h3 className="font-semibold">Wortvergleich</h3>
    <label className="flex items-center justify-between gap-2 text-footnote text-sage">Referenz
      <select className="bg-transparent min-h-11 text-mint-light" value={reciter}
        onChange={e=>{stop();setError(null);setReciter(e.target.value);}}>
        {Object.entries(references).map(([id,r])=><option key={id} value={id}>{r.name}</option>)}
      </select>
    </label>
    {tracker.soundRules.size>0 && <p className="text-footnote text-sage">Die farbigen Lauthinweise sind experimentell und zählen nicht als Wortfehler.</p>}
    {row(entries[0])}
    {entries.length>1 && <details onToggle={e=>{if(!e.currentTarget.open) stop();}}>
      <summary className="py-3 cursor-pointer min-h-11 font-medium">Weitere Stellen ({entries.length-1})</summary>
      <div className="divide-y divide-line">{entries.slice(1).map(row)}</div>
    </details>}
    <p className="text-caption text-sage">Die Erkennung kann sich irren. Der Vergleich bleibt nur für diese Übung sichtbar.</p>
  </section>;
}
