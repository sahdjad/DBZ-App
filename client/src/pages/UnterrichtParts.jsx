import AttendanceNote from '../components/AttendanceNote.jsx';
// Bausteine der Unterricht-Seite: Zeiten & Regeln je Klasse, vergangene
// Unterrichtstage, gemeinsamer Schultag (Leitung/Admin) und Tagesüberblick.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings2, History, School, Plus, Trash2, Printer, CalendarDays, Gauge, ArrowLeft, ChevronRight, CalendarPlus } from 'lucide-react';
import { api, peek } from '../lib/api.js';
import { Card, CardHeader, Button, Badge, Spinner, SkeletonRows, useToast, useBackToClose } from '../components/ui.jsx';
import { QrStage, printQrCode } from '../components/QrCode.jsx';

// Nebenbereiche laden unabhängig von der laufenden Anwesenheit. Nur fehlgeschlagene
// Leseanfragen wiederholen, nie Schreibvorgänge oder einen bereits bearbeiteten Entwurf.
function useLessonRead(path, receive) {
  const [problem, setProblem] = useState(null);
  const sequence = useRef(0);
  const apply = useRef(receive);
  useEffect(() => { apply.current = receive; }, [receive]);
  const load = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const result = await api.get(path);
      if (sequence.current !== id) return;
      apply.current(result);
      setProblem(null);
    } catch (error) {
      if (sequence.current === id) setProblem(error);
    }
  }, [path]);
  useEffect(() => {
    load();
    return () => { sequence.current++; };
  }, [load]);
  useEffect(() => {
    if (!problem?.network) return;
    window.addEventListener('online', load);
    return () => window.removeEventListener('online', load);
  }, [problem, load]);
  const warning = problem && <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-footnote text-sage">
    <span>{problem.network ? 'Verbindung unterbrochen. Dieser Bereich ist nicht aktuell.' : problem.message}</span>
    <Button size="sm" variant="ghost" onClick={load}>Erneut laden</Button>
  </div>;
  return [load, warning];
}

export const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const fmtDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function Field({ label, hint, children }) {
  return (
    <label className="block min-w-0">
      <span className="text-sm text-sage">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="text-caption text-sage-muted">{hint}</span>}
    </label>
  );
}

// Unterrichtszeiten und Pünktlichkeitsregeln der Klasse -- stellt die
// Lehrkraft selbst ein, unabhängig von anderen Klassen und der Leitung.
export function ClassSettingsCard({ classId, onSaved }) {
  const toast = useToast();
  const formOf = (d) => {
    const c = d?.classes?.find((x) => x.id === classId);
    return c ? {
      weekday: c.weekday ?? 6, startTime: c.startTime || '14:00', endTime: c.endTime || '18:00',
      lateAfterMinutes: c.rules?.lateAfterMinutes ?? 5,
      unexcusedLateAfterMinutes: c.rules?.unexcusedLateAfterMinutes ?? '',
      checkinOpensBefore: c.rules?.checkinOpensBefore ?? 15,
    } : null;
  };
  const [f, setF] = useState(() => formOf(peek('/classes')));
  const [busy, setBusy] = useState(false);
  const [, warning] = useLessonRead('/classes', d => {
    const next = formOf(d);
    if (next) setF(current => current || next);
  });
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.patch(`/classes/${classId}/settings`, {
        ...f,
        weekday: Number(f.weekday),
        lateAfterMinutes: Number(f.lateAfterMinutes),
        unexcusedLateAfterMinutes: f.unexcusedLateAfterMinutes === '' ? null : Number(f.unexcusedLateAfterMinutes),
        checkinOpensBefore: Number(f.checkinOpensBefore),
      });
      toast.push('Unterrichtszeiten gespeichert', 'success');
      onSaved?.();
    } catch (err) { toast.push(err.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="QR-Check-in: Zeiten & Regeln" subtitle="Gilt nur für diese Klasse – hier stellst du ein, wann der QR-Code gilt" icon={Settings2} />
      {warning}
      {!f ? !warning && <SkeletonRows rows={3} bare /> : (
        <form onSubmit={save} className="p-4 grid gap-3 grid-cols-2">
          <div className="col-span-2"><Field label="Wochentag">
            <select className="input" value={f.weekday} onChange={(e) => setF({ ...f, weekday: e.target.value })}>
              {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
          </Field></div>
          <Field label="Beginn"><input type="time" className="input" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} required /></Field>
          <Field label="Ende"><input type="time" className="input" value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} required /></Field>
          <div className="col-span-2"><Field label="Pünktlich bis (Minuten nach Beginn)" hint="Wer bis dahin eincheckt, gilt als pünktlich.">
            <input type="number" inputMode="numeric" min="0" max="120" className="input" value={f.lateAfterMinutes} onChange={(e) => setF({ ...f, lateAfterMinutes: e.target.value })} />
          </Field></div>
          <div className="col-span-2"><Field label="Unentschuldigt zu spät ab (Minuten)" hint="Leer lassen = keine Grenze.">
            <input type="number" inputMode="numeric" min="1" max="300" className="input" value={f.unexcusedLateAfterMinutes} onChange={(e) => setF({ ...f, unexcusedLateAfterMinutes: e.target.value })} placeholder="z. B. 30" />
          </Field></div>
          <div className="col-span-2"><Field label="QR-Check-in öffnet (Minuten vor Beginn)" hint="Vorher kann niemand einchecken.">
            <input type="number" inputMode="numeric" min="0" max="120" className="input" value={f.checkinOpensBefore} onChange={(e) => setF({ ...f, checkinOpensBefore: e.target.value })} />
          </Field></div>
          <div className="col-span-2 flex items-end"><Button type="submit" loading={busy}>Speichern</Button></div>
        </form>
      )}
    </Card>
  );
}

