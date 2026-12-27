import { useState, useEffect, useRef } from 'react';
import { waveform } from '../lib/reviewSound.js';
import { mmss } from '../lib/recording.js';

export default function ReviewWave({ player, url, index, mark }) {
  const [values,setValues] = useState(null);
  const [time,setTime] = useState(0);
  const task = useRef(null);
  useEffect(() => {
    const el = player.current;
    const update = () => setTime(el.currentTime);
    update();
    el.addEventListener('timeupdate',update);
    return () => { el.removeEventListener('timeupdate',update); task.current?.abort(); };
  },[player]);
  const load = async () => {
    const controller = new AbortController();
    task.current = controller;
    setValues('loading');
    try {
      const result = await waveform(url,player.current.duration,controller.signal);
      if (!controller.signal.aborted) setValues(result);
    } catch { if (!controller.signal.aborted) setValues('failed'); }
  };
  const duration = player.current?.duration;
  return <>
    <div className="flex items-center justify-between flex-wrap gap-x-3 text-footnote text-mint-light dark:text-mint">
      {mark && <button className="min-h-11 font-semibold" type="button" onClick={()=>{
        const el = player.current;
        el.pause();
        mark(index, Math.floor(el.currentTime));
      }}>Zeitmarke einfügen · <span data-noi18n>{mmss(Math.floor(time))}</span></button>}
      {!values && <button type="button" className="min-h-11" onClick={load}>Wellenform anzeigen</button>}
      {values === 'loading' && <span role="status">Wellenform wird geladen …</span>}
      {values === 'failed' && <span role="status">Wellenform nicht verfügbar</span>}
    </div>
    {Array.isArray(values) && Number.isFinite(duration) && duration > 0 &&
      <div className="relative h-12 rounded-lg focus-within:ring-2 focus-within:ring-mint">
        <svg aria-hidden="true" className="h-full w-full" viewBox="0 0 240 48" preserveAspectRatio="none">
          {values.map((v,i)=><rect key={i} x={i*3} y={23-21*v} width="2" height={2+42*v} rx="1" fill="currentColor"
            className={i/values.length <= time/duration ? 'text-mint-light dark:text-mint' : 'text-sage-muted opacity-50'}/>)}
        </svg>
        <input aria-label="Wiedergabeposition" aria-valuetext={mmss(time)} type="range" min="0" max={duration} step="0.1" value={time}
          className="absolute inset-0 w-full h-full opacity-0" onChange={e=>{player.current.currentTime=Number(e.target.value);setTime(Number(e.target.value));}} />
      </div>}
  </>;
}
