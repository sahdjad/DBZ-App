import { useState, useEffect, useRef } from 'react';
import { Mic, Award, Play, Square } from 'lucide-react';
import { Button } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { progress, trainingRound, nextPractice } from '../lib/recitation/training.js';
import { reviewAyat } from '../lib/recitation/review.js';
import { soundLabels } from '../lib/asr/liveModel.js';

export default function TartilTraining({index,owner,surahName,begin,clips,setClips,previous}) {
  const key='tartil-goal-'+owner;
  const [goal,setGoal]=useState(()=>{
    try {return Number(localStorage.getItem(key)) || 5;} catch {return 5;}
  });
  const chosen=useRef(false);
  const [list,setList]=useState(null);
  const [error,setError]=useState(false);
  const [weak,setWeak]=useState(!!previous?.weak);
  const [surah,setSurah]=useState(previous?.surah || 1);
  const [length,setLength]=useState(previous?.length || 1);
  useEffect(()=>{
    let active=true;
    api.get('/recitation-sessions?limit=200').then(d=>{
      if(!active) return;
      setList(d.sessions);
      if(!previous && !chosen.current) setSurah(Number(d.sessions[0]?.from?.split(':')[0]) || 1);
    }).catch(()=>{if(active)setError(true);});
    return ()=>{active=false;};
  },[]);
  const stats=progress(list || []);
  const rows=reviewAyat(list || [],index);
  const suggestion=nextPractice(rows,index);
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
    {suggestion && <section className="pb-4 border-b border-line">
      <h3 className="font-semibold">Heute wiederholen</h3>
      <p className="mt-1 mb-3 text-subhead text-sage">{surahName(suggestion.round.surah)} · Ayah {suggestion.round.ayah} · Wort {suggestion.word}<br/>
        Abweichung in {suggestion.count} Übungen. Lies die Ayah einmal auswendig und ohne Hilfe.</p>
      <Button variant="outline" className="w-full" disabled={!begin} onClick={()=>begin({...suggestion.round,
        label:surahName(suggestion.round.surah)+' · '+suggestion.round.ayah})}>Ayah üben</Button>
    </section>}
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

export function SoundReview({tracker,clips}) {
  const audio=useRef(null);
  const [playing,setPlaying]=useState(null);
  const [error,setError]=useState(false);
  useEffect(()=>()=>{
    const ctx=audio.current;
    audio.current=null;
    ctx?.close().catch(()=>{});
  },[]);
  const play=async g=>{
    const old=audio.current;
    audio.current=null;
    old?.close().catch(()=>{});
    setError(false);
    setPlaying(null);
    if(playing===g) return;
    let ctx;
    try {
      const samples=clips.clips.get(g);
      ctx=new (window.AudioContext || window.webkitAudioContext)();
      audio.current=ctx;
      const buffer=ctx.createBuffer(1,samples.length,16000);
      buffer.copyToChannel(samples,0);
      const source=ctx.createBufferSource();
      source.buffer=buffer;
      source.connect(ctx.destination);
      source.onended=()=>{
        if(audio.current!==ctx) return;
        audio.current=null;
        setPlaying(null);
        ctx.close().catch(()=>{});
      };
      setPlaying(g);
      await ctx.resume();
      if(audio.current===ctx) source.start();
    } catch {
      if(ctx && audio.current!==ctx) return;
      audio.current=null;
      ctx?.close().catch(()=>{});
      setError(true);
      setPlaying(null);
    }
  };
  const entries = [...new Set([...tracker.pronunciation.keys(),...(clips?.clips.keys() || [])])];
  if (!entries.length) return null;
  return <section className="space-y-2 text-subhead">
    <h3 className="font-semibold">Stellen prüfen</h3>
    {tracker.pronunciation.size>0 && <p className="text-footnote text-sage">Experimentelle Lauthinweise zum Nachprüfen. Sie zählen nicht als Wortfehler.</p>}
    {error && <p role="alert">Wiedergabe fehlgeschlagen. Bitte erneut versuchen.</p>}
    {entries.map(g=><div key={g} className="flex items-center justify-between gap-2">
      <div>
      <span className="font-medium">{tracker.index.verseKey(g)} · Wort {tracker.index.pos[g]}</span>
      {tracker.pronunciation.has(g) && <p className="text-footnote text-sage">{tracker.soundDetails.get(g) || soundLabels[tracker.pronunciation.get(g)]}</p>}
      </div>
      {clips?.clips.has(g) && <button className="inline-flex items-center gap-2 min-h-11 text-mint-light font-medium shrink-0" onClick={()=>play(g)}>
        {playing===g ? <><Square size={16}/>Stopp</> : <><Play size={16}/>Nachhören · {Math.ceil(clips.clips.get(g).length/16000)} s</>}
      </button>}
    </div>)}
  </section>;
}
