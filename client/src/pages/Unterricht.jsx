import {restoreDrafts,pendingFor,queueAttendance,discardAttendance,syncAttendance} from '../lib/attendanceDrafts.js';
import { useSearchParams } from 'react-router-dom';
import AttendanceNote from '../components/AttendanceNote.jsx';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useAuth } from '../lib/AuthContext.jsx';
import { Play, Square, QrCode, RefreshCw, Users2, DoorOpen, Printer, Clock, Trash2, ListChecks, RotateCcw, ChevronDown, MoreHorizontal } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api, peek } from '../lib/api.js';
import { Card, CardHeader, Button, Badge, StatusBadge, Spinner, SkeletonRows, Section, ListGroup, Segmented, EmptyState, useToast, useSelection, SelectCheck, SelectionBar } from '../components/ui.jsx';
import { QrStage, printQrCode } from '../components/QrCode.jsx';
import { ClassSettingsCard, SessionHistoryCard, SchoolDaysCard, SchoolTodayCard, SchoolDayBanner, BackfillCard } from './UnterrichtParts.jsx';

const STATUSES = [
  ['present', 'Anwesend'],
  ['late', 'Verspätet'],
  ['excused', 'Entschuldigt'],
  ['unexcused', 'Unentschuldigt'],
  ['left_early', 'Früher gegangen'],
];

