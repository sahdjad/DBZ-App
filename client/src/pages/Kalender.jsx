import { useSchoolData } from '../lib/useSchoolData.js';
import LoadError from '../components/LoadError.jsx';
import { useEffect, useMemo, useState, useRef } from 'react';
import { ChevronLeft, ChevronRight, CalendarDays, GraduationCap, Clock, Plus, Trash2, X, Rss, Copy, RefreshCw, Users, School, Check } from 'lucide-react';
import AppLayout from '../components/AppLayout.jsx';
import { api, peek } from '../lib/api.js';
import { Card, Button, Spinner, SkeletonRows, useToast, Segmented } from '../components/ui.jsx';
import { useAuth } from '../lib/AuthContext.jsx';
import { dateKey, monthGrid, calendarUrl } from '../lib/calendarRange.js';

const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const key = dateKey;
const sameDay = (a, b) => key(a) === key(b);
const mondayIndex = (d) => (d.getDay() + 6) % 7;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

const CATS = {
  exam: { label: 'Prüfung', color: '#A44162' },
  holiday: { label: 'Ferien / Feiertag', color: '#0D9488' },
  dbz: { label: 'DBZ', color: '#15653F' },
  personal: { label: 'Privat', color: '#7C3AED' },
  school: { label: 'Schule', color: '#2563EB' },
  work: { label: 'Arbeit', color: '#B45309' },
  sport: { label: 'Sport', color: '#0D9488' },
  other: { label: 'Sonstiges', color: '#64748B' },
};
const SCHOOL_COLOR = '#15653F';
function eventColor(e) {
  if (['exam', 'holiday'].includes(e.category)) return CATS[e.category].color;
  if(e.cancelled)return '#b6402e';
  if(e.planKind==='meeting')return '#8055bd';
  if(e.planKind==='lesson')return '#137454';
  if (e.scope === 'class') return e.color || '#2563EB';
  if (e.scope === 'school') return SCHOOL_COLOR;
  if (e.type === 'lesson') return '#15653F';
  if (e.type === 'deadline') return '#B45309';
  return CATS[e.category]?.color || '#64748B';
}
function eventLabel(e) {
  const prefix = ['exam', 'holiday'].includes(e.category) ? CATS[e.category].label + ' · ' : '';
  if (e.scope === 'class') return prefix + `${e.className || 'Klasse'}${e.status === 'pending' ? ' · Vorschlag, wartet auf Bestätigung' : ''}`;
  if (e.scope === 'school') return prefix + 'DBZ – ganze Schule';
  if (e.type === 'lesson') return 'Unterricht';
  if (e.type === 'deadline') return 'Abgabefrist';
  return CATS[e.category]?.label || 'Termin';
}

