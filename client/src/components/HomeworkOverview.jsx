// Hausaufgaben-Übersicht pro Woche: je Schüler nur Name + "x von y".
// Frist vorbei und nicht alles abgegeben: Farbe nach Anteil (rot = nichts,
// orange = weniger als die Hälfte, gelb = mindestens die Hälfte, grün = alles;
// lib/homeworkProgress.js). Antippen klappt die Abgaben (Audios, Text,
// Bewerten) des Schülers auf.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ChevronDown, ChevronUp, AlertTriangle, CheckCircle2, ClipboardCheck } from 'lucide-react';
import { api } from '../lib/api.js';
import { toLocalInput } from './AssignmentEditForm.jsx';
import { Card, Spinner, EmptyState, Button, useBackToClose, useToast } from './ui.jsx';
import { buildMonths, weekNumbers, schoolYearStart, mondayOfKey, isoWeek } from '../lib/weekPicker.js';
import { homeworkTone, TONE } from '../lib/homeworkProgress.js';

const addDays = (key, n) => { const d = new Date(`${key}T12:00:00`); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtDay = (key) => new Date(`${key}T12:00:00`).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
const fmtDue = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'ohne Frist');
// Status nie nur über Farbe: Symbol + Wort
const CHIP = {
  done: ['Abgegeben', 'bg-status-present/12 text-status-present', '✓ '],
  open: ['Offen', 'bg-subtle text-sage-muted', ''],
  missed: ['Fehlt', 'bg-status-absent/10 text-status-absent', '✕ '],
  revision: ['Überarbeiten', 'bg-gold/15 text-gold', '↺ '],
};
const BAR = { done: 'bg-status-present', missed: 'bg-status-absent', revision: 'bg-gold', open: 'bg-line' };
const STATE = {
  done: ['abgegeben', 'text-mint'],
  open: ['noch offen', 'text-sage-muted'],
  missed: ['nicht abgegeben', 'text-status-absent'],
  revision: ['zur Überarbeitung', 'text-gold'],
};