// Vergangene Unterrichtstage: einzelne (z. B. Testläufe) oder alle löschen.
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function SessionHistoryCard({ classId, className, onChanged }) {
  const toast = useToast();
  const [list, setList] = useState(() => peek(`/classes/${classId}/sessions`)?.sessions ?? null);
  const [sel, setSel] = useState([]);
  const [editing, setEditing] = useState(null); // { id, date }
  const [newDate, setNewDate] = useState('');
  const [load, warning] = useLessonRead(`/classes/${classId}/sessions`, d => { setList(d.sessions); setSel([]); });
  const del = async (ids) => {
    if (!ids.length) return;
    if (!window.confirm(`${ids.length} Unterrichtstag(e) mit allen Anwesenheitseinträgen löschen? Das zählt danach nirgends mehr (Statistik, Zeugnis).`)) return;
    try {
      const r = await api.post('/sessions/bulk-delete', { ids });
      toast.push(`${r.sessions} Tag(e) gelöscht (${r.entries} Einträge)`, 'success');
      load(); onChanged?.();
    } catch (err) { toast.push(err.message, 'error'); }
  };
  const resetAll = async () => {
    const name = window.prompt(`ALLE Anwesenheitsdaten von „${className}" löschen (alle Tage, alle Check-ins)? Zur Bestätigung den Klassennamen eingeben:`);
    if (name == null) return;
    try {
      const r = await api.post(`/classes/${classId}/reset-data`, { scopes: ['attendance'], confirmName: name.trim() });
      toast.push(`Alles gelöscht (${r.counts.sessions || 0} Tage, ${r.counts.attendance || 0} Einträge). Vorher wurde eine Sicherung angelegt.`, 'success');
      load(); onChanged?.();
    } catch (err) { toast.push(err.message, 'error'); }
  };
  const openDate = async (date) => {
    if (!date) return;
    try {
      const r = await api.post(`/classes/${classId}/days`, { date });
      setEditing({ id: r.session.id, date });
      setNewDate('');
    } catch (err) { toast.push(err.message, 'error'); }
  };
  const toggle = (id) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Anwesenheit nachtragen & korrigieren" subtitle="Tag antippen zum Bearbeiten – auch Tage, die noch fehlen" icon={History} />
      <div className="flex flex-wrap items-end gap-2 pb-3">
        <label className="block flex-1 min-w-0 basis-40">
          <span className="text-xs text-sage">Tag nachtragen</span>
          <input type="date" className="input mt-1" value={newDate} max={localToday()} onChange={(e) => setNewDate(e.target.value)} />
        </label>
        <Button onClick={() => openDate(newDate)} disabled={!newDate}><CalendarPlus size={16} /> Öffnen</Button>
      </div>
      {warning}
      {!list ? !warning && <SkeletonRows rows={3} bare /> : list.length === 0 ? <p className="p-4 text-sm text-sage-muted">Noch keine Unterrichtstage.</p> : (
        <ul className="divide-y divide-line max-h-96 overflow-y-auto dbz-scroll">
          {list.map((x) => (
            <li key={x.id} className="flex items-center gap-3 py-1 px-1">
              <input type="checkbox" aria-label={`${fmtDate(x.date)} auswählen`} checked={sel.includes(x.id)} onChange={() => toggle(x.id)} />
              <button onClick={() => setEditing({ id: x.id, date: x.date })} className="flex flex-1 min-w-0 items-center gap-2 rounded-lg py-1.5 text-left hover:bg-subtle">
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-ivory">{fmtDate(x.date)} {x.schoolDay && <Badge tone="mint">Schultag</Badge>}</div>
                  <div className="text-xs text-sage-muted">{x.entries ? `${x.present} da · ${x.late} spät · ${x.excused} entsch. · ${x.unexcused} unentsch.` : 'keine Einträge – antippen zum Eintragen'}</div>
                </div>
                <ChevronRight size={16} className="text-sage-muted shrink-0" />
              </button>
              <button onClick={() => del([x.id])} className="p-1.5 rounded-lg text-sage-muted hover:text-status-absent hover:bg-status-absent/10" aria-label="Tag löschen"><Trash2 size={16} /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2 pt-3">
        {sel.length > 0 && <Button size="sm" variant="danger" onClick={() => del(sel)}><Trash2 size={16} /> {sel.length} löschen</Button>}
        <Button size="sm" variant="ghost" onClick={resetAll}>Alle Anwesenheitsdaten löschen …</Button>
      </div>
      {editing && <DayEditor sessionId={editing.id} date={editing.date} onClose={() => { setEditing(null); load(); onChanged?.(); }} />}
    </Card>
  );
}

// Ein Unterrichtstag im Nachhinein: Status je Schüler setzen (Handy-tauglich).
const DAY_STATUSES = [
  { key: 'present', label: 'Da', status: 'present', cls: 'bg-status-present text-white' },
  { key: 'late', label: 'Spät', status: 'late', cls: 'bg-status-late text-white' },
  { key: 'left_early', label: 'Früher', status: 'left_early', cls: 'bg-status-late text-white' },
  { key: 'sick', label: 'Krank', status: 'excused', note: 'Krank', cls: 'bg-status-excused text-white' },
  { key: 'excused', label: 'Entsch.', status: 'excused', cls: 'bg-status-excused text-white' },
  { key: 'unexcused', label: 'Fehlt', status: 'unexcused', cls: 'bg-status-absent text-white' },
];
const keyOf = (r) => {
  if (r.status === 'excused' && /^krank/i.test(r.note || '')) return 'sick';
  return r.status;
};

function DayEditor({ sessionId, date, onClose }) {
  useBackToClose(true, onClose);
  const toast = useToast();
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(null);
  const load = () => api.get(`/sessions/${sessionId}/attendance`).then((d) => setRows(d.attendance.sort((a, b) => a.name.localeCompare(b.name, 'de'))));
  useEffect(() => { load().catch((e) => toast.push(e.message, 'error')); }, [sessionId]);

  const change = async (key, write) => {
    if (busy) return;
    setBusy(key);
    try {
      await write();
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      // Auch bei einem Konflikt können frühere Einträge der Gruppe schon gespeichert sein.
      await load().catch(e => toast.push(e.message, 'error'));
      setBusy(null);
    }
  };
  const setStatus = (r, opt, minutesLate) => change(r.studentId, () => {
    const body = { studentId: r.studentId, version: r.version, status: opt.status, note: opt.note || (keyOf(r) === 'sick' ? '' : undefined) };
    if (opt.status === 'late') body.minutesLate = minutesLate ?? (r.minutesLate || 5);
    return api.post(`/sessions/${sessionId}/attendance`, body);
  });
  const clear = r => change(r.studentId, () =>
    api.del(`/sessions/${sessionId}/attendance/${r.studentId}?version=${encodeURIComponent(r.version)}`));
  const open = (rows || []).filter(r => r.status === 'open' && !r.approved?.length);
  const allPresent = () => change('all', async () => {
    for (const r of open) {
      await api.post(`/sessions/${sessionId}/attendance`, { studentId: r.studentId, version: r.version, status: 'present' });
    }
  });

  const counts = (rows || []).reduce((acc, r) => { const k = keyOf(r) || 'open'; acc[k] = (acc[k] || 0) + 1; return acc; }, {});

  return createPortal(
    <div className="fixed inset-0 z-[85] flex flex-col bg-bg" role="dialog" aria-modal="true" aria-label={`Anwesenheit ${fmtDate(date)}`}>
      <div className="flex items-center gap-2 border-b border-line bg-card px-3" style={{ paddingTop: 'max(env(safe-area-inset-top), 0.6rem)', paddingBottom: '0.6rem' }}>
        <button onClick={onClose} className="inline-flex items-center gap-1.5 rounded-full bg-subtle px-3 py-2 text-sm text-ivory"><ArrowLeft size={18} /> Zurück</button>
        <div className="min-w-0 flex-1 text-center">
          <div className="truncate text-sm font-medium text-ivory">{fmtDate(date)}</div>
          <div className="text-caption text-sage-muted">{rows ? `${counts.present || 0} da · ${counts.late || 0} spät · ${counts.left_early || 0} früher · ${(counts.sick || 0) + (counts.excused || 0)} entsch. · ${counts.unexcused || 0} fehlt · ${counts.open || 0} offen${counts.remote ? ` · ${counts.remote} online` : ''}${counts.other ? ` · ${counts.other} sonstige` : ''}` : ' '}</div>
        </div>
        <span className="w-16" />
      </div>
      <div className="flex-1 overflow-y-auto p-3 pb-10">
        {!rows ? <Spinner /> : rows.length === 0 ? <p className="p-4 text-sm text-sage-muted">Keine Schüler in dieser Klasse.</p> : (
          <>
            {open.length > 0 && (
              <div className="mb-3 flex justify-end">
                <Button size="sm" variant="outline" onClick={allPresent} disabled={!!busy}>Offene ohne Meldung auf „Da“</Button>
              </div>
            )}
            <ul className="space-y-2">
              {rows.map((r) => {
                const k = keyOf(r);
                return (
                  <li key={r.studentId} className={`rounded-xl border border-line bg-card p-3 ${busy === r.studentId ? 'opacity-60' : ''}`}>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-sm text-ivory">{r.name}{k === 'remote' && ' · Online'}{k === 'other' && ' · Sonstiges'}<AttendanceNote row={r} /></span>
                      {r.status !== 'open'
                        ? <button disabled={!!busy} onClick={() => clear(r)} className="min-h-11 shrink-0 text-caption text-sage-muted underline">Eintrag entfernen</button>
                        : <span className="shrink-0 text-caption text-sage-muted">kein Eintrag</span>}
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-1">
                      {DAY_STATUSES.map((opt) => (
                        <button
                          key={opt.key}
                          disabled={!!busy}
                          onClick={() => setStatus(r, opt)}
                          className={`rounded-lg min-h-11 px-1 py-2 text-xs font-medium transition ${k === opt.key ? opt.cls : 'bg-subtle text-sage'}`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    {k === 'late' && (
                      <label className="mt-2 flex items-center gap-2 text-xs text-sage">
                        Minuten zu spät:
                        <input
                          type="number"
                          min={0}
                          max={600}
                          key={r.version}
                          disabled={!!busy}
                          defaultValue={r.minutesLate || 0}
                          className="input w-20 py-1 text-sm"
                          onBlur={(e) => { const v = parseInt(e.target.value, 10); if (Number.isInteger(v) && v !== (r.minutesLate || 0)) setStatus(r, DAY_STATUSES[1], v); }}
                        />
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

// Hinweis für Lehrkräfte, wenn ein gemeinsamer Schultag ansteht.
const upcomingDays = (d) => (d?.days || []).filter((x) => x.date >= new Date().toISOString().slice(0, 10)).slice(0, 2);
export function SchoolDayBanner() {
  const [days, setDays] = useState(() => upcomingDays(peek('/school-days')));
  useEffect(() => { api.get('/school-days').then((d) => setDays(upcomingDays(d))).catch(() => {}); }, []);
  if (!days.length) return null;
  return (
    <div className="mb-4 rounded-2xl border border-gold/40 bg-gold/10 px-4 py-3 text-sm text-ivory flex items-start gap-3">
      <School size={18} className="text-gold shrink-0 mt-0.5" />
      <div>
        {days.map((d) => (
          <div key={d.id}><b>{d.isToday ? 'Heute' : fmtDate(d.date)}:</b> {d.title}, {d.startTime}–{d.endTime} Uhr – ganze Schule gemeinsam, eingecheckt wird mit dem Schul-QR-Code.</div>
        ))}
      </div>
    </div>
  );
}

// Gemeinsamer Unterricht der ganzen Koran-Schule (Leitung/Admin).
export function SchoolDaysCard() {
  const toast = useToast();
  const [days, setDays] = useState(() => peek('/school-days')?.days ?? null);
  const [show, setShow] = useState(false);
  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const [f, setF] = useState({ date: todayKey, startTime: '11:00', endTime: '14:00', title: 'Gemeinsamer Unterricht', lateAfterMinutes: 5 });
  const [load, warning] = useLessonRead('/school-days', d => setDays(d.days));
  const create = async (e) => {
    e.preventDefault();
    try {
      await api.post('/school-days', { ...f, lateAfterMinutes: Number(f.lateAfterMinutes) });
      toast.push('Schultag angelegt – alle wurden benachrichtigt', 'success');
      setShow(false); load();
    } catch (err) { toast.push(err.message, 'error'); }
  };
  const remove = async (d) => {
    if (!window.confirm(`Gemeinsamen Unterricht am ${fmtDate(d.date)} löschen? Die Klassen haben dann wieder ihre eigenen Zeiten.`)) return;
    try { await api.del(`/school-days/${d.id}`); toast.push('Gelöscht', 'success'); load(); } catch (err) { toast.push(err.message, 'error'); }
  };
  const todayDay = days?.find((d) => d.isToday);
  return (
    <Card className="p-4 sm:p-5 mb-4">
      <CardHeader
        title="Gemeinsamer Unterricht (ganze Schule)"
        subtitle="Ein QR-Code für alle Klassen – nur an diesem Tag gültig"
        icon={School}
        action={<Button size="sm" onClick={() => setShow((x) => !x)}><Plus size={16} /> Neu</Button>}
      />
      <p className="px-4 pt-3 text-sm text-sage-muted">
        Normalerweise hat jede Klasse ihren eigenen QR-Code und ihre eigenen Zeiten (stellt die Lehrkraft ein). Nur wenn die ganze Koran-Schule gemeinsam Unterricht hat, legst du hier einen Tag an.
      </p>
      {show && (
        <form onSubmit={create} className="p-4 grid gap-3 grid-cols-2 lg:grid-cols-4 items-end">
          <div className="col-span-2 lg:col-span-4"><Field label="Bezeichnung"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
          <div className="col-span-2 lg:col-span-1"><Field label="Datum"><input type="date" className="input" min={todayKey} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required /></Field></div>
          <Field label="Beginn"><input type="time" className="input" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} required /></Field>
          <Field label="Ende"><input type="time" className="input" value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} required /></Field>
          <div className="col-span-2 lg:col-span-1"><Field label="Pünktlich bis (Min.)"><input type="number" inputMode="numeric" min="0" max="120" className="input" value={f.lateAfterMinutes} onChange={(e) => setF({ ...f, lateAfterMinutes: e.target.value })} /></Field></div>
          <div className="col-span-2 lg:col-span-4"><Button type="submit">Anlegen & alle benachrichtigen</Button></div>
        </form>
      )}
      {todayDay?.code && (
        <div className="p-4 max-w-md mx-auto w-full">
          <QrStage value={todayDay.code} title={todayDay.title} subtitle={`Heute · ${todayDay.startTime}–${todayDay.endTime}`} caption="Beim Ankommen scannen" size={210} />
          <div className="flex justify-center mt-3">
            <Button variant="outline" size="sm" onClick={() => printQrCode(todayDay.code, todayDay.title, 'Beim Ankommen scannen')}><Printer size={16} /> QR drucken</Button>
          </div>
        </div>
      )}
      {warning}
      {!days ? !warning && <SkeletonRows rows={2} bare /> : days.length === 0 ? <p className="p-4 text-sm text-sage-muted">Kein gemeinsamer Unterricht geplant.</p> : (
        <ul className="divide-y divide-line mt-2">
          {days.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-2.5 px-1">
              <CalendarDays size={16} className="text-mint shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-sm text-ivory">{fmtDate(d.date)} · {d.title}</div>
                <div className="text-xs text-sage-muted">{d.startTime}–{d.endTime} Uhr{d.createdByName ? ` · angelegt von ${d.createdByName}` : ''}</div>
              </div>
              {d.code && !d.isToday && d.date > todayKey && (
                <Button size="sm" variant="ghost" onClick={() => printQrCode(d.code, d.title, 'Beim Ankommen scannen')} aria-label="QR drucken"><Printer size={16} /></Button>
              )}
              <button onClick={() => remove(d)} className="p-1.5 rounded-lg text-sage-muted hover:text-status-absent hover:bg-status-absent/10" aria-label="Löschen"><Trash2 size={16} /></button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// Tagesüberblick für die DBZ-Leitung: nur Zahlen je Klasse, keine Namen.
export function SchoolTodayCard() {
  const [data, setData] = useState(() => peek('/school/today'));
  useEffect(() => {
    const load = () => api.get('/school/today').then(setData).catch(() => setData({ classes: [] }));
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []);
  if (!data) return <Card className="p-4 sm:p-5 mb-4"><SkeletonRows rows={2} bare /></Card>;
  const withLesson = data.classes.filter((c) => c.lessonToday);
  return (
    <Card className="p-4 sm:p-5 mb-4">
      <CardHeader title="Heute in der Schule" subtitle={withLesson.length ? `${withLesson.length} Klasse(n) haben heute Unterricht` : 'Heute hat keine Klasse Unterricht'} icon={Gauge} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 p-3">
        {(withLesson.length ? withLesson : data.classes).map((c) => (
          <div key={c.id} className="rounded-xl border border-line bg-subtle/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ivory font-medium">{c.name}</span>
              <span className="text-xs text-sage-muted">{WEEKDAYS[c.weekday]?.slice(0, 2)} {c.startTime}–{c.endTime}</span>
            </div>
            <div className="mt-2 grid grid-cols-4 gap-1 text-center text-xs">
              <div><div className="text-lg text-status-present font-semibold">{c.present}</div>da</div>
              <div><div className="text-lg text-status-late font-semibold">{c.late}</div>spät</div>
              <div><div className="text-lg text-status-excused font-semibold">{c.excused}</div>entsch.</div>
              <div><div className="text-lg text-sage font-semibold">{c.open}</div>offen</div>
            </div>
            {c.lateUnexcused > 0 && <div className="text-caption text-status-absent mt-1">{c.lateUnexcused} davon unentschuldigt zu spät</div>}
          </div>
        ))}
      </div>
    </Card>
  );
}

// Viele Unterrichtstage auf einmal nachtragen (z. B. ab Schuljahresbeginn):
// Vorschau je Tag, Ferientage abwählen, dann nachtragen; jederzeit rückgängig.
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function lastYearStart() {
  const now = new Date();
  const y = now.getMonth() >= 8 ? now.getFullYear() - 1 : now.getFullYear() - 2;
  return `${y}-09-01`;
}
export function BackfillCard({ classId, onChanged }) {
  const toast = useToast();
  const [from, setFrom] = useState(lastYearStart);
  const [to, setTo] = useState(() => isoLocal(new Date(Date.now() - 86400000)));
  const [unexcused, setUnexcused] = useState(true);
  const [pendingAsExcused, setPendingAsExcused] = useState(false);
  const [preview, setPreview] = useState(null);
  const [off, setOff] = useState([]); // abgewählte Tage
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(null);
  const loadHistory = () => api.get(`/classes/${classId}/backfill`).then((d) => setHistory(d)).catch(() => setHistory(false));
  useEffect(() => { loadHistory(); }, [classId]);
  const body = { from, to, unexcused, pendingAsExcused };
  const runPreview = async (next = body) => {
    setBusy(true);
    try { setPreview(await api.post(`/classes/${classId}/backfill`, { ...next, dryRun: true })); }
    catch (err) { toast.push(err.message, 'error'); setPreview(null); }
    finally { setBusy(false); }
  };
  // Optionen ändern -> Vorschau gleich neu rechnen.
  const setOpt = (patch) => {
    if ('unexcused' in patch) setUnexcused(patch.unexcused);
    if ('pendingAsExcused' in patch) setPendingAsExcused(patch.pendingAsExcused);
    if (preview) runPreview({ ...body, ...patch });
  };
  const chosen = preview ? preview.days.filter((d) => !off.includes(d.date)) : [];
  const sum = (k) => chosen.reduce((t, d) => t + d.counts[k], 0);
  const apply = async () => {
    if (!chosen.length) return;
    if (!window.confirm(`${chosen.length} Unterrichtstag(e) nachtragen? Vorher wird automatisch eine Sicherung angelegt; der Nachtrag lässt sich danach zurücknehmen.`)) return;
    setBusy(true);
    try {
      const r = await api.post(`/classes/${classId}/backfill`, { ...body, dryRun: false, dates: chosen.map((d) => d.date) });
      toast.push(`${r.days} Tag(e) nachgetragen, ${r.entries} Einträge`, 'success');
      setPreview(null); setOff([]);
      loadHistory(); onChanged?.();
    } catch (err) { toast.push(err.message, 'error'); } finally { setBusy(false); }
  };
  const undo = async (b) => {
    if (!window.confirm(`Nachtrag vom ${new Date(b.at).toLocaleDateString('de-DE')} zurücknehmen? Seither von Hand geänderte Einträge bleiben erhalten.`)) return;
    try {
      const r = await api.del(`/classes/${classId}/backfill/${b.id}`);
      toast.push(`Zurückgenommen: ${r.entries} Einträge, ${r.days} leere Tage`, 'success');
      loadHistory(); onChanged?.();
    } catch (err) { toast.push(err.message, 'error'); }
  };
  if (history === false) return null; // keine Berechtigung (z. B. Vertretung)
  const weekday = WEEKDAYS[preview?.weekday ?? history?.weekday ?? 6];
  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Viele Tage auf einmal nachtragen" subtitle={`Jeder ${weekday} im Zeitraum gilt als Unterrichtstag`} icon={CalendarDays} />
      <div className="grid grid-cols-2 gap-2">
        <Field label="Von"><input type="date" className="input" value={from} onChange={(e) => { setFrom(e.target.value); setPreview(null); }} /></Field>
        <Field label="Bis"><input type="date" className="input" value={to} max={isoLocal(new Date(Date.now() - 86400000))} onChange={(e) => { setTo(e.target.value); setPreview(null); }} /></Field>
      </div>
      <div className="mt-3 space-y-2 text-sm">
        <label className="flex items-start gap-2.5">
          <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[rgb(var(--c-mint))]" checked={unexcused} onChange={(e) => setOpt({ unexcused: e.target.checked })} />
          <span className="min-w-0 text-sage [overflow-wrap:anywhere]">Wer an einem erfassten Tag fehlt und sich nicht abgemeldet hat, gilt als <b className="text-ivory">unentschuldigt</b>.<span className="block text-caption text-sage-muted">Tage, an denen noch niemand eingetragen ist, bleiben offen – sonst stünde die ganze Klasse als unentschuldigt da.</span></span>
        </label>
        <label className="flex items-start gap-2.5">
          <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[rgb(var(--c-mint))]" checked={pendingAsExcused} onChange={(e) => setOpt({ pendingAsExcused: e.target.checked })} />
          <span className="min-w-0 text-sage [overflow-wrap:anywhere]">Noch <b className="text-ivory">offene Entschuldigungen</b> als entschuldigt übernehmen.<span className="block text-caption text-sage-muted">Bestätigte Entschuldigungen werden immer übernommen. Verspätungen werden noch nicht nachgetragen.</span></span>
        </label>
      </div>
      <div className="pt-3"><Button variant="outline" onClick={() => { setOff([]); runPreview(); }} disabled={busy || !from || !to}>Vorschau</Button></div>

      {preview && (
        <div className="mt-4 space-y-3">
          {preview.days.length === 0 ? <p className="text-sm text-sage-muted">Im Zeitraum liegt kein {weekday}.</p> : (
            <>
              <p className="text-footnote text-sage-muted">{chosen.length} von {preview.days.length} Tagen ausgewählt – Ferien oder ausgefallene Tage einfach abwählen.</p>
              <ul className="divide-y divide-line max-h-80 overflow-y-auto dbz-scroll rounded-xl border border-line">
                {preview.days.map((d) => {
                  const on = !off.includes(d.date);
                  const parts = [
                    d.existing ? `${d.existing} schon erfasst` : null,
                    d.counts.excused ? `+${d.counts.excused} entschuldigt` : null,
                    d.counts.leftEarly ? `+${d.counts.leftEarly} früher gegangen` : null,
                    d.counts.present ? `+${d.counts.present} da (verspätet gemeldet)` : null,
                    d.counts.unexcused ? `+${d.counts.unexcused} unentschuldigt` : null,
                    d.open ? `${d.open} offen` : null,
                  ].filter(Boolean);
                  return (
                    <li key={d.date}>
                      <label className={`flex items-start gap-3 px-3 py-2.5 ${on ? '' : 'opacity-50'}`}>
                        <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[rgb(var(--c-mint))]" checked={on} onChange={() => setOff((o) => (on ? [...o, d.date] : o.filter((x) => x !== d.date)))} />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5 text-sm text-ivory">{fmtDate(d.date)}{!d.hasSession && <Badge tone="neutral">neu</Badge>}{!d.taken && <Badge tone="late">noch nichts erfasst</Badge>}</span>
                          <span className="block text-caption text-sage-muted">{parts.join(' · ') || 'keine Änderung'}</span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <div className="rounded-xl bg-subtle px-3 py-2.5 text-sm text-sage">
                Wird eingetragen: <b className="text-ivory">{sum('excused')}</b> entschuldigt · <b className="text-ivory">{sum('unexcused')}</b> unentschuldigt · <b className="text-ivory">{sum('leftEarly')}</b> früher gegangen · <b className="text-ivory">{sum('present')}</b> da
                {preview.totals.pendingSkipped > 0 && !pendingAsExcused && <span className="block text-caption text-sage-muted">{preview.totals.pendingSkipped} offene Entschuldigung(en) bleiben offen (Häkchen oben setzen, um sie zu übernehmen).</span>}
              </div>
              <Button onClick={apply} disabled={busy || !chosen.length}><CalendarPlus size={16} /> {chosen.length} Tag(e) nachtragen</Button>
            </>
          )}
        </div>
      )}

      {history?.backfills?.length > 0 && (
        <div className="mt-5 border-t border-line pt-3">
          <div className="text-sm text-ivory mb-1.5">Bisherige Nachträge</div>
          <ul className="space-y-1.5">
            {history.backfills.map((b) => (
              <li key={b.id} className={`flex items-center gap-2 text-sm ${b.undoneAt ? 'opacity-50' : ''}`}>
                <span className="flex-1 min-w-0 text-sage">
                  {fmtDate(b.from)} – {fmtDate(b.to)} · {b.days} Tage, {b.entries} Einträge
                  <span className="block text-caption text-sage-muted"><span data-noi18n>{b.byName}</span>, {new Date(b.at).toLocaleDateString('de-DE')}{b.undoneAt ? ' · zurückgenommen' : ''}</span>
                </span>
                {!b.undoneAt && <Button size="sm" variant="ghost" onClick={() => undo(b)}>Rückgängig</Button>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