// Farbige Markierung pro Zeile – Anwesenheit auf einen Blick (grün/gelb/blau/rot).
const ROW_TINT = {
  present: 'border-status-present bg-status-present/[0.07]',
  late: 'border-status-late bg-status-late/[0.07]',
  left_early: 'border-status-late bg-status-late/[0.07]',
  excused: 'border-status-excused bg-status-excused/[0.07]',
  unexcused: 'border-status-absent bg-status-absent/[0.07]',
};
const rowTint = (status) => ROW_TINT[status] || 'border-line';
const DOT = { present: 'bg-status-present', late: 'bg-status-late', left_early: 'bg-status-late', excused: 'bg-status-excused', unexcused: 'bg-status-absent' };
const choices = r => r.canDecide === false ? STATUSES.filter(([v]) => !['excused','unexcused'].includes(v)) : STATUSES;
const sourceLabel = {manual:'Manuell', decision:'Antrag entschieden', import:'Import', backfill:'Nachtrag', closing:'Unterrichtsabschluss', draft:'Noch nicht synchronisiert'};
const checkInfo = (r) => [
  r.checkInAt ? `Check-in ${new Date(r.checkInAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : 'Kein Check-in',
  r.provisional==='missing' ? 'Vorläufig unentschuldigt · Scan noch möglich' : null,
  r.provisional==='expected' ? 'Wird später erwartet' : null,
  r.pendingExcuse ? 'Entschuldigung in Prüfung' : null,
  r.status === 'late' && r.minutesLate ? `${r.minutesLate} Min verspätet${r.lateUnexcused ? ' (unentschuldigt)' : ''}` : null,
  ({ remote: 'Online', other: 'Sonstiges' })[r.status],
  !r.canDecide && !r.readOnly && ({excused:'Entschuldigt', unexcused:'Unentschuldigt'})[r.status],
  r.source === 'qr' ? (r.qrConfirmed ? 'QR vor Ort bestätigt' : 'QR') : sourceLabel[r.source],
].filter(Boolean).join(' · ');

// „…“-Menü je Schüler (Handy): seltene Aktionen, damit die Zeile ruhig bleibt.
function RowMenu({ r, onEarly, onDelete }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`Weitere Aktionen für ${r.name}`}
        className="grid place-items-center h-11 w-11 rounded-full text-sage-muted hover:bg-hover"><MoreHorizontal size={18} /></button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="dbz-pop absolute right-0 top-10 z-40 w-56 rounded-2xl bg-card dark:bg-elevated border border-line/70 shadow-float overflow-hidden divide-y divide-line/70" style={{ transformOrigin: 'top right' }}>
            <button type="button" onClick={() => { setOpen(false); onEarly(); }} className="w-full text-left px-4 h-11 text-body text-ivory hover:bg-hover">Früher gegangen</button>
            {onDelete && <button type="button" onClick={() => { setOpen(false); onDelete(); }} className="w-full text-left px-4 h-11 text-body text-status-absent hover:bg-hover">Eintrag löschen</button>}
          </div>
        </>
      )}
    </div>
  );
}

const SHORT = { present: 'Da', late: 'Spät', excused: 'Entsch.', unexcused: 'Fehlt', left_early: 'Früher' };
const CHIP_ON = {
  present: 'bg-status-present text-white',
  late: 'bg-status-late text-white',
  left_early: 'bg-status-late text-white',
  excused: 'bg-status-excused text-white',
  unexcused: 'bg-status-absent text-white',
};

function LateMinutes({ row, onSave }) {
  const [minutes, setMinutes] = useState(String(row.minutesLate || ''));
  const [busy, setBusy] = useState(false);
  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    try { await onSave(row.studentId, 'late', Number(minutes)); }
    finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="flex items-center flex-wrap gap-2 mt-2">
      <label className="flex items-center gap-2 text-subhead text-sage">
        <input type="number" inputMode="numeric" min="0" max="600" required value={minutes}
          onChange={e => setMinutes(e.target.value)} aria-label={`Minuten zu spät für ${row.name}`}
          className="input w-20 min-h-11 text-base text-center" />
        Minuten
      </label>
      <Button type="submit" variant="outline" disabled={busy || !minutes || Number(minutes) === row.minutesLate}>Speichern</Button>
    </form>
  );
}

export default function Unterricht() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('sitzung');
  const { user } = useAuth();
  // Leitung/Admin führen keinen Klassenunterricht: Tagesüberblick + gemeinsamer Schultag.
  if (user?.role === 'leitung' || user?.role === 'super_admin') {
    return (
      <AppLayout title="Unterricht">
        {user.role === 'leitung' && <SchoolTodayCard />}
        <SchoolDaysCard />
      </AppLayout>
    );
  }
  return <TeacherUnterricht key={user.id+':'+requested} requested={requested} selectSession={id => setParams(id ? { sitzung: id } : {}, { replace: true })} />;
}

function TeacherUnterricht({ requested, selectSession }) {
  const [historyRev, setHistoryRev] = useState(0); // Tagesliste nach Sammel-Nachtrag neu laden
  const toast = useToast();
  // Zuletzt geladener Stand sofort zeigen (lädt im Hintergrund neu).
  const [cached] = useState(() => {
    const t = peek('/sessions/today');
    const id = requested ? t?.sessions?.find(s => s.id === requested)?.id : t?.sessions?.[0]?.id;
    return { t: id ? t : null, id, att: id ? peek(`/sessions/${id}/attendance`) : null };
  });
  const [sessions, setSessions] = useState(cached.t?.sessions ?? null);
  const [active, setActive] = useState(cached.id ?? null); // session id
  const [conflict, setConflict] = useState(null);
  const [savedRows, setAttendance] = useState(cached.att?.attendance ?? null);
  const [session, setSession] = useState(cached.att?.session ?? null);
  const {user}=useAuth();
  const [,redraw]=useState(0);
  const [syncError,showError]=useState('');
  const flushing=useRef(false);
  const [online,isOnline]=useState(navigator.onLine);
  const queue=pendingFor(active);
  const byStudent=new Map(queue.map(x=>[x.studentId,x]));
  const attendance=savedRows?.map(row=>{
    const change=byStudent.get(row.studentId);
    return change?{...row,canConfirm:false,source:'draft',provisional:null,lateUnexcused:false,status:change.status,minutesLate:change.minutesLate}:row;
  });
  const [qr, setQr] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!qr) return;
    const id = setTimeout(() => setQr(null), Math.max(0, Date.parse(qr.expiresAt) - Date.now()));
    return () => clearTimeout(id);
  }, [qr]);
  const [door, setDoor] = useState(null); // fester Tür-QR der Klasse
  const [doorOpen, setDoorOpen] = useState(false);

  const [sessionError, setSessionError] = useState(null);
  const [attendanceError, setAttendanceError] = useState(null);
  const latest = useRef(0);
  const pendingAttendance = useRef(false);
  const loadSessions = () => api.get('/sessions/today').then((d) => {
    setSessionError(null);
    setSessions(d.sessions);
    setActive(sid => d.sessions.some(s => s.id === sid) ? sid
      : requested ? d.sessions.find(s => s.id === requested)?.id ?? null : d.sessions[0]?.id ?? null);
  }).catch(setSessionError);
  useEffect(() => { loadSessions(); }, []);

  const loadAttendance = useCallback(async (sid) => {
    if (!sid) return;
    const seq = ++latest.current;
    pendingAttendance.current = true;
    try {
      const d = await api.get(`/sessions/${sid}/attendance`);
      if (seq !== latest.current) return;
      await restoreDrafts(user.id,sid,d.draftKey);
      if(seq!==latest.current)return;
      setAttendanceError(null);isOnline(true);
      setAttendance(d.attendance);
      setSession(d.session);
      if (!d.session?.hasActiveQr) setQr(null);
      if (d.session?.classId) api.get(`/classes/${d.session.classId}/checkin-qr`)
        .then((qr) => { if (seq === latest.current) setDoor(qr); }).catch(() => {});
    } catch (err) {
      if (seq === latest.current) {
        if(err.network) isOnline(false);
        setAttendanceError(err);
      }
    } finally {
      if (seq === latest.current) pendingAttendance.current = false;
    }
  }, [user.id]);

  const flush=useCallback(async()=>{
    if(!active||flushing.current||!navigator.onLine)return;
    flushing.current=true;
    try{
      const problem=await syncAttendance(active,body=>api.post('/sessions/'+active+'/attendance',body));
      showError(problem?.error.message||'');
      redraw(x=>x+1);
      await loadAttendance(active);
    }finally{flushing.current=false;}
  },[active,loadAttendance]);
  useEffect(()=>{
    const off=()=>isOnline(false);
    const on=()=>{isOnline(true);flush();};
    const warn=e=>{if(pendingFor(active).length){e.preventDefault();e.returnValue='';}};
    window.addEventListener('offline',off);window.addEventListener('online',on);
    window.addEventListener('beforeunload',warn);
    if(pendingFor(active).length && navigator.onLine)flush();
    const timer=setInterval(()=>{if(!document.hidden&&!syncError&&navigator.onLine&&pendingFor(active).length)flush()},12000);
    return ()=>{clearInterval(timer);window.removeEventListener('offline',off);window.removeEventListener('online',on);window.removeEventListener('beforeunload',warn)};
  },[active,flush,syncError]);
  const changeSession = async action => {
    if(queue.length)return toast.push('Bitte zuerst die vorgemerkten Einträge abgleichen.','error');
    if (busy || !active || session?.id !== active) return;
    setBusy(true);
    try {
      const d = await api.post(`/sessions/${active}/${action}`, {});
      if (action === 'qr') {
        ++latest.current;
        pendingAttendance.current = false;
        setQr(d);
        return;
      }
      setSession(d.session);
      if (!d.session.hasActiveQr) setQr(null);
      toast.push(({ start: 'Unterricht gestartet', end: 'Unterricht beendet', 'checkin-open': 'Check-in geöffnet' })[action], 'success');
      await loadAttendance(active);
    } catch (err) {
      toast.push(err.message, 'error');
      if (err.status === 409) loadSessions();
    } finally { setBusy(false); }
  };

  const rotateDoorCode = async () => {
    if (!door || !window.confirm('Neuen Tür-Code erzeugen? Der alte Ausdruck/QR wird dadurch ungültig und muss neu aufgehängt werden.')) return;
    try {
      await api.post(`/classes/${session.classId}/checkin-qr/rotate`);
      await loadAttendance(active);
      toast.push('Neuer Tür-Code erzeugt – bitte neu ausdrucken & aufhängen', 'success');
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  useEffect(() => {
    if (!active || attendanceError || !online) return;
    loadAttendance(active);
    // Die Wiederholungen eines Abrufs können länger als das Intervall dauern.
    // Ein laufender Abruf muss sein Ergebnis oder seinen Fehler anzeigen können.
    const t = setInterval(() => {
      if (!document.hidden && !pendingAttendance.current) loadAttendance(active);
    }, 8000);
    return () => clearInterval(t);
  }, [active, loadAttendance, attendanceError, online]);

  const setStatus = async (studentId, status, minutesLate) => {
    const row = attendance?.find(r => r.studentId === studentId);
    if (!row || session?.id !== active || flushing.current) return;
    if(session.cancelled&&session.status!=='ended')return toast.push('Der Unterricht entfällt.','error');
    const keep=()=>{
      if(session.status==='ended')return toast.push('Abgeschlossene Stunden nur online korrigieren.','error');
      const entry=queueAttendance({sessionId:active,studentId,status,minutesLate,version:row.version,actor:user.id});
      entry.saved.then(()=>redraw(n=>n+1));
      redraw(x=>x+1);
    };
    if(!navigator.onLine || !online || queue.length){keep();return;}
    try {
      await api.post(`/sessions/${active}/attendance`, { studentId, status, minutesLate, version: row.version });
      setConflict(null);
    } catch (err) {
      if(err.network){keep();isOnline(false);}
      else if (err.status === 409) setConflict({ studentId, status, minutesLate, sessionId: active });
      else toast.push(err.message, 'error');
    } finally { await loadAttendance(active); }
  };
  const selection = useSelection();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [confirming, setConfirming] = useState(null);
  const confirmScan = async row => {
    if (confirming || !online || byStudent.has(row.studentId) || session?.id !== active) return;
    setConfirming(row.studentId);
    try {
      await api.post('/sessions/' + active + '/attendance/confirm', {
        studentId: row.studentId, version: row.version,
      });
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      await loadAttendance(active);
      setConfirming(null);
    }
  };
  const confirmation = row => row.canConfirm && !selection.active && (
    <button type="button" className="block min-h-11 text-sm font-semibold text-mint disabled:opacity-60"
      disabled={!online || Boolean(confirming)} aria-label={row.name + ' vor Ort bestätigen'}
      onClick={() => confirmScan(row)}>
      {!online ? 'Bestätigung nur online' : confirming === row.studentId ? 'Speichert …' : 'Vor Ort bestätigen'}
    </button>
  );
  const hasEntry = (r) => !r.readOnly && (Boolean(r.source) || STATUSES.some(([v]) => v === r.status));
  const deleteEntries = async (ids) => {
    if (queue.length || flushing.current) return toast.push('Vor dem Löschen bitte die Anwesenheit abgleichen.', 'error');
    if (!window.confirm(`${ids.length} Anwesenheitseintrag/-einträge löschen? Die Schüler haben für diese Sitzung dann keinen Eintrag mehr.`)) return;
    let ok = 0;
    for (const sid of ids) {
      const version = attendance.find(r => r.studentId === sid)?.version;
      try { await api.del(`/sessions/${active}/attendance/${sid}?version=${encodeURIComponent(version)}`); ok++; }
      catch (err) { toast.push(err.message, 'error'); }
    }
    toast.push(`${ok} Eintrag/Einträge gelöscht`, 'success');
    selection.clear();
    loadAttendance(active);
  };
  const resetSession = async () => {
    if(queue.length)return toast.push('Zuerst abgleichen.','error');
    if (!window.confirm('Diese Sitzung komplett zurücksetzen? Alle Anwesenheitseinträge dieser Sitzung werden gelöscht und die Sitzung steht wieder auf „geplant". (z. B. nach einem Probedurchlauf)')) return;
    try {
      const d = await api.post(`/sessions/${active}/reset`);
      setSession(d.session);
      setQr(null);
      toast.push(`Sitzung zurückgesetzt (${d.removed} Einträge gelöscht)`, 'success');
      loadAttendance(active);
    } catch (err) { toast.push(err.message, 'error'); }
  };

  // Erst zeigen, wenn Sitzung UND Anwesenheit da sind -- sonst springt die
  // Seite, wenn Knöpfe und Liste nachträglich erscheinen (gemessen: CLS 0,2).
  if (sessionError || (active && attendanceError && !(attendanceError.network && savedRows && session?.id===active))) return <AppLayout title="Unterricht">
    <LoadError error={sessionError || attendanceError} retry={sessionError ? loadSessions : () => loadAttendance(active)} />
  </AppLayout>;
  if (sessions && requested && !active) return <AppLayout title="Unterricht">
    <Card className="p-5">
      <p className="text-ivory">Diese Stunde ist heute nicht mehr verfügbar.</p>
      <Button className="mt-4" onClick={() => selectSession(null)}>Heutige Stunden anzeigen</Button>
    </Card>
  </AppLayout>;
  if (!sessions || (sessions.length > 0 && session?.id !== active)) return <AppLayout title="Unterricht"><Spinner /></AppLayout>;
  if (!sessions.length) return <AppLayout title="Unterricht"><Card><EmptyState icon={Users2} title="Heute kein Unterricht" text="Heute ist keine Sitzung für deine Klassen geplant." /></Card></AppLayout>;

  const counts = (attendance || []).reduce((m, r) => { m[r.status] = (m[r.status] || 0) + 1; return m; }, {});
  const term = query.trim().toLocaleLowerCase('de');
  const visibleRows = (attendance || []).filter(r =>
    (filter === 'all' || (filter === 'qr' ? r.canConfirm : filter === 'pending' ? r.pendingExcuse : r.status === filter))
    && (!term || r.name?.toLocaleLowerCase('de').includes(term)));
  const unchecked = attendance?.filter(r => r.canConfirm).length || 0;
  const changed = conflict?.sessionId === active && attendance?.find(r => r.studentId === conflict.studentId);
  const describe = status => STATUSES.find(([k]) => k === status)?.[1] || ({ remote: 'Online', other: 'Sonstiges' })[status] || 'Offen';
  const statusLabel = session?.status === 'active' ? 'Läuft' : session?.status === 'ended' ? 'Beendet' : 'Geplant';

  return (
    <AppLayout title="Unterricht">
      <SchoolDayBanner />
      {(!online||queue.length>0)&&<section className="mb-4 border-l-4 border-status-late pl-4" role="status">
        <strong>{online?'Abgleich ausstehend':'Offline'} · {queue.length} vorgemerkt</strong>
        <p className="text-sm">{queue.length&&queue.every(r=>r.storageName)?'Verschlüsselt auf diesem Gerät vorgemerkt. Zum Abgleich dieselbe Stunde heute wieder öffnen.':'Bis zur Sicherung bitte diesen Tab offen lassen.'} Vor dem Kontowechsel abgleichen.</p>
        {syncError&&<p role="alert">{syncError}</p>}
        {queue.map(x=><div key={x.key} className="flex items-center justify-between flex-wrap gap-2">
          <span>{savedRows?.find(r=>r.studentId===x.studentId)?.name||'Eintrag'} · {describe(x.status)} {x.minutesLate||''}</span>
          <button className="min-h-11 text-mint-light" onClick={()=>{if(!flushing.current){discardAttendance(x);redraw(n=>n+1);showError('');}}}>Verwerfen</button>
        </div>)}
        <Button size="sm" onClick={flush}>Jetzt abgleichen</Button>
      </section>}
      {sessions.length > 1 && (
        <Segmented className="w-full mb-4" options={sessions.map((s) => [s.id, s.className])} value={active} onChange={selectSession} />
      )}

      {/* Sitzung */}
      <Card className="p-5 mb-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-title2 font-bold text-ivory truncate" data-noi18n>{session?.className || 'Sitzung'}</h2>
            {session && <p className="text-subhead text-sage-muted mt-0.5">{new Date(session.scheduledStart).toLocaleString('de-DE', { weekday: 'long', hour: '2-digit', minute: '2-digit' })} Uhr</p>}
          </div>
          <Badge tone={session?.status === 'active' ? 'present' : 'neutral'}>{statusLabel}</Badge>
        </div>
        {session?.cancelled&&<p role="status" className="font-semibold py-3">Unterricht entfällt · kein Check-in und keine automatischen Fehlzeiten.</p>}
        {session && !session.cancelled && session.status !== 'ended' && Date.parse(session.scheduledEnd) <= Date.now() && (
          <p role="status" className="mt-3 border-l-2 border-current pl-3 text-status-late text-sm">
            Die geplante Stunde ist vorbei. Ein Scan zählt ab dem geplanten Beginn
            um {new Date(session.scheduledStart).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Berlin'})} Uhr.
            Frühere Ankünfte bitte mit der tatsächlichen Zeit nachtragen.
          </p>
        )}
        {!session?.cancelled&&session?.lateFrom&&session.status!=='ended'&&<p className="text-sm text-sage mt-2">Ab {new Date(session.lateFrom).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Berlin'})} Uhr verspätet · Minuten zählen ab Unterrichtsbeginn</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {!session?.cancelled&&session?.status !== 'active' && session?.status !== 'ended' && (
            <Button size="lg" className="flex-1 sm:flex-none" disabled={busy} onClick={() => changeSession('start')}><Play size={18} /> Unterricht starten</Button>
          )}
          {session?.status === 'active' && (
            <>
              {!session.cancelled&&<Button className="flex-1 sm:flex-none" disabled={busy} onClick={() => changeSession('qr')}><QrCode size={18} /> Check-in-Code</Button>}
              <Button variant="danger" className="flex-1 sm:flex-none" disabled={busy} onClick={() => changeSession('end')}><Square size={16} /> Beenden</Button>
            </>
          )}
          {(session?.status && session.status !== 'scheduled') || attendance?.some(hasEntry) ? (
            <Button variant="ghost" size="sm" disabled={busy || attendance?.some(r => r.readOnly && r.source)} onClick={resetSession}><RotateCcw size={15} /> Zurücksetzen</Button>
          ) : null}
        </div>

        {qr && (
          <div className="mt-4">
            <QrStage value={qr.token} title={session?.className} subtitle="Jetzt einchecken" size={230}>
              <div className="font-code text-2xl sm:text-3xl tracking-[0.15em] sm:tracking-[0.3em] uppercase break-all leading-snug">{qr.token}</div>
              <div className="text-xs opacity-80">Gültig bis {new Date(qr.expiresAt).toLocaleTimeString('de-DE')}</div>
            </QrStage>
          </div>
        )}
      </Card>

      {/* Anwesenheit – ein Tipp je Schüler */}
      <Section
        title="Anwesenheit"
        action={(
          <div className="flex items-center gap-1">
            {visibleRows.some(hasEntry) && !selection.active && (
              <Button variant="ghost" size="sm" onClick={() => selection.start()}><ListChecks size={15} /> Auswählen</Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => loadAttendance(active)} aria-label="Aktualisieren"><RefreshCw size={15} /></Button>
          </div>
        )}
        footer="Automatisch per Check-in – tippe einen Status an, um ihn zu korrigieren."
      >
        {attendance && (
          <Card flat className="grid grid-cols-3 gap-y-1 mb-3">
            {[['open', 'Offen', 'text-sage-muted'], ['present', 'Da', 'text-status-present'], ['late', 'Spät', 'text-status-late'], ['excused', 'Entschuldigt', 'text-status-excused'], ['left_early', 'Früher', 'text-sage'], ['unexcused', 'Fehlt', 'text-status-absent'],
              ['remote', 'Online', 'text-sage'], ['other', 'Sonstiges', 'text-sage']].filter(([k]) => !['remote', 'other'].includes(k) || counts[k]).map(([k, l, c]) => (
              <div key={k} className="py-3 text-center">
                <div className={`text-title2 font-semibold font-mono leading-none ${c}`}>{counts[k] || 0}</div>
                <div className="text-caption text-sage-muted mt-1">{l}</div>
              </div>
            ))}
          </Card>
        )}
         {!!counts.open && session?.status==='active' && <p role="status" className="text-subhead text-sage border-l-2 border-status-late px-3 py-2 mb-4">{counts.open} noch offen. Beim Abschluss werden fehlende Schüler ohne Abmeldung als unentschuldigt erfasst. Offene Anträge bleiben zur Prüfung.</p>}
        {changed && <div className="mb-3 p-3 bg-card border-l-4 border-status-late rounded-lg text-sm" role="alert">
          <strong>{changed.name} · Inzwischen geändert</strong>
          <p>Aktuell {describe(changed.status)}{changed.minutesLate ? ` (${changed.minutesLate} Min.)` : ''}. Deine Auswahl war „{describe(conflict.status)}“{conflict.minutesLate != null ? ` (${conflict.minutesLate} Min.)` : ''}.</p>
          <Button variant="ghost" onClick={() => setConflict(null)}>Stand behalten</Button>
          <Button variant="outline" onClick={() => setStatus(changed.studentId, conflict.status, conflict.minutesLate)}>Auswahl übernehmen</Button>
        </div>}
        {!attendance ? <SkeletonRows rows={4} /> : (
          <>
            {attendance.length > 0 && (
              <div className="flex items-center gap-3 border-b border-line mb-1">
                <input type="search" className="flex-1 w-0 min-w-0 bg-transparent text-body py-3 px-1"
                  aria-label="Schüler suchen" placeholder="Name suchen" disabled={selection.active}
                  value={query} onChange={e => setQuery(e.target.value)} />
                <select aria-label="Anwesenheit filtern" className="max-w-[53%] min-h-11 bg-transparent text-subhead font-medium text-mint"
                  value={filter} disabled={selection.active} onChange={e => setFilter(e.target.value)}>
                  <option value="all">Alle ({attendance.length})</option>
                  <option value="open">Noch offen ({counts.open || 0})</option>
                  <option value="late">Verspätet ({counts.late || 0})</option>
                  <option value="pending">Anträge in Prüfung</option>
                  {(unchecked > 0 || filter === 'qr') && <option value="qr">QR prüfen ({unchecked})</option>}
                </select>
              </div>
            )}
            {!visibleRows.length && <p role="status" className="py-4 text-sage-muted">
              {!attendance.length ? 'Keine Schüler zugeordnet.' : <>
                {filter === 'qr' && !unchecked ? 'Keine QR-Bestätigung offen.' : 'Keine Treffer.'}
                <button type="button" disabled={selection.active} className="min-h-11 ml-2 text-mint" onClick={() => {setQuery(''); setFilter('all');}}>Alle anzeigen</button>
              </>}
            </p>}
            {/* Handy: Zeile mit 4 Hauptzuständen, Seltenes im „…“-Menü */}
            <ListGroup className="md:hidden">
              {visibleRows.map((r) => (
                <div key={r.studentId}
                  onClick={() => { if (selection.active && hasEntry(r)) selection.toggle(r.studentId); }}
                  className={`px-4 py-3 ${selection.active && hasEntry(r) ? 'cursor-pointer active:bg-hover' : ''} ${selection.has(r.studentId) ? 'bg-mint/[0.06]' : ''}`}>
                  <div className="flex items-center gap-3">
                    {selection.active && (hasEntry(r) ? <SelectCheck checked={selection.has(r.studentId)} /> : <span className="w-5" />)}
                    <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${DOT[r.status] || 'bg-sage-muted/30'}`} aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div className="text-body font-medium text-ivory truncate" data-noi18n>{r.name}</div>
                      <div className="text-footnote text-sage-muted">{checkInfo(r)}<AttendanceNote row={r} /></div>{confirmation(r)}
                    </div>
                    {!r.readOnly && !selection.active && <RowMenu r={r} onEarly={() => setStatus(r.studentId, 'left_early')} onDelete={hasEntry(r) ? () => deleteEntries([r.studentId]) : null} />}
                  </div>
                  {r.readOnly && <p className="text-sm text-sage-muted py-2">{describe(r.status)} · Nur Ansicht</p>}
                  {!r.readOnly && !selection.active && (
                    <div className={r.canDecide === false ? "mt-2.5 grid grid-cols-2 gap-1.5" : "mt-2.5 grid grid-cols-4 gap-1.5"} role="radiogroup" aria-label={`Status von ${r.name}`}>
                      {choices(r).filter(([v]) => v !== 'left_early').map(([v, l]) => {
                        const on = r.status === v;
                        return (
                          <button key={v} type="button" role="radio" aria-checked={on} onClick={() => !on && setStatus(r.studentId, v)}
                            className={`min-h-11 rounded-lg text-footnote [overflow-wrap:anywhere] font-semibold px-1 transition-colors active:scale-[0.97] ${on ? CHIP_ON[v] : 'bg-subtle text-sage hover:text-ivory'}`}>
                            {SHORT[v] || l}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {!r.readOnly && r.status === 'late' && !selection.active && <LateMinutes key={r.version} row={r} onSave={setStatus} />}
                  {r.status === 'left_early' && !selection.active && <div className="mt-1.5 text-footnote text-status-late">Früher gegangen</div>}
                </div>
              ))}
            </ListGroup>

            {/* iPad & Mac: Tabelle, alle Zustände direkt anklickbar */}
            <Card flat className="hidden md:block overflow-x-auto">
              <table className="w-full text-subhead">
                <thead>
                  <tr className="text-left text-footnote text-sage-muted border-b border-line/70 bg-subtle/50">
                    {selection.active && <th className="w-10" />}
                    <th className="py-2.5 px-4 font-medium">Schüler</th>
                    <th className="py-2.5 px-3 font-medium">Check-in</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 pr-3 w-12"><span className="sr-only">Aktionen</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((r) => (
                    <tr key={r.studentId}
                      onClick={() => { if (selection.active && hasEntry(r)) selection.toggle(r.studentId); }}
                      className={`border-b border-line/60 last:border-0 ${selection.active && hasEntry(r) ? 'cursor-pointer hover:bg-hover/60' : ''} ${selection.has(r.studentId) ? 'bg-mint/[0.06]' : ''}`}>
                      {selection.active && <td className="pl-4">{hasEntry(r) && <SelectCheck checked={selection.has(r.studentId)} />}</td>}
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-3">
                          <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${DOT[r.status] || 'bg-sage-muted/30'}`} aria-hidden="true" />
                          <span className="font-medium text-ivory" data-noi18n>{r.name}</span><AttendanceNote row={r} />
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-sage-muted">{checkInfo(r)}{confirmation(r)}</td>
                      <td className="py-2 px-3">
                        <div className="inline-flex flex-wrap gap-0.5 rounded-[0.7rem] bg-subtle p-0.5 border border-line/60" role="radiogroup" aria-label={`Status von ${r.name}`}>
                          {choices(r).map(([v, l]) => {
                            const on = r.status === v;
                            return (
                              <button key={v} type="button" role="radio" aria-checked={on} disabled={r.readOnly || selection.active}
                                onClick={(e) => { e.stopPropagation(); if (!on) setStatus(r.studentId, v); }}
                                className={`rounded-[0.55rem] px-2.5 lg:px-3 py-1.5 text-footnote font-semibold whitespace-nowrap transition-colors ${on ? CHIP_ON[v] + ' shadow-sm' : 'text-sage-muted hover:text-ivory'}`}>
                                <span className="xl:hidden">{SHORT[v] || l}</span><span className="hidden xl:inline">{l}</span>
                              </button>
                            );
                          })}
                        </div>
                        {!r.readOnly && r.status === 'late' && !selection.active && <LateMinutes key={r.version} row={r} onSave={setStatus} />}
                      </td>
                      <td className="py-2 pr-3 text-right">
                        {!selection.active && hasEntry(r) && (
                          <button onClick={() => deleteEntries([r.studentId])} title="Eintrag löschen" aria-label={`Eintrag von ${r.name} löschen`}
                            className="grid place-items-center h-9 w-9 rounded-full text-sage-muted hover:text-status-absent hover:bg-status-absent/10"><Trash2 size={16} /></button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </>
        )}
      </Section>

      {/* Tür-QR-Code: eingeklappt, wird selten gebraucht */}
      {!session?.cancelled&&door?.sessionId === active && (
        <Section title="Tür-QR-Code">
          <Card className="overflow-hidden">
            <button type="button" onClick={() => setDoorOpen((v) => !v)} className="w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-hover">
              <span className="grid place-items-center h-8 w-8 rounded-[0.6rem] bg-mint/10 text-mint-light dark:text-mint shrink-0"><DoorOpen size={17} /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-body text-ivory">{door.window?.open ? `Check-in offen${door.checkinOpenUntil ? ` bis ${new Date(door.checkinOpenUntil).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : ''}` : 'Check-in gerade geschlossen'}</span>
                <span className="block text-footnote text-sage-muted">Fester Code zum Aufhängen – nur für diese Klasse</span>
              </span>
              <ChevronDown size={18} className={`text-sage-muted transition-transform ${doorOpen ? 'rotate-180' : ''}`} />
            </button>
            {doorOpen && (
              <div className="px-4 pb-5 border-t border-line/70 pt-4">
                <div className="max-w-sm mx-auto">
                  <QrStage value={door.code} title={session?.className} subtitle="Deen Bildungszentrum" caption="Beim Ankommen scannen" size={200}>
                    <span className="inline-flex items-center gap-1.5 text-sm px-3 py-1 rounded-full bg-black/25 text-white/90">
                      <Clock size={14} /> {door.window?.open ? 'Check-in offen' : 'Check-in gerade geschlossen'}
                    </span>
                  </QrStage>
                </div>
                <div className="flex gap-2 justify-center flex-wrap mt-4">
                  <Button variant="outline" size="sm" onClick={() => printQrCode(door.code, session?.className || 'Check-in', 'Beim Ankommen scannen')}><Printer size={15} /> Drucken</Button>
                  {!door.window?.open && <Button size="sm" disabled={busy} onClick={() => changeSession('checkin-open')}><DoorOpen size={15} /> Check-in öffnen</Button>}
                  <Button variant="ghost" size="sm" onClick={rotateDoorCode}><RefreshCw size={15} /> Neuer Code</Button>
                </div>
                <p className="text-footnote text-sage-muted mt-4 text-center">
                  Der Code bleibt immer gleich – einmal aufhängen genügt. Er öffnet automatisch kurz vor eurem Unterrichtsbeginn;
                  wer nach eurer Toleranz scannt, wird als verspätet geführt. Schluss ist um {door.autoClose} Uhr – oder wenn du „Beenden" drückst.
                </p>
              </div>
            )}
          </Card>
        </Section>
      )}

      {session?.classId && (
        <div className="grid gap-4 lg:grid-cols-2 items-start mt-7">
          <SessionHistoryCard key={`h-${session.classId}-${historyRev}`} classId={session.classId} className={session.className} onChanged={() => loadAttendance(active)} />
          <BackfillCard key={`b-${session.classId}`} classId={session.classId} onChanged={() => { setHistoryRev((n) => n + 1); loadAttendance(active); }} />
          <ClassSettingsCard key={`s-${session.classId}`} classId={session.classId} onSaved={() => loadAttendance(active)} />
        </div>
      )}
      <SelectionBar
        selection={selection}
        allIds={visibleRows.filter(hasEntry).map((r) => r.studentId)}
        actions={[{ label: 'Einträge löschen', icon: Trash2, variant: 'danger', onClick: () => deleteEntries([...selection.ids]) }]}
      />
    </AppLayout>
  );
}