export default function HomeworkOverview({ renderSubmission, canExtend = false }) {
  const [classId, setClassId] = useState('');
  const [week, setWeek] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState(null);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [picking, setPicking] = useState(false);

  const request = useRef(0);
  const load = () => {
    const current = ++request.current;
    const q = new URLSearchParams();
    if (classId) q.set('classId', classId);
    if (week) q.set('week', week);
    return api.get(`/homework-overview?${q}`).then(d => {
      if (current === request.current) { setData(d); setError(''); }
    }).catch(e => { if (current === request.current) setError(e.message); });
  };
  useEffect(() => {
    setOpenId(null);
    setOnlyMissing(false);
    setError('');
    setData(null);
    load();
    return () => { request.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classId, week]);

  if (error) return <Card className="p-6 text-sm text-status-absent"><p role="alert">{error}</p><Button variant="ghost" onClick={load}>Erneut versuchen</Button></Card>;
  if (!data) return <Spinner />;
  const s = data.summary;
  const titles = Object.fromEntries(data.assignments.map((a) => [a.id, a.title]));
  const isThisWeek = new Date(`${data.weekStart}T00:00:00`) <= new Date() && new Date() < new Date(`${addDays(data.weekEnd, 1)}T00:00:00`);

  const weekNo = weekNumbers(data.weeks || []);
  const students = data.students.filter(st => !onlyMissing || !s?.missedStudents || st.missed > 0);
  const chip = (it) => {
    const m = CHIP[it.state] || CHIP.open;
    return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption font-semibold whitespace-nowrap ${m[1]}`}>{m[2]}{m[0]}</span>;
  };

  return (
    <div className="space-y-4">
      {/* Werkzeugleiste: Klasse + Woche */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {data.classes.length > 1 ? (
          <select className="input w-auto" value={data.classId || ''} onChange={(e) => { setClassId(e.target.value); setOpenId(null); }} aria-label="Klasse">
            {data.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        ) : <div className="text-title3 font-semibold text-ivory" data-noi18n>{data.classes[0]?.name}</div>}
        <div className="flex items-center gap-0.5 rounded-full bg-card border border-line/70 shadow-card p-0.5">
          <button type="button" aria-label="Vorige Woche" onClick={() => { setWeek(addDays(data.weekStart, -7)); setOpenId(null); }} className="grid place-items-center min-h-11 min-w-11 rounded-full hover:bg-hover text-mint-light dark:text-mint"><ChevronLeft size={18} /></button>
          <button type="button" onClick={() => setPicking(true)} className="inline-flex items-center justify-center gap-1 text-subhead font-medium text-ivory px-2 min-w-[10rem] min-h-11 text-center rounded-full hover:bg-hover" aria-haspopup="dialog" title="Woche wählen">
            {isThisWeek ? 'Diese Woche' : `Woche${weekNo[data.weekStart] ? ` ${weekNo[data.weekStart]}` : ''}`} · {fmtDay(data.weekStart)}–{fmtDay(data.weekEnd)}
            <ChevronDown size={16} className="text-sage-muted" aria-hidden="true" />
          </button>
          <button type="button" aria-label="Nächste Woche" onClick={() => { setWeek(addDays(data.weekStart, 7)); setOpenId(null); }} className="grid place-items-center min-h-11 min-w-11 rounded-full hover:bg-hover text-mint-light dark:text-mint"><ChevronRight size={18} /></button>
        </div>
      </div>

      {picking && (
        <WeekPickerSheet
          selected={data.weekStart}
          weeks={data.weeks || []}
          onPick={(start) => { setWeek(start); setOpenId(null); setPicking(false); }}
          onClose={() => setPicking(false)}
        />
      )}

      {data.assignments.length === 0 ? (
        <Card><EmptyState icon={ClipboardCheck} title="Keine Hausaufgaben" text="In dieser Woche sind keine Hausaufgaben fällig." /></Card>
      ) : (
        <>
          {s && (
            <Card className="grid grid-cols-2 md:grid-cols-4 divide-line/70 [&>*]:p-4 md:divide-x">
              <Stat label="Vollständig" value={`${s.studentsComplete} von ${s.studentsTotal}`} hint="Schüler mit allen Hausaufgaben" tone="mint" />
              <Stat label="Abgaben gesamt" value={`${s.done} von ${s.expected}`} hint="abgegebene Hausaufgaben" />
              <Stat label="Zu bewerten" value={s.toReview} hint="warten auf Korrektur" tone={s.toReview ? 'gold' : null} />
              <Stat label="Frist verpasst" value={s.missedStudents} hint="Schüler (farbig markiert)" tone={s.missedStudents ? 'red' : null} />
            </Card>
          )}

          <ol className="flex flex-wrap gap-x-4 gap-y-1 px-1 text-footnote text-sage-muted">
            {data.assignments.map((a, i) => (
              <li key={a.id}><span className="font-semibold text-ivory">{i + 1}.</span> <span data-noi18n>{a.title}</span> · {a.multipleDeadlines ? 'Unterschiedliche Fristen' : fmtDue(a.dueAt)}</li>
            ))}
          </ol>

          {s.missedStudents > 0 && (
            <label className="flex items-center gap-2 text-subhead text-sage px-1 cursor-pointer select-none">
              <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} className="accent-[rgb(var(--c-mint))]" />
              Nur zeigen, wer nicht abgegeben hat ({s.missedStudents})
            </label>
          )}

          {/* iPhone: Liste, antippen klappt die Abgaben auf */}
          <div className="md:hidden bg-card border border-line/70 rounded-2xl shadow-card overflow-hidden divide-y divide-line/70">
            {students.map((st) => {
              const late = st.missed > 0;
              const tone = TONE[homeworkTone(st.done, st.total, st.missed)];
              const open = openId === st.id;
              return (
                <div key={st.id} className={tone.edge || ''}>
                  <button type="button" onClick={() => setOpenId(open ? null : st.id)} aria-expanded={open}
                    className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-hover">
                    <span className="min-w-0 flex-1">
                      <span className={`block text-body truncate ${late ? `${tone.text} font-semibold` : 'text-ivory font-medium'}`} data-noi18n>{st.name}</span>
                      <span className="flex gap-1 mt-1.5" aria-hidden="true">
                        {st.items.map((it) => (
                          <span key={it.assignmentId} className={`h-1.5 w-5 rounded-full ${BAR[it.state] || 'bg-line'}`} />
                        ))}
                      </span>
                      {late && <span className={`block text-footnote mt-1 ${tone.text}`}>fehlt: {st.items.filter((i) => i.state === 'missed' || i.state === 'revision').map((i) => titles[i.assignmentId]).join(', ')}</span>}
                    </span>
                    {st.sameDay && <AlertTriangle size={15} className="text-status-absent shrink-0" aria-label="Mehrere Hausaufgaben am selben Tag" />}
                    {st.toReview > 0 && <span className="text-caption font-semibold rounded-full bg-gold/15 text-gold px-2 py-0.5 shrink-0">{st.toReview} zu bewerten</span>}
                    <span className={`text-subhead font-semibold tabular-nums shrink-0 ${tone.text}`}>{st.done} von {st.total}</span>
                    {open ? <ChevronUp size={16} className="text-sage-muted shrink-0" /> : <ChevronDown size={16} className="text-sage-muted shrink-0" />}
                  </button>
                  {open && <Details canExtend={canExtend} st={st} titles={titles} chip={chip} renderSubmission={renderSubmission} load={load} />}
                </div>
              );
            })}
          </div>

          {/* iPad & Mac: Matrix Schüler × Hausaufgaben */}
          <Card className="hidden md:block overflow-x-auto">
            <table className="w-full text-subhead">
              <thead>
                <tr className="text-left text-footnote text-sage-muted border-b border-line/70 bg-subtle/50">
                  <th className="py-2.5 px-4 font-medium">Schüler</th>
                  {data.assignments.map((a, i) => (
                    <th key={a.id} className="py-2.5 px-2 font-medium text-center whitespace-nowrap" title={a.title}>Nr. {i + 1}</th>
                  ))}
                  <th className="py-2.5 px-3 font-medium text-right">Erledigt</th>
                  <th className="py-2.5 pr-3 w-10"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody>
                {students.map((st) => {
                  const late = st.missed > 0;
                  const tone = TONE[homeworkTone(st.done, st.total, st.missed)];
                  const open = openId === st.id;
                  const byId = Object.fromEntries(st.items.map((it) => [it.assignmentId, it]));
                  return [
                    <tr key={st.id} onClick={() => setOpenId(open ? null : st.id)}
                      className={`border-b border-line/60 cursor-pointer hover:bg-hover/60 ${open ? 'bg-mint/[0.05]' : ''} ${tone.edge || ''}`}>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className={`font-medium ${late ? tone.text : 'text-ivory'}`} data-noi18n>{st.name}</span>
                          {st.sameDay && <AlertTriangle size={14} className="text-status-absent" aria-label="Mehrere Hausaufgaben am selben Tag" />}
                          {st.toReview > 0 && <span className="text-caption font-semibold rounded-full bg-gold/15 text-gold px-2 py-0.5">{st.toReview} zu bewerten</span>}
                        </div>
                      </td>
                      {data.assignments.map((a) => (
                        <td key={a.id} className="py-2 px-2 text-center">{byId[a.id] ? chip(byId[a.id]) : <span className="text-sage-muted/50">–</span>}</td>
                      ))}
                      <td className={`py-2.5 px-3 text-right font-semibold tabular-nums whitespace-nowrap ${tone.text}`}>{st.done} von {st.total}</td>
                      <td className="py-2.5 pr-3 text-right">{open ? <ChevronUp size={16} className="inline text-sage-muted" /> : <ChevronDown size={16} className="inline text-sage-muted" />}</td>
                    </tr>,
                    open && (
                      <tr key={`${st.id}-d`} className="border-b border-line/60 bg-subtle/30">
                        <td colSpan={data.assignments.length + 3} className="p-0"><Details canExtend={canExtend} st={st} titles={titles} chip={chip} renderSubmission={renderSubmission} load={load} wide /></td>
                      </tr>
                    ),
                  ];
                })}
              </tbody>
            </table>
          </Card>
        </>
      )}
      {data.assignments.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 px-1 text-footnote text-sage" aria-label="Farben">
          {['none', 'low', 'high', 'complete'].map((k) => (
            <li key={k} className="flex items-center gap-1.5"><span className={`h-2.5 w-2.5 rounded-full ${TONE[k].dot}`} aria-hidden="true" />{TONE[k].label}</li>
          ))}
        </ul>
      )}
      <p className="text-footnote text-sage-muted flex items-start gap-1.5 px-1"><ClipboardCheck size={14} className="shrink-0 mt-0.5" /> Für jedes Kind zählt die Woche seiner persönlichen Frist. Eine angeforderte Überarbeitung ist auch nach Ablauf der Frist möglich.</p>
    </div>
  );
}

// Abgaben eines Schülers (aufgeklappt): je Hausaufgabe Status + Inhalt/Bewerten.
function Details({ canExtend, st, titles, chip, renderSubmission, load, wide = false }) {
  return (
    <div className={`border-t border-line/60 px-4 py-3 ${wide ? 'grid gap-4 lg:grid-cols-2' : 'space-y-4'}`}>
      {st.items.map((it) => (
        <div key={it.assignmentId} className="space-y-2 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-subhead font-medium text-ivory truncate" data-noi18n>{titles[it.assignmentId]}</span>
            {chip(it)}
          </div>
          {it.dueAt && <Deadline key={it.dueAt} student={st} item={it}
            editable={canExtend && it.state !== 'done'} reload={load} />}
          {it.submission && renderSubmission(it.submission, load)}
        </div>
      ))}
    </div>
  );
}

function Deadline({ student, item, editable, reload }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = () => {
    const next = new Date(Math.max(Date.now(), Date.parse(item.dueAt)));
    next.setDate(next.getDate() + 1);
    setValue(toLocalInput(next));
    setError('');
    setEditing(true);
  };
  const save = async e => {
    e.preventDefault();
    if (busy) return;
    const date = new Date(value);
    if (!(+date > Math.max(Date.now(), Date.parse(item.dueAt)))) {
      setError('Bitte eine spätere Frist in der Zukunft wählen.');
      return;
    }
    setBusy(true);
    try {
      await api.post(`/assignments/${item.assignmentId}/extend`, { studentId: student.id, newDueAt: date.toISOString() });
      setEditing(false);
      toast.push(`${student.name} · ${fmtDue(date)}`, 'success');
      await reload();
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };
  return (
    <div className="text-footnote text-sage-muted">
      <div className="flex items-center justify-between flex-wrap gap-x-2">
        <time dateTime={item.dueAt}>{fmtDue(item.dueAt)}</time>
        {editable && !editing && <button type="button" onClick={open}
          className="min-h-11 text-mint-light dark:text-mint font-semibold">Frist verlängern</button>}
      </div>
      {editable && editing && (
        <form className="space-y-2 py-2" onSubmit={save}>
          <label className="block font-medium text-ivory">
            Neue Frist für <span data-noi18n>{student.name}</span>
            <input type="datetime-local" required className="input mt-1 min-w-0 max-w-full"
              value={value} onChange={e => { setValue(e.target.value); setError(''); }} />
          </label>
          {value && !error && <p className="text-sage">{new Date(value).toLocaleString('de-DE', {
            weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
          })}</p>}
          {error && <p role="alert" className="text-status-absent">{error}</p>}
          <div className="flex justify-end gap-2 flex-wrap">
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Abbrechen</Button>
            <Button type="submit" loading={busy}>Verlängern</Button>
          </div>
        </form>
      )}
    </div>
  );
}

function Stat({ label, value, hint, tone }) {
  const color = tone === 'mint' ? 'text-status-present' : tone === 'gold' ? 'text-gold' : tone === 'red' ? 'text-status-absent' : 'text-ivory';
  return (
    <div className="min-w-0">
      <div className={`text-title2 font-semibold tabular-nums leading-none ${color}`}>{value}</div>
      <div className="text-footnote font-medium text-sage mt-1.5">{label}</div>
      <div className="text-caption text-sage-muted leading-tight">{hint}</div>
    </div>
  );
}

// Wochenwahl als Kalender: alle Monate seit Schuljahresbeginn, jede Zeile ist
// eine Woche (Mo–So). Wochen mit Hausaufgaben sind markiert und als „Woche 1,
// 2, …“ gezählt; ein Tippen auf die Zeile öffnet die Woche.
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
function todayKey() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function WeekPickerSheet({ selected, weeks, onPick, onClose }) {
  useBackToClose(true, onClose);
  const today = todayKey();
  const thisWeek = mondayOfKey(today);
  const counts = Object.fromEntries(weeks.map((w) => [w.start, w.count]));
  const numbers = weekNumbers(weeks);
  const firstHw = weeks[0]?.start;
  const from = [schoolYearStart(selected), firstHw].filter(Boolean).sort()[0].slice(0, 8) + '01';
  const lastHw = weeks[weeks.length - 1]?.start;
  const to = [today, selected, lastHw].filter(Boolean).sort().at(-1);
  const months = buildMonths(from, to, counts);
  const listRef = useRef(null);
  useEffect(() => {
    const el = listRef.current?.querySelector('[data-selected="true"]');
    if (el) el.scrollIntoView({ block: 'center' });
  }, []);
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center sm:p-3" role="dialog" aria-modal="true" aria-label="Woche wählen">
      <div className="dbz-backdrop absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="dbz-sheet dbz-glass-sheet relative flex w-full max-w-md flex-col rounded-t-3xl sm:rounded-3xl bg-card dark:bg-elevated shadow-float max-h-[85svh]" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="flex items-center gap-2 px-5 pt-4 pb-2">
          <h3 className="flex-1 text-title3 text-ivory">Woche wählen</h3>
          <Button size="sm" variant="outline" onClick={() => onPick(thisWeek)}>Diese Woche</Button>
          <Button size="sm" variant="ghost" onClick={onClose}>Fertig</Button>
        </div>
        <div className="grid grid-cols-[2.6rem_repeat(7,1fr)_3.2rem] px-4 pb-1 text-caption font-semibold text-sage-muted text-center">
          <span>KW</span>{['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((d) => <span key={d}>{d}</span>)}<span />
        </div>
        <div ref={listRef} className="overflow-y-auto dbz-scroll px-3 pb-4">
          {months.map((m) => (
            <section key={m.key} className="mt-3">
              <h4 className="px-2 pb-1 text-subhead font-semibold text-ivory">{MONTHS[m.month - 1]} {m.year}</h4>
              {m.weeks.map((w) => {
                const isSel = w.start === selected;
                const has = w.count > 0;
                return (
                  <button
                    key={w.start}
                    type="button"
                    data-selected={isSel}
                    onClick={() => onPick(w.start)}
                    aria-label={`Kalenderwoche ${w.kw}${numbers[w.start] ? `, Woche ${numbers[w.start]}` : ''}${has ? `, ${w.count} Hausaufgabe(n)` : ''}`}
                    className={`grid w-full grid-cols-[2.6rem_repeat(7,1fr)_3.2rem] items-center rounded-2xl px-1 py-1.5 text-center transition active:scale-[0.98] ${isSel ? 'bg-mint/15 ring-1 ring-mint/40' : 'hover:bg-hover'}`}
                  >
                    <span className="text-caption text-sage-muted tabular-nums">{isoWeek(w.start)}</span>
                    {w.days.map((d) => (
                      <span key={d.key} className={`text-subhead tabular-nums ${d.inMonth ? (has ? 'text-ivory font-medium' : 'text-sage') : 'text-sage-muted/40'} ${d.key === today ? 'font-bold text-mint-light dark:text-mint' : ''}`}>{d.day}</span>
                    ))}
                    <span className="flex justify-end pr-1">
                      {has && <span className="rounded-full bg-mint/15 px-2 py-0.5 text-caption font-semibold text-mint-light dark:text-mint tabular-nums" title={`${w.count} Hausaufgabe(n)`}>W{numbers[w.start]}</span>}
                      {!has && w.start === thisWeek && <span className="text-caption text-sage-muted">heute</span>}
                    </span>
                  </button>
                );
              })}
            </section>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