export default function Kalender() {
  const toast = useToast();
  const { user } = useAuth();
  const [classes, setClasses] = useState(() => peek('/classes')?.classes ?? []);
  useEffect(() => { api.get('/classes').then((d) => setClasses(d.classes || [])).catch(() => {}); }, []);
  const today = useMemo(() => new Date(), []);
  const cacheKey='dbz-calendar-'+user.id;
  const targetDate=new URLSearchParams(location.hash.split('?')[1]).get('datum');
  const stored=useMemo(()=>{try{return JSON.parse(sessionStorage.getItem(cacheKey))||{};}catch{return {};}},[cacheKey]);
  const initial=targetDate||stored.date;
  const start=/^\d{4}-\d{2}-\d{2}$/.test(initial)&&Number.isFinite(Date.parse(initial))?new Date(initial+'T00:00:00'):today;
  const touch=useRef(null);
  const [query,search]=useState(''),[hidden,hide]=useState(Array.isArray(stored.hidden)?stored.hidden:[]);
  const [view, setView] = useState(targetDate?'month':stored.view||'month'); // month | week | day | year
  const [cursor, setCursor] = useState(() => new Date(start.getFullYear(), start.getMonth(), start.getDate()));
  const [selected, setSelected] = useState(() => new Date(start.getFullYear(), start.getMonth(), start.getDate()));
  const [editing, setEditing] = useState(null); // Termin-Objekt oder {} für neu
  const [subOpen, setSubOpen] = useState(false);
  const [filters,setFilters]=useState(false);

  // Sichtbarer Bereich je Ansicht
  const range = useMemo(() => {
    if (view === 'day') return { from: cursor, to: cursor };
    if (view === 'week') {
      const start = addDays(cursor, -mondayIndex(cursor));
      return { from: start, to: addDays(start, 6) };
    }
    if (view === 'year') {
      return { from: new Date(cursor.getFullYear(), 0, 1), to: new Date(cursor.getFullYear(), 11, 31) };
    }
    return monthGrid(cursor); // 6-Wochen-Raster
  }, [view, cursor]);

  const { data, error, reload } = useSchoolData(calendarUrl(range), true);
  useEffect(()=>{try{sessionStorage.setItem(cacheKey,JSON.stringify({view,hidden,date:key(view==='month'?selected:cursor)}));}catch{/* Privater Modus */}},[cacheKey,view,cursor,selected,hidden]);
  const events = useMemo(()=>data?.events?.filter(e=>!hidden.includes(e.scope||e.type)&&[e.title,e.note,e.className].join(' ').toLowerCase().includes(query.trim().toLowerCase())),[data,hidden,query]);
  const byDate = useMemo(() => {
    const m = {};
    (events || []).forEach((e) => { (m[e.date] ||= []).push(e); });
    for(const entries of Object.values(m))entries.sort((a,b)=>Number(!!b.allDay)-Number(!!a.allDay)||(a.time||'').localeCompare(b.time||''));
    return m;
  }, [events]);

  const move = (delta) => {
    if (view === 'day') setCursor(addDays(cursor, delta));
    else if (view === 'week') setCursor(addDays(cursor, delta * 7));
    else if (view === 'year') setCursor(new Date(cursor.getFullYear() + delta, cursor.getMonth(), 1));
    else { const next = new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1); setCursor(next); setSelected(next); }
  };
  const changeView = next => {
    if (view === 'month') setCursor(selected);
    else if (next === 'month') setSelected(cursor);
    setView(next);
  };
  const goToday = () => { setCursor(new Date()); setSelected(new Date()); };

  const title = useMemo(() => {
    if (view === 'year') return String(cursor.getFullYear());
    if (view === 'day') return cursor.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    if (view === 'week') {
      const start = addDays(cursor, -mondayIndex(cursor));
      const end = addDays(start, 6);
      return `${start.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })} – ${end.toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' })}`;
    }
    return cursor.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
  }, [view, cursor]);

  const openNew = (date) => setEditing({ date: key(date || (view === 'month' ? selected : cursor)), category: 'personal', allDay: true, scope: 'personal' });
  const openEdit = (e) => { if (e.editable) setEditing({ ...e,date:e.originalDate||e.date }); };
  const decide = async (e, approve) => {
    try {
      await api.post(`/events/${e.id}/decide`, { approve });
      toast.push(approve ? 'Termin bestätigt – die Klasse wurde benachrichtigt' : 'Vorschlag abgelehnt', 'success');
      reload();
    } catch (err) { toast.push(err.message, 'error'); }
  };

  const save = async (form) => {
    try {
      if (form.id) await api.patch(`/events/${form.id}`, form);
      else await api.post('/events', form);
      toast.push('Gespeichert', 'success');
      setEditing(null);
      reload();
    } catch (err) { toast.push(err.message, 'error'); }
  };
  const remove = async (id) => {
    try { await api.del(`/events/${id}`); toast.push('Gelöscht', 'success'); setEditing(null); reload(); }
    catch (err) { toast.push(err.message, 'error'); }
  };

  return (
    <AppLayout title="Kalender" wide>
      {/* iPad quer/Mac: Monat links, gewählter Tag rechts (Split-Ansicht) */}
      <div className={view === 'month' ? 'calendar-split items-start' : ''}>
      <Card className="dbz-calendar p-2 sm:p-5">
        {/* Kopfzeile: Monat groß, Blättern + Heute rechts, darunter die Ansicht */}
        <div className="school-calendar-head flex flex-wrap items-center gap-1 mb-3">
          <h2 className="text-lg sm:text-title2 break-words font-bold text-ivory capitalize mr-auto min-w-0 leading-tight">{title}</h2>
          <button onClick={goToday} className="text-subhead font-medium px-3 min-h-[44px] rounded-full text-mint-light dark:text-mint hover:bg-hover">Heute</button>
          <button onClick={() => move(-1)} className="grid place-items-center shrink-0 h-[44px] w-[44px] rounded-full text-mint-light dark:text-mint hover:bg-hover" aria-label="Zurück"><ChevronLeft size={22} /></button>
          <button onClick={() => move(1)} className="grid place-items-center shrink-0 h-[44px] w-[44px] rounded-full text-mint-light dark:text-mint hover:bg-hover" aria-label="Weiter"><ChevronRight size={22} /></button>
        </div>
        <Segmented className="w-full mb-3" options={[['year', 'Jahr'], ['month', 'Monat'], ['week', 'Woche'], ['day', 'Tag']]} value={view} onChange={changeView} />
        <div className="flex flex-wrap items-center gap-1 mb-2">
          <Button size="sm" variant="ghost" aria-expanded={filters} onClick={()=>setFilters(!filters)}>Kalender{hidden.length||query?' •':''}</Button>
          <Button size="sm" variant="ghost" onClick={() => setSubOpen((v) => !v)}><Rss size={15} /> Abo</Button>
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => openNew()}><Plus size={16} /> Termin</Button>
        </div>

        {filters&&<div className="mb-3">
          <input type="search" className="input" placeholder="Im Zeitraum suchen" value={query} onChange={e=>search(e.target.value)}/>
          <div className="flex flex-wrap gap-3 pt-2">{[['personal','Privat'],['class','Klasse'],['school','DBZ'],['lesson','Unterricht'],['deadline','Fristen']].map(([id,title])=><label className="py-2 text-subhead" key={id}><input type="checkbox" checked={!hidden.includes(id)} onChange={()=>hide(h=>h.includes(id)?h.filter(x=>x!==id):[...h,id])}/> {title}</label>)}</div>
          {query && events?.map(e=><button key={e.id+e.date} className="block min-h-11 text-left" onClick={()=>{setView('month');setSelected(new Date(e.date+'T00:00:00'));setCursor(new Date(e.date+'T00:00:00'));}}>{e.date} · {e.title}</button>)}
        </div>}
        {subOpen && <SubscribeCard onClose={() => setSubOpen(false)} />}

        {/* Raster sofort zeigen; Termine erscheinen, sobald sie da sind (kein Sprung) */}
        {error && <LoadError error={error} retry={reload} />}
        <div key={view+title} onTouchStart={e=>{touch.current=e.touches.length===1?e.touches[0]:null;}} onTouchEnd={e=>{const a=touch.current,b=e.changedTouches[0];touch.current=null;if(a&&b&&view!=='year'&&a.clientX>24&&Math.abs(a.clientX-b.clientX)>75&&Math.abs(a.clientY-b.clientY)<38)move(a.clientX>b.clientX?1:-1);}} aria-busy={!events && !error} className={`dbz-content-change transition-opacity duration-200 ${events ? '' : 'opacity-60'}`}>
            {view === 'month' && <MonthView cursor={cursor} setCursor={setCursor} today={today} selected={selected} setSelected={setSelected} byDate={byDate} onAdd={openNew} />}
            {view === 'week' && <WeekView cursor={cursor} today={today} byDate={byDate} onPick={(d) => { setCursor(d); setView('day'); }} onEvent={openEdit} />}
            {view === 'day' && <DayView onPick={setCursor} onDecide={decide} cursor={cursor} byDate={byDate} onEvent={openEdit} onAdd={openNew} />}
            {view === 'year' && <YearView cursor={cursor} today={today} byDate={byDate} onPickMonth={(m) => { setCursor(new Date(cursor.getFullYear(), m, 1)); setSelected(new Date(cursor.getFullYear(), m, 1)); setView('month'); }} />}
        </div>

        {filters&&<Legend events={events} />}
      </Card>

      {view === 'month' && (
        <Card className="p-4 sm:p-5 mt-4 calendar-agenda">
          <div className="agenda-date">
            <div>
              <p className="text-sm font-semibold text-mint-light">{selected.toLocaleDateString('de-DE',{ weekday:'long' })}</p>
              <h3 className="text-xl font-semibold">{selected.toLocaleDateString('de-DE',{ day:'numeric', month:'long' })}</h3>
            </div>
            <button type="button" className="grid place-items-center h-11 w-11 rounded-full bg-subtle text-mint-light shrink-0" aria-label="Termin hinzufügen" onClick={()=>openNew(selected)}><Plus size={21}/></button>
          </div>
          {error ? null : events ? <>
            <DayAgenda events={byDate[key(selected)] || []} onEvent={openEdit} onDecide={decide} />
            <Upcoming selected={selected} byDate={byDate} pick={day=>{setSelected(day);setCursor(day);}}/>
          </> : <SkeletonRows rows={2} className="mt-1" />}
        </Card>
      )}
      </div>

      {editing && <EventModal init={editing} user={user} classes={classes} onClose={() => setEditing(null)} onSave={save} onDelete={remove} />}
    </AppLayout>
  );
}

