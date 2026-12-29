import ReviewWave from '../components/ReviewWave.jsx';
import { mmss } from '../lib/recording.js';
import { useImperativeHandle, useRef, useEffect, useMemo, useState } from 'react';
import { RotateCcw, Download, EyeOff, Pin, ChevronLeft, ChevronUp, ChevronDown, Search, Mic, Inbox as InboxIcon, Clock } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import SameDayWarning from '../components/SameDayWarning.jsx';
import HomeworkOverview from '../components/HomeworkOverview.jsx';
import { api, peek } from '../lib/api.js';
import { filterQueue, groupByDay, nextOpen, dayLabel, isLate, isOpen } from '../lib/reviewQueue.js';
import { Card, Button, StatusBadge, Spinner, useToast, FileAttachment, Segmented, EmptyState } from '../components/ui.jsx';

const fmt = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '');

// Standard: Übersicht nach Schülern ("x von y" pro Woche). Die bisherige Liste
// aller Abgaben (mit Ausblenden) bleibt als zweiter Reiter erhalten.

// Aufnahme dauerhaft behalten (sonst gilt nach der Bewertung die Aufbewahrungsfrist).
function KeepToggle({ subId, file }) {
  const toast = useToast();
  const [on, setOn] = useState(Boolean(file.retainPermanently));
  const toggle = async () => {
    try { await api.post(`/submissions/${subId}/file/${file.id}/keep`, { keep: !on }); setOn(!on); toast.push(!on ? 'Aufnahme wird behalten' : 'Aufnahme folgt wieder der Aufbewahrungsfrist', 'success'); }
    catch (err) { toast.push(err.message, 'error'); }
  };
  return (
    <button type="button" onClick={toggle} aria-pressed={on} className={`mt-1 ml-3 inline-flex items-center gap-1 text-caption ${on ? 'text-mint-light dark:text-mint font-semibold' : 'text-sage-muted hover:text-ivory'}`}>
      <Pin size={13} /> {on ? 'Wird behalten' : 'Behalten'}
    </button>
  );
}

export default function Korrektur() {
  const [view, setView] = useState('inbox');
  // iPhone: in einer geöffneten Abgabe nur die Abgabe zeigen (ohne Reiter).
  const [focused, setFocused] = useState(false);
  return (
    <AppLayout title="Korrektur" wide>
      {!focused && <Segmented className="mb-5 w-full sm:w-auto" options={[['inbox', 'Abgaben'], ['students', 'Wochenübersicht']]} value={view} onChange={setView} />}
      {view === 'students'
        ? <HomeworkOverview canExtend renderSubmission={(sub, reload) => <ReviewCard sub={sub} onDone={reload} compact />} />
        : <Inbox onFocusChange={setFocused} />}
    </AppLayout>
  );
}

// Bewertungsformular: Ergebnis zuerst (zwei große Knöpfe), Note und
// Rückmeldung darunter, Einzelwerte nur bei Bedarf aufgeklappt.
const EMPTY_FORM = { outcome: 'passed', gradeLabel: '', feedbackText: '', shareWithParents: false, tajwid: '', pronunciation: '', fluency: '', memorization: '', errorCount: '' };
const SCORES = [['tajwid', 'Tajwid'], ['pronunciation', 'Aussprache'], ['fluency', 'Flüssigkeit'], ['memorization', 'Hifz'], ['errorCount', 'Fehler']];

function ReviewForm({ marker, sub, onSaved, saveLabel = 'Feedback freigeben' }) {
  const toast = useToast();
  const [form, setForm] = useState(() => ({
    ...Object.fromEntries(Object.keys(EMPTY_FORM).map((k) => [k, sub.review?.[k] ?? EMPTY_FORM[k]])),
    outcome: sub.status === 'revision_required' ? 'revision' : 'passed',
    revision: sub.revision ?? 0,
  }));
  const field = useRef(null);
  useImperativeHandle(marker, () => (index, seconds) => {
    const stamp = '[#' + index + ' · ' + mmss(seconds) + '] ';
    setForm(prev => ({ ...prev, feedbackText: (prev.feedbackText ? prev.feedbackText.trimEnd() + '\n' : '') + stamp }));
    field.current?.focus();
    requestAnimationFrame(() => { const el=field.current; if(el) el.setSelectionRange(el.value.length,el.value.length); });
  }, []);
  const [conflict, setConflict] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/submissions/${sub.id}/review`, form);
      toast.push('Bewertung gespeichert', 'success');
      onSaved();
    } catch (err) {
      if (err.status === 409) setConflict(err.message);
      else toast.push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <Segmented className="w-full" options={[['passed', 'Bestanden'], ['revision', 'Überarbeiten']]} value={form.outcome} onChange={(v) => setForm({ ...form, outcome: v })} />
      <label className="block">
        <span className="text-footnote font-medium text-sage">Rückmeldung an den Schüler</span>
        <textarea ref={field} className="input mt-1" rows={3} value={form.feedbackText} onChange={set('feedbackText')} placeholder="z. B. Schön gelesen, achte auf die Madd-Längen" />
      </label>
      <label className="flex min-h-11 items-center gap-3 cursor-pointer">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-mint"
          checked={form.shareWithParents} onChange={event => setForm({ ...form, shareWithParents: event.target.checked })} />
        <span className="min-w-0">
          <span className="block text-subhead font-medium text-ivory">Kommentar mit Eltern teilen</span>
          <span className="block text-footnote text-sage-muted">Verknüpfte Eltern sehen Status und Note. Den Text sehen sie nur mit Freigabe.</span>
        </span>
      </label>
      <label className="block">
        <span className="text-footnote font-medium text-sage">Note (optional)</span>
        <input className="input mt-1" value={form.gradeLabel} onChange={set('gradeLabel')} placeholder="z. B. sehr gut" />
      </label>
      <details className="group rounded-xl border border-line/60 bg-subtle/30 px-3 py-2">
        <summary className="cursor-pointer text-footnote font-medium text-sage list-none flex items-center justify-between min-h-9">
          Einzelbewertung (optional)
          <ChevronDown size={16} className="text-sage-muted transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 pb-1">
          {SCORES.map(([k, l]) => (
            <label key={k} className="block min-w-0">
              <span className="text-caption text-sage-muted">{l}</span>
              <input type="number" inputMode="numeric" className="input py-1.5" value={form[k]} onChange={set(k)} />
            </label>
          ))}
        </div>
      </details>
      {conflict ? <div role="alert" className="space-y-2">
        <p>{conflict} Kopiere bei Bedarf vorher deine Rückmeldung.</p>
        <Button onClick={() => window.location.reload()}>Neue Fassung laden</Button>
      </div> : <Button className="w-full sm:w-auto" onClick={save} loading={busy}>{saveLabel}</Button>}
    </div>
  );
}

// Zeitmarken und Abspieltempo bleiben nur im geöffneten Player.
function ReviewAudio({subId, file, index, mark}) {
  const player = useRef(null);
  const [loop, setLoop] = useState(null);
  const [speed, setSpeed] = useState(1);
  const [ready,setReady] = useState(false);
  const [error,setError] = useState(false);
  const url = `/api/submissions/${subId}/file/${file.id}`;
  return <section className="rounded-2xl bg-subtle px-3 pt-3 pb-1 min-w-0">
    <div className="flex items-center gap-2 mb-2">
      <Mic size={19} className="shrink-0 text-mint-light dark:text-mint"/>
      <div className="min-w-0 flex-1">
        <h4 className="font-semibold text-subhead text-ivory">Aufnahme {index}</h4>
        <div className="truncate text-caption text-sage-muted" data-noi18n>{file.originalName}</div>
      </div>
      <a href={url} download={file.originalName || true} aria-label="Auf dem Gerät speichern" className="grid place-items-center w-11 h-11 text-sage"><Download size={19}/></a>
    </div>
    <audio controls data-review="" ref={player} src={url} preload="metadata" className="w-full block h-11" aria-label={'Aufnahme '+index}
      onTimeUpdate={({currentTarget:el})=>{
        if(loop!==null && !el.paused && el.currentTime>=loop+5) el.currentTime=loop;
      }}
      onEnded={()=>setLoop(null)}
      onLoadedMetadata={()=>{setLoop(null);setReady(true);setError(false);}}
      onError={()=>{setError(true);setReady(false);}}
      onRateChange={e=>setSpeed(e.currentTarget.playbackRate)}
      onPlay={e=>{for(const other of document.querySelectorAll('audio[data-review]')) if(other!==e.currentTarget && !other.paused) other.pause();}}/>
    {ready && <ReviewWave key={url} player={player} url={url} index={index} mark={mark} />}
    {error && <p role="alert" className="text-sm text-status-absent">Aufnahme konnte nicht geladen werden.</p>}
    <div className="flex flex-wrap items-center justify-between gap-1 mt-1 text-sage text-footnote">
      <button type="button" className="inline-flex items-center gap-1 min-h-11 disabled:opacity-50" disabled={!ready}
        onClick={()=>{const el=player.current;el.currentTime=Math.max(0,el.currentTime-5);}}><RotateCcw size={16}/>5 Sek. zurück</button>
      <button type="button" className="min-h-11 px-2 rounded-xl aria-pressed:bg-card font-semibold" aria-pressed={loop!==null}
        disabled={!ready} onClick={()=>{
          const el=player.current;
          if(loop!==null)return setLoop(null);
          const start=Math.max(0,el.currentTime-5);
          setLoop(start);
          el.currentTime=start;
          el.play().catch(()=>setLoop(null));
        }}>{loop===null?'5 Sek. wiederholen':'Schleife beenden'}</button>
      <select aria-label="Tempo" className="min-h-11 bg-transparent text-base font-semibold" value={speed}
        onChange={e=>{const rate=Number(e.target.value); player.current.defaultPlaybackRate=rate;player.current.playbackRate=rate;setSpeed(rate);}}>
        {[...new Set([0.5,0.75,1,1.25,1.5,2,speed])].sort((a,b)=>a-b).map(r=><option key={r} value={r}>{r.toLocaleString('de-DE')} ×</option>)}
      </select>
    </div>
  </section>;
}

// Dateien und Text einer Abgabe.
function SubmissionContent({ sub, mark }) {
  return (
    <>
      {sub.text && <p data-noi18n className="text-body text-sage whitespace-pre-line">{sub.text}</p>}
      {sub.files?.length > 0 && (
        <div className="space-y-2">
          {sub.files.map((f,i) => (
            <div key={f.id}>
              {String(f.mediaType || '').startsWith('audio') ? <>
                <ReviewAudio mark={mark} subId={sub.id} file={f} index={audioCount({files:sub.files.slice(0,i+1)})}/>
                <KeepToggle subId={sub.id} file={f}/>
              </> : <FileAttachment url={`/api/submissions/${sub.id}/file/${f.id}`} name={f.originalName} mediaType={f.mediaType} />}
            </div>
          ))}
        </div>
      )}
      {!sub.text && !sub.files?.length && <p className="text-footnote text-sage-muted">Keine Inhalte (Dateien wurden ggf. bereits aufgeräumt).</p>}
    </>
  );
}

// Kompakte Karte für die Wochenübersicht (unverändertes Verhalten).
function ReviewCard({ sub, onDone }) {
  const marker = useRef(null);
  const [open, setOpen] = useState(false);
  return (
    <Card className="p-3 bg-subtle/40">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-sage-muted">Abgegeben {fmt(sub.submittedAt)}</div>
          {sub.status !== 'submitted' && <div className="mt-1"><StatusBadge status={sub.status} /></div>}
        </div>
        <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)}>{open ? 'Schließen' : 'Bewerten'}</Button>
      </div>
      <SameDayWarning sameDay={sub.sameDay} />
      <div className="mt-3 space-y-2"><SubmissionContent sub={sub} mark={open ? (...args)=>marker.current?.(...args) : null} /></div>
      {open && <div className="mt-4 border-t border-line pt-4"><ReviewForm marker={marker} key={`${sub.id}:${sub.revision}`} sub={sub} onSaved={onDone} /></div>}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Abgaben-Eingang: wie ein Postfach. Liste nach Abgabetag gruppiert (älteste
// zuerst, damit man der Reihe nach abarbeitet), daneben (iPad/Mac) bzw. als
// eigene Ansicht (iPhone) die gewählte Abgabe. Nach dem Speichern geht es
// automatisch zur nächsten offenen Abgabe.
const timeOf = (iso) => (iso ? new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '');
const longDate = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const audioCount = (s) => (s.files || []).filter((f) => String(f.mediaType || '').startsWith('audio')).length;

function useWide() {
  const q = '(min-width: 1024px)'; // iPad hochkant wie iPhone, ab Querformat zweispaltig
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(q).matches);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return undefined;
    const on = () => setWide(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return wide;
}

function Inbox({ onFocusChange }) {
  const toast = useToast();
  const wide = useWide();
  const [list, setList] = useState(() => peek('/review-queue')?.submissions ?? null);
  const [status, setStatus] = useState('open');
  const [classId, setClassId] = useState('');
  const [assignmentId, setAssignmentId] = useState('');
  const [query, setQuery] = useState('');
  const [audioOnly,setAudioOnly] = useState(false);
  const [order, setOrder] = useState('oldest');
  const [selectedId, setSelectedId] = useState(null);
  const [error, setError] = useState(null);
  const load = () => api.get('/review-queue').then((d) => { setError(null); setList(d.submissions); }).catch(setError);
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  // iPhone: beim Öffnen einer Abgabe oben beginnen.
  useEffect(() => { if (!wide) document.querySelector('main.dbz-scroll')?.scrollTo({ top: 0 }); }, [selectedId, wide]);
  useEffect(() => { onFocusChange?.(!wide && Boolean(selectedId)); return () => onFocusChange?.(false); }, [wide, selectedId, onFocusChange]);

  const classes = useMemo(() => {
    const m = new Map();
    (list || []).forEach((s) => s.classId && m.set(s.classId, s.className || 'Klasse'));
    return [...m].sort((a, b) => a[1].localeCompare(b[1], 'de'));
  }, [list]);
  const assignments = useMemo(() => {
    const m = new Map();
    (list || []).filter((s) => !classId || s.classId === classId).forEach((s) => m.set(s.assignmentId, s.assignmentTitle || 'Hausaufgabe'));
    return [...m].sort((a, b) => a[1].localeCompare(b[1], 'de'));
  }, [list, classId]);

  if (error) return <LoadError error={error} retry={load} />;
  if (!list) return <Spinner />;
  const openCount = list.filter(isOpen).length;
  const groups = groupByDay(filterQueue(audioOnly ? list.filter(audioCount) : list, { status, classId, assignmentId, query }), order);
  const ordered = groups.flatMap((g) => g.items);
  const selected = ordered.find((s) => s.id === selectedId) || list.find((s) => s.id === selectedId) || null;
  // iPad/Mac: ohne Auswahl die erste Abgabe zeigen.
  const shown = selected || (wide ? ordered[0] : null);
  const pos = shown ? ordered.findIndex((s) => s.id === shown.id) : -1;
  const go = (d) => { const s = ordered[pos + d]; if (s) setSelectedId(s.id); };

  const afterSave = async () => {
    const next = nextOpen(ordered, shown.id);
    await load();
    if (next) setSelectedId(next.id);
    else { setSelectedId(null); toast.push('Alle Abgaben in dieser Auswahl sind bewertet', 'success'); }
  };
  const hideDone = async () => {
    const ids = ordered.filter((s) => !isOpen(s)).map((s) => s.id);
    if (!ids.length || !window.confirm(`${ids.length} bewertete Abgabe(n) aus dieser Liste ausblenden? Bewertungen und Statistiken bleiben erhalten.`)) return;
    try { await api.post('/review-queue/hide', { ids }); toast.push('Ausgeblendet', 'success'); setSelectedId(null); load(); }
    catch (err) { toast.push(err.message, 'error'); }
  };
  const resetFilters = () => { setAudioOnly(false); setClassId(''); setAssignmentId(''); setQuery(''); };

  const toolbar = (
    <div className="space-y-2.5">
      <Segmented className="w-full" options={[['open', 'Offen', openCount], ['done', 'Bewertet'], ['all', 'Alle']]} value={status} onChange={(v) => { setStatus(v); setSelectedId(null); }} />
      <label className="relative block">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-sage-muted pointer-events-none" aria-hidden="true" />
        <input type="search" className="input pl-9" placeholder="Name oder Hausaufgabe suchen" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Suchen" />
      </label>
      <button type="button" aria-pressed={audioOnly} className="min-h-11 inline-flex gap-2 items-center rounded-full px-3 text-footnote bg-subtle text-sage aria-pressed:bg-mint aria-pressed:text-onaccent" onClick={()=>{setAudioOnly(!audioOnly);setSelectedId(null);}}><Mic size={16}/>Nur Audio</button>
      <div className="grid grid-cols-2 gap-2">
        {classes.length > 1 && (
          <select className="input py-2 min-w-0" value={classId} onChange={(e) => { setClassId(e.target.value); setAssignmentId(''); }} aria-label="Klasse">
            <option value="">Alle Klassen</option>
            {classes.map(([id, name]) => <option key={id} value={id} data-noi18n>{name}</option>)}
          </select>
        )}
        <select className="input py-2 min-w-0" value={assignmentId} onChange={(e) => setAssignmentId(e.target.value)} aria-label="Hausaufgabe">
          <option value="">Alle Hausaufgaben</option>
          {assignments.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
        </select>
        <select className={`input py-2 min-w-0 ${classes.length > 1 ? 'col-span-2' : ''}`} value={order} onChange={(e) => setOrder(e.target.value)} aria-label="Reihenfolge">
          <option value="oldest">Älteste zuerst</option>
          <option value="newest">Neueste zuerst</option>
        </select>
      </div>
    </div>
  );

  const listPane = (
    <div className="space-y-3">
      {toolbar}
      {ordered.length === 0 ? (
        <Card>
          <EmptyState icon={InboxIcon} title={status === 'open' ? 'Nichts zu bewerten' : 'Keine Abgaben'}
            text={audioOnly || classId || assignmentId || query ? 'In dieser Auswahl gibt es keine Abgaben.' : status === 'open' ? 'Alle Abgaben sind bewertet.' : 'Hier erscheinen bewertete Abgaben.'}
            action={audioOnly || classId || assignmentId || query ? <Button size="sm" variant="ghost" onClick={resetFilters}>Filter zurücksetzen</Button> : null} />
        </Card>
      ) : (
        <div className="bg-card border border-line/70 rounded-2xl shadow-card overflow-hidden">
          {groups.map((g) => (
            <section key={g.key} aria-label={g.key === 'ohne-datum' ? 'Ohne Datum' : dayLabel(g.key)}>
              <h3 className="sticky top-0 z-[1] flex items-baseline justify-between px-4 py-1.5 bg-subtle/95 backdrop-blur border-b border-line/60 text-footnote font-semibold text-sage">
                <span>{g.key === 'ohne-datum' ? 'Ohne Datum' : dayLabel(g.key)}</span>
                <span className="text-caption font-normal text-sage-muted tabular-nums">{g.items.length}</span>
              </h3>
              <ul className="divide-y divide-line/60">
                {g.items.map((s) => <InboxRow key={s.id} s={s} active={shown?.id === s.id} onOpen={() => setSelectedId(s.id)} />)}
              </ul>
            </section>
          ))}
        </div>
      )}
      {status !== 'open' && ordered.some((s) => !isOpen(s)) && (
        <Button size="sm" variant="ghost" onClick={hideDone}><EyeOff size={15} /> Bewertete aus der Liste ausblenden</Button>
      )}
    </div>
  );

  const detail = shown ? (
    <Detail key={shown.id} sub={shown} pos={pos} total={ordered.length} onPrev={() => go(-1)} onNext={() => go(1)}
      onBack={wide ? null : () => setSelectedId(null)} onSaved={afterSave} hasNext={Boolean(nextOpen(ordered, shown.id))} />
  ) : null;

  if (!wide) return selected ? detail : listPane;
  return (
    <div className="grid grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)] xl:grid-cols-[minmax(20rem,25rem)_minmax(0,1fr)] gap-4 items-start">
      <div className="sticky top-0 max-h-[calc(100dvh-8rem)] overflow-y-auto overscroll-contain pr-1 -mr-1">{listPane}</div>
      <div className="min-w-0">{detail || <Card><EmptyState icon={InboxIcon} title="Keine Abgabe gewählt" text="Wähle links eine Abgabe aus." /></Card>}</div>
    </div>
  );
}

function InboxRow({ s, active, onOpen }) {
  const audios = audioCount(s);
  const late = isLate(s);
  return (
    <li>
      <button type="button" onClick={onOpen} aria-current={active ? 'true' : undefined}
        className={`w-full text-left px-4 py-3 flex items-start gap-3 transition-colors active:bg-hover ${active ? 'bg-mint/[0.09] dark:bg-mint/[0.12]' : 'hover:bg-hover/60'}`}>
        <span className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${isOpen(s) ? 'bg-mint' : 'bg-transparent'}`} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className={`truncate text-body ${isOpen(s) ? 'font-semibold text-ivory' : 'font-medium text-sage'}`} data-noi18n>{s.studentName}</span>
            <span className="text-caption text-sage-muted tabular-nums shrink-0">{timeOf(s.submittedAt)}</span>
          </span>
          <span className="block truncate text-footnote text-sage" data-noi18n>{s.assignmentTitle}</span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-sage-muted">
            <span data-noi18n>{s.className}</span>
            {audios > 0 && <span className="inline-flex items-center gap-0.5"><Mic size={12} aria-hidden="true" />{audios}</span>}
            {late && <span className="inline-flex items-center gap-0.5 text-status-late"><Clock size={12} aria-hidden="true" />verspätet</span>}
            {!isOpen(s) && <StatusBadge status={s.status} />}
          </span>
        </span>
      </button>
    </li>
  );
}