function Legend({ events }) {
  // Klassenfarben aus den geladenen Terminen (Leitung/Admin sehen so auf
  // einen Blick, bei welcher Klasse was stattfindet).
  const classColors = [...new Map((events || []).filter((e) => e.scope === 'class').map((e) => [e.className, e.color||eventColor(e)])).entries()];
  return (
    <div className="flex flex-wrap gap-3 mt-4 text-xs text-sage-muted">
      <span className="flex items-center gap-1.5"><Dot c="#15653F" /> Unterricht / DBZ (ganze Schule)</span>
      <span className="flex items-center gap-1.5"><Dot c="#B45309" /> Abgabefrist</span>
      <span className="flex items-center gap-1.5"><Dot c="#7C3AED" /> eigene Termine</span>
      {['exam','holiday'].filter(k => events?.some(e => e.category === k)).map(k =>
        <span key={k} className="flex items-center gap-1.5"><Dot c={CATS[k].color} /> {CATS[k].label}</span>)}
      {classColors.map(([name, c]) => <span key={name} className="flex items-center gap-1.5"><Dot c={c} /> {name}</span>)}
    </div>
  );
}
const Dot = ({ c }) => <span className="h-2 w-2 rounded-full" style={{ background: c }} />;

function MonthView({ cursor, setCursor, today, selected, setSelected, byDate, onAdd }) {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const start = addDays(first, -mondayIndex(first));
  const grid = Array.from({ length: Math.max(35,7*Math.ceil((mondayIndex(first)+new Date(cursor.getFullYear(),cursor.getMonth()+1,0).getDate())/7)) }, (_, i) => addDays(start, i));
  return (
    <div className="month-days grid grid-cols-7 gap-y-1">
      {WEEKDAYS.map((w) => <div key={w} className="text-center text-caption font-semibold text-sage-muted pb-2 border-b border-line/70 mb-1">{w}</div>)}
      {grid.map((d) => {
        const inMonth = d.getMonth() === cursor.getMonth();
        const evs = byDate[key(d)] || [];
        const isToday = sameDay(d, today);
        const isSel = sameDay(d, selected);
        return (
          <button key={key(d)} aria-current={isToday?'date':undefined} aria-pressed={isSel} aria-label={`${d.toLocaleDateString('de-DE')} · ${evs.length} Termine`} onDoubleClick={() => onAdd(d)} onClick={() => {setSelected(new Date(d));if(!inMonth)setCursor(new Date(d));}}
            className={['min-w-0 min-h-[3rem] md:min-h-[4.5rem] xl:min-h-[5rem] flex flex-col items-center pt-1 gap-1 transition-colors rounded-xl active:bg-hover hover:bg-hover/60',
              isSel ? 'bg-subtle/70 text-ivory' : inMonth ? 'text-ivory' : 'text-sage-muted/60'].join(' ')}>
            <span className={['h-8 w-8 grid place-items-center rounded-full text-[1.0625rem] tabular-nums font-medium',
              isToday ? 'bg-[#c8352d] text-white font-semibold' : isSel ? 'bg-ivory text-bg font-semibold' : ''].join(' ')}>{d.getDate()}</span>
            <span className="flex xl:hidden flex-wrap justify-center gap-0.5 px-1 h-1.5">
              {evs.slice(0, 4).map((e, i) => <span key={i} className="h-1.5 w-1.5 rounded-full" style={{ background: eventColor(e) }} />)}
            </span>
            <span className="hidden xl:block w-full min-w-0 px-1 pb-1">
              {evs.slice(0,2).map((e,i)=><span key={i} className="block truncate text-left text-xs pl-1 border-l-2" style={{borderColor:eventColor(e)}}>{e.title}</span>)}
              {evs.length>2&&<span className="text-xs">+{evs.length-2}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function WeekView({ cursor, today, byDate, onPick, onEvent }) {
  const start = addDays(cursor, -mondayIndex(cursor));
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return (
    <>
      {/* iPhone: Agenda – Tage untereinander, leere Tage kompakt */}
      <div className="school-week md:hidden divide-y divide-line/70 border-y border-line/70 -mx-4 sm:-mx-5">
        {days.map((d) => {
          const evs = byDate[key(d)] || [];
          const isToday = sameDay(d, today);
          return (
            <div key={key(d)} className="flex gap-3 px-4 sm:px-5 py-2.5">
              <button onClick={() => onPick(d)} className="w-11 min-h-11 self-start shrink-0 text-center leading-none pt-0.5" aria-label={`${d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })} öffnen`}>
                <span className={`block text-caption font-semibold uppercase ${isToday ? 'text-mint-light dark:text-mint' : 'text-sage-muted'}`}>{WEEKDAYS[mondayIndex(d)]}</span>
                <span className={`mt-1 mx-auto grid place-items-center h-8 w-8 rounded-full text-body font-semibold font-mono ${isToday ? 'bg-mint text-onaccent' : 'text-ivory'}`}>{d.getDate()}</span>
              </button>
              <div className="min-w-0 flex-1 space-y-1 self-center">
                {evs.length === 0 ? <span className="text-footnote text-sage-muted">Keine Termine</span> : evs.map((e, i) => <EventChip key={i} e={e} wrap onClick={() => onEvent(e)} />)}
              </div>
            </div>
          );
        })}
      </div>

      {/* iPad & Mac: sieben Spalten nebeneinander */}
      <div className="hidden md:grid grid-cols-7 border border-line/70 rounded-xl overflow-hidden divide-x divide-line/70">
        {days.map((d) => {
          const evs = byDate[key(d)] || [];
          const isToday = sameDay(d, today);
          return (
            <div key={key(d)} className={`min-h-[12rem] flex flex-col ${isToday ? 'bg-mint/[0.04]' : ''}`}>
              <button onClick={() => onPick(d)} className="px-2 pt-2 pb-1.5 text-left border-b border-line/60 hover:bg-hover/60">
                <div className={`text-caption font-semibold uppercase ${isToday ? 'text-mint-light dark:text-mint' : 'text-sage-muted'}`}>{WEEKDAYS[mondayIndex(d)]}</div>
                <div className={`mt-0.5 inline-grid place-items-center h-7 min-w-[1.75rem] px-1 rounded-full text-body font-semibold font-mono ${isToday ? 'bg-mint text-onaccent' : 'text-ivory'}`}>{d.getDate()}</div>
              </button>
              <div className="p-1.5 space-y-1 flex-1">
                {evs.map((e, i) => <EventChip key={i} e={e} wrap onClick={() => onEvent(e)} />)}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function DayView({ cursor, byDate, onEvent, onDecide,onPick }) {
  const events=byDate[key(cursor)]||[];
  const days=Array.from({length:7},(_,i)=>addDays(cursor,i-mondayIndex(cursor)));
  return <section>
    <div className="grid grid-cols-7 border-b border-line pb-3 mb-4">{days.map((d,i)=><button key={key(d)} className="text-center min-h-11" aria-pressed={sameDay(d,cursor)} onClick={()=>onPick(d)}>
      <span className="text-caption text-sage-muted">{WEEKDAYS[i]}</span>
      <span className={'grid place-items-center mx-auto w-8 h-8 rounded-full font-semibold '+(sameDay(d,cursor)?'bg-[#d33229] text-white':'')}>{d.getDate()}</span>
    </button>)}</div>
    <DayAgenda events={events} onEvent={onEvent} onDecide={onDecide}/>
  </section>;
}

function YearView({ cursor, today, byDate, onPickMonth }) {
  const year = cursor.getFullYear();
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
      {Array.from({ length: 12 }, (_, m) => {
        const first = new Date(year, m, 1);
        const start = addDays(first, -mondayIndex(first));
        const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
        return (
          <button key={m} onClick={() => onPickMonth(m)} className="rounded-lg border border-line p-2 hover:bg-hover text-left">
            <div className="text-sm text-ivory mb-1 capitalize">{first.toLocaleDateString('de-DE', { month: 'long' })}</div>
            <div className="grid grid-cols-7 gap-0.5">
              {cells.map((d) => {
                const inMonth = d.getMonth() === m;
                const has = (byDate[key(d)] || []).length > 0;
                const isToday = sameDay(d, today);
                return (
                  <span key={key(d)} className={`h-4 grid place-items-center text-[0.5625rem] rounded ${isToday ? 'bg-mint text-onaccent' : inMonth ? 'text-sage' : 'text-sage-muted/40'}`}>
                    <span className="relative">{d.getDate()}{has && inMonth && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 h-1 w-1 rounded-full bg-mint" />}</span>
                  </span>
                );
              })}
            </div>
          </button>
        );
      })}
    </div>
  );
}

function EventChip({ e, onClick, wrap = false }) {
  const c = eventColor(e);
  return (
    <button onClick={onClick} disabled={!e.editable} className={`school-event w-full text-left text-caption font-medium text-ivory rounded-md px-1.5 py-1 flex gap-1.5 hover:brightness-95 ${wrap ? 'items-start' : 'items-center truncate'}`} style={{ background: `${c}24`, boxShadow: `inset 2px 0 0 ${c}` }}>
      <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ background: c }} />
      <span className={wrap ? 'line-clamp-3 break-words' : 'truncate'}>{e.time && !e.allDay ? `${e.time} ` : ''}{e.scope === 'class' && e.className ? `${e.className}: ` : ''}{e.title}</span>
    </button>
  );
}

function Upcoming({selected,byDate,pick}) {
  const next=Object.keys(byDate).filter(date=>date>key(selected)).sort().slice(0,3);
  if (!next.length) return null;
  return <section className="border-t border-line pt-4 mt-2">
    <h4 className="text-sm font-semibold text-sage-muted">Nächste Termine</h4>
    {next.map(date=>{
      const day=new Date(date+'T12:00:00'), entries=byDate[date], first=entries[0];
      return <button key={date} type="button" className="agenda-next" onClick={()=>pick(day)}>
        <span className="text-center text-sm">{WEEKDAYS[mondayIndex(day)]}<strong className="block text-lg">{day.getDate()}.{day.getMonth()+1}.</strong></span>
        <span className="min-w-0 border-l-[3px] pl-3" style={{borderColor:eventColor(first)}}>
          <span className="block font-medium truncate">{first.title}</span>
          <span className="text-sm text-sage-muted">{first.allDay?'Ganztägig':first.time || eventLabel(first)}{entries.length>1?' · +'+(entries.length-1):''}</span>
        </span>
        <ChevronRight size={16} aria-hidden="true"/>
      </button>;
    })}
  </section>;
}

function DayAgenda({ events, onEvent, onDecide }) {
  if (events.length === 0) return <p className="py-6 text-center text-sage-muted text-subhead">Keine Termine an diesem Tag.</p>;
  return (
    <div className="divide-y divide-line">
      {events.map((e, i) => {
        const c = eventColor(e);
        const editable = !!e.editable;
        return (
          <div key={i} className="py-3 flex items-center gap-3">
          <button onClick={() => onEvent(e)} disabled={!editable}
            className={`min-w-0 flex-1 text-left flex items-center gap-3 ${editable ? 'hover:bg-hover rounded-lg px-1' : ''} ${e.status === 'pending' ? 'opacity-70' : ''}`}>
            {e.time&&!e.allDay?<span className="text-sm font-semibold tabular-nums pr-3 border-r-[3px] shrink-0" style={{borderColor:c}}>{e.time.split(/[–-]/)[0]}<small className="block font-normal text-sage-muted">{e.time.split(/[–-]/)[1]}</small></span>:<span className="grid place-items-center h-9 w-9 rounded-lg shrink-0" style={{ background: `${c}22`, color: c }}>
              {e.type === 'lesson' ? <GraduationCap size={18} /> : e.type === 'deadline' ? <Clock size={18} /> : e.scope === 'class' ? <Users size={18} /> : e.scope === 'school' ? <School size={18} /> : <CalendarDays size={18} />}
            </span>}
            <div className="min-w-0">
              <div className="text-body font-medium text-ivory break-words">{e.title}</div>
              <div className="text-footnote text-sage-muted">
                {eventLabel(e)}{e.allDay ? ' · ganztägig' : ''}{e.recurring ? ' · wiederkehrend' : ''}
                {e.note ? ` · ${e.note}` : ''}
              </div>
            </div>
          </button>
          {e.planId&&<a href={'#/schulplan?klasse='+encodeURIComponent(e.classId)+(e.planKind==='meeting'?'&tab=meeting':'')} className="min-h-11 inline-flex items-center text-mint-light text-sm">Zum Plan</a>}
          {e.canApprove && (
            <div className="flex gap-1 shrink-0">
              <Button size="sm" onClick={() => onDecide(e, true)}><Check size={15} /> Bestätigen</Button>
              <Button size="sm" variant="ghost" onClick={() => onDecide(e, false)}><X size={15} /></Button>
            </div>
          )}
          </div>
        );
      })}
    </div>
  );
}

const TEACHERS = ['klassenlehrer', 'vertretung'];
function scopeOptions(user, classes) {
  const opts = [['personal', 'Nur für mich (privat)']];
  if (TEACHERS.includes(user.role)) classes.forEach((c) => opts.push([`class:${c.id}`, `Für die Klasse ${c.name}`]));
  if (user.role === 'klassensprecher') classes.forEach((c) => opts.push([`class:${c.id}`, `Vorschlag für die Klasse ${c.name} (Lehrkraft bestätigt)`]));
  if (['leitung', 'super_admin'].includes(user.role)) opts.push(['school', 'Für die ganze Schule (alle Klassen, Lehrkräfte, Eltern)']);
  return opts;
}

function EventModal({ init, user, classes, onClose, onSave, onDelete }) {
  const scopeOpts = scopeOptions(user, classes);
  const [target, setTarget] = useState(init.scope === 'class' ? `class:${init.classId}` : init.scope === 'school' ? 'school' : 'personal');
  const [f, setF] = useState({
    id: init.id || null,
    title: init.title || '',
    date: init.date,
    allDay: init.allDay !== false,
    startTime: init.startTime || '',
    endTime: init.endTime || '',
    category: init.category || 'personal',
    reminders:init.reminders||[],
    note: init.note || '',
    repeat: init.recurring ? (init.recurrence?.freq || 'weekly') : 'none',
    until: init.recurrence?.until || '',
  });
  const set = (patch) => setF((x) => ({ ...x, ...patch }));

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = () => {
    const payload = {
      id: f.id, title: f.title, date: f.date, allDay: f.allDay,
      startTime: f.allDay ? null : f.startTime || null,
      endTime: f.allDay ? null : f.endTime || null,
      category: f.category, note: f.note, reminders:f.reminders,
      recurrence: f.repeat === 'none' ? null : { freq: f.repeat, until: f.until || null },
      ...(f.id ? {} : target.startsWith('class:') ? { scope: 'class', classId: target.slice(6) } : { scope: target }),
    };
    onSave(payload);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 grid place-items-center p-4" onClick={onClose}>
      <Card
        className="w-full max-w-md p-5 max-h-[88dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-modal-title"
      >
        <div className="flex items-center justify-between mb-3">
          <h3 id="event-modal-title" className="font-display text-lg text-ivory">{f.id ? 'Termin bearbeiten' : 'Neuer Termin'}</h3>
          <button onClick={onClose} className="text-sage hover:text-ivory" aria-label="Schließen"><X size={20} /></button>
        </div>
        <div className="space-y-3">
          {!f.id && scopeOpts.length > 1 && (
            <label className="block"><span className="text-sm text-sage">Für wen?</span>
              <select className="input mt-1" value={target} onChange={(e) => setTarget(e.target.value)}>
                {scopeOpts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              {target !== 'personal' && (
                <span className="block text-caption text-sage-muted mt-1">
                  {target === 'school'
                    ? 'Alle werden per Push benachrichtigt. Klassentermine der Lehrkräfte bleiben davon unberührt.'
                    : user.role === 'klassensprecher'
                      ? 'Die Lehrkraft bekommt den Vorschlag und muss ihn bestätigen, erst dann sieht ihn die Klasse.'
                      : 'Nur diese Klasse (Schüler, Eltern, Lehrkräfte) sieht den Termin und wird benachrichtigt.'}
                </span>
              )}
            </label>
          )}
          <label className="block"><span className="text-sm text-sage">Titel</span>
            <input className="input mt-1" value={f.title} onChange={(e) => set({ title: e.target.value })} autoFocus placeholder="z. B. Fußballtraining" /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="text-sm text-sage">Datum</span>
              <input type="date" className="input mt-1" value={f.date} onChange={(e) => set({ date: e.target.value })} /></label>
            <label className="block"><span className="text-sm text-sage">Kategorie</span>
              {target==='school'&&f.allDay&&f.category==='holiday'&&<span className="block text-status-late">Schulweit unterrichtsfrei. Kein Check-in, keine automatischen Fehlzeiten. Bestehende Gespräche bitte mit den Familien klären.</span>}
              <select className="input mt-1" value={f.category} onChange={(e) => set({ category: e.target.value })}>
                {Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{target !== 'personal' && k === 'personal' ? 'Termin' : v.label}</option>)}
              </select></label>
          </div>
          <label className="flex items-center gap-2 text-sm text-sage">
            <input type="checkbox" checked={f.allDay} onChange={(e) => set({ allDay: e.target.checked })} /> Ganztägig
          </label>
          {!f.allDay && (
            <div className="grid grid-cols-2 gap-3">
              <label className="block"><span className="text-sm text-sage">Von</span>
                <input type="time" className="input mt-1" value={f.startTime} onChange={(e) => set({ startTime: e.target.value })} /></label>
              <label className="block"><span className="text-sm text-sage">Bis</span>
                <input type="time" className="input mt-1" value={f.endTime} onChange={(e) => set({ endTime: e.target.value })} /></label>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="text-sm text-sage">Wiederholung</span>
              <select className="input mt-1" value={f.repeat} onChange={(e) => set({ repeat: e.target.value })}>
                <option value="none">Keine</option>
                <option value="daily">Täglich</option>
                <option value="weekly">Wöchentlich</option>
                <option value="monthly">Monatlich</option>
              </select></label>
            {f.repeat !== 'none' && (
              <label className="block"><span className="text-sm text-sage">Bis (optional)</span>
                <input type="date" className="input mt-1" value={f.until} onChange={(e) => set({ until: e.target.value })} /></label>
            )}
          </div>
          <fieldset><legend className="text-sm text-sage">Erinnerungen · maximal zwei{f.allDay?' · um 9 Uhr':''}</legend>
            <div className="grid grid-cols-2 gap-2">{[0,1].map(i=><select key={i} className="input" aria-label={'Erinnerung '+(i+1)} value={f.reminders[i]??''} onChange={e=>{const values=[...f.reminders];values[i]=e.target.value===''?null:Number(e.target.value);set({reminders:[...new Set(values.filter(x=>x!=null))]});}}>
              <option value="">Keine</option>{[[0,'Bei Beginn'],[5,'5 Min. vorher'],[15,'15 Min. vorher'],[30,'30 Min. vorher'],[60,'1 Std. vorher'],[120,'2 Std. vorher'],[1440,'1 Tag vorher'],[2880,'2 Tage vorher'],[10080,'1 Woche vorher']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>)}</div>
          </fieldset>
          <label className="block"><span className="text-sm text-sage">Notiz (optional)</span>
            <input className="input mt-1" value={f.note} onChange={(e) => set({ note: e.target.value })} /></label>
        </div>
        <div className="flex items-center gap-2 mt-5">
          {f.id && <Button variant="ghost" onClick={() => onDelete(f.id)}><Trash2 size={16} /></Button>}
          <div className="flex-1" />
          <Button variant="ghost" onClick={onClose}>Abbrechen</Button>
          <Button onClick={submit} disabled={!f.title.trim() || !f.date}>Speichern</Button>
        </div>
      </Card>
    </div>
  );
}

// Kalender-Abo: geheimen .ics-Link anzeigen, kopieren, in Apple/Google öffnen.
function SubscribeCard({ onClose }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { api.get('/me/calendar-token').then(setData).catch(() => setData({ error: true })); }, []);

  const copy = async () => {
    try { await navigator.clipboard.writeText(data.url); toast.push('Link kopiert', 'success'); }
    catch { toast.push('Kopieren nicht möglich – Link bitte markieren.', 'error'); }
  };
  const rotate = async () => {
    if (!window.confirm('Neuen Link erzeugen? Bereits eingerichtete Abos hören dann auf zu aktualisieren.')) return;
    setBusy(true);
    try { setData(await api.post('/me/calendar-token/rotate')); toast.push('Neuer Link erzeugt', 'success'); }
    catch (err) { toast.push(err.message, 'error'); }
    finally { setBusy(false); }
  };

  return (
    <div className="mb-4 rounded-xl border border-mint/30 bg-subtle/40 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-ivory font-medium flex items-center gap-2"><Rss size={16} className="text-mint" /> Kalender abonnieren</div>
          <p className="text-xs text-sage-muted mt-1 max-w-prose">
            Unterricht, Fristen und deine Termine erscheinen automatisch in deiner Kalender-App (Apple, Google, Samsung) und aktualisieren sich von selbst.
          </p>
        </div>
        <button onClick={onClose} className="text-sage hover:text-ivory" aria-label="Schließen"><X size={18} /></button>
      </div>

      {!data ? (
        <div className="mt-3"><Spinner /></div>
      ) : data.error ? (
        <p className="mt-3 text-sm text-status-absent">Link konnte nicht geladen werden.</p>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <input readOnly value={data.url} onFocus={(e) => e.target.select()} className="input flex-1 min-w-[220px] font-mono text-xs" />
            <Button size="sm" variant="outline" onClick={copy}><Copy size={16} /> Kopieren</Button>
            <Button as="a" href={data.webcal} size="sm"><CalendarDays size={16} /> In Kalender öffnen</Button>
            <Button size="sm" variant="ghost" onClick={rotate} disabled={busy}><RefreshCw size={16} /> Neu</Button>
          </div>
          <div className="text-caption text-sage-muted space-y-1">
            <p><span className="text-sage">iPhone/iPad:</span> „In Kalender öffnen" tippen → Abonnieren. Oder: Einstellungen → Kalender → Accounts → Account hinzufügen → Andere → Kalenderabo, Link einfügen.</p>
            <p><span className="text-sage">Google Kalender:</span> Am Computer: Weitere Kalender → Per URL → Link einfügen.</p>
            <p>Der Link ist persönlich – bitte nicht weitergeben. Bei Bedarf „Neu" drücken.</p>
          </div>
        </div>
      )}
    </div>
  );
}