function Detail({ sub, pos, total, onPrev, onNext, onBack, onSaved, hasNext }) {
  const marker = useRef(null);
  const late = isLate(sub);
  const r = sub.review;
  return (
    <Card className="p-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-line/60 bg-subtle/40">
        {onBack ? (
          <button type="button" onClick={onBack} className="inline-flex items-center gap-0.5 min-h-11 pr-2 text-subhead font-medium text-mint-light dark:text-mint">
            <ChevronLeft size={20} aria-hidden="true" /> Abgaben
          </button>
        ) : <span className="px-1 text-footnote text-sage-muted tabular-nums">{pos + 1} von {total}</span>}
        <div className="flex items-center gap-1">
          {onBack && <span className="text-footnote text-sage-muted tabular-nums mr-1">{pos + 1} von {total}</span>}
          <button type="button" onClick={onPrev} disabled={pos <= 0} aria-label="Vorherige Abgabe" className="grid place-items-center h-11 w-11 rounded-full text-mint-light dark:text-mint hover:bg-hover disabled:opacity-30"><ChevronUp size={20} /></button>
          <button type="button" onClick={onNext} disabled={pos < 0 || pos >= total - 1} aria-label="Nächste Abgabe" className="grid place-items-center h-11 w-11 rounded-full text-mint-light dark:text-mint hover:bg-hover disabled:opacity-30"><ChevronDown size={20} /></button>
        </div>
      </div>
      <div className="p-4 sm:p-5 space-y-4">
        <header className="space-y-1">
          <h2 className="text-title2 font-semibold text-ivory leading-tight" data-noi18n>{sub.studentName}</h2>
          <p className="text-subhead text-sage"><span data-noi18n>{sub.assignmentTitle}</span> · <span data-noi18n>{sub.className}</span></p>
          <p className="text-footnote text-sage-muted flex flex-wrap items-center gap-x-2">
            <span>Abgegeben {longDate(sub.submittedAt)}</span>
            {late && <span className="inline-flex items-center gap-1 rounded-full bg-status-late/12 text-status-late px-2 py-0.5 text-caption font-semibold"><Clock size={12} aria-hidden="true" />nach der Frist</span>}
            {!isOpen(sub) && <StatusBadge status={sub.status} />}
          </p>
          <SameDayWarning sameDay={sub.sameDay} />
        </header>
        <div className="space-y-3"><SubmissionContent sub={sub} mark={(...args)=>marker.current?.(...args)} /></div>
        {r && (
          <div className="rounded-xl bg-subtle/50 border border-line/60 p-3 text-footnote text-sage space-y-1">
            <div className="font-semibold text-ivory">Bisherige Bewertung{r.gradeLabel ? `: ${r.gradeLabel}` : ''}</div>
            {SCORES.map(([key, label]) => r[key] != null && <div key={key}>{label}: {r[key]}</div>)}
            {r.feedbackText && <p className="whitespace-pre-line" data-noi18n>{r.feedbackText}</p>}
            {r.shareWithParents && <p>Kommentar für Eltern freigegeben</p>}
          </div>
        )}
        <div className="border-t border-line/60 pt-4">
          <h3 className="text-headline font-semibold text-ivory mb-3">{r ? 'Neu bewerten' : 'Bewerten'}</h3>
          <ReviewForm marker={marker} key={`${sub.id}:${sub.revision}`} sub={sub} onSaved={onSaved} saveLabel={hasNext ? 'Speichern und weiter' : 'Speichern'} />
        </div>
      </div>
    </Card>
  );
}
