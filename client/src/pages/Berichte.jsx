import {Signature,Ink} from '../components/Signature.jsx';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Printer, GraduationCap, Table2, Sparkles, Wand2 } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api } from '../lib/api.js';
import { Card, CardHeader, Button, Badge, StatusBadge, Spinner, useToast } from '../components/ui.jsx';
import { useAuth } from '../lib/AuthContext.jsx';
import { GRADE_OPTIONS, gradeLabel, avgLabel } from '../lib/grades.js';
import { currentSchoolYear, schoolYearLabel, pastSchoolYears, periodQuery } from '../lib/schoolYear.js';

const MANAGER = ['klassenlehrer', 'vertretung', 'super_admin', 'leitung'];
const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString('de-DE', { dateStyle: 'medium' }) : '');
// Anwesenheitsquote für den gewählten Zeitraum: (Anwesend + Verspätet) / alle
// erfassten Sitzungen. Entschuldigtes Fehlen zählt NICHT als anwesend, senkt
// die Quote aber auch nicht als unentschuldigt -- es fließt separat in den
// "Unentschuldigt"-Wert ein. null (statt 0%) heißt: für den Zeitraum liegen
// noch keine erfassten Sitzungen vor, nicht "0 % anwesend".
const rate = (a) => (a.sessions ? Math.round(((a.present + a.late) / a.sessions) * 100) : null);
const rateLabel = (a) => (rate(a) == null ? 'Noch keine Daten' : `${rate(a)}%`);
const subjectName = (subjects, id) => subjects.find((s) => s.id === id)?.name || id;

// Monatsauswahl für die Auswertung (Gesamt + letzte 6 Monate).
function monthOptions() {
  const opts = [{ value: '', label: 'Zeugniszeitraum' }, { value: `sy:${currentSchoolYear()}`, label: `Laufendes Schuljahr ${schoolYearLabel(currentSchoolYear())}` }];
  const now = new Date();
  for (let i = 0; i < 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    opts.push({ value: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, label: d.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }) });
  }
  // Frühere Schuljahre (nur für Lehrkräfte/Leitung sichtbar, wie die ganze Seite).
  pastSchoolYears(2).forEach((y) => opts.push({ value: `sy:${y}`, label: `Schuljahr ${schoolYearLabel(y)}` }));
  return opts;
}
const MONTHS = monthOptions();

export default function Berichte() {
  const { user } = useAuth();
  return <ReportPage key={user.id} manager={MANAGER.includes(user.role)} />;
}

function ReportPage({ manager }) {
  const [active, setActive] = useState(null);
  const [busy, setBusy] = useState(false);
  const backToList = () => { if (!busy) setActive(null); };
  return (
    <AppLayout title="Zeugnisse" back={active ? backToList : undefined}>
      {manager
        ? <ManagerView active={active} setActive={setActive} busy={busy} setBusy={setBusy} />
        : <ReadView active={active} setActive={setActive} />}
    </AppLayout>
  );
}

// Fachnoten + Durchschnitt (Anzeige).
function GradesTable({ grades, subjects, effectiveAverage, averageOverride }) {
  const withGrades = (grades || []).filter((g) => g.grade != null);
  if (!withGrades.length && effectiveAverage == null) return null;
  return (
    <div className="rounded-lg border border-line bg-subtle p-4">
      <div className="text-sm text-ivory mb-2 inline-flex items-center gap-1.5"><GraduationCap size={15} /> Fachnoten</div>
      <div className="divide-y divide-line">
        {withGrades.map((g) => (
          <div key={g.subject} className="py-1.5 flex items-center justify-between text-sm">
            <span className="text-sage">{subjectName(subjects, g.subject)}</span>
            <span className="text-ivory font-mono">{gradeLabel(g.grade)}</span>
          </div>
        ))}
      </div>
      <div className="mt-3 pt-3 border-t border-line flex items-center justify-between">
        <span className="text-sm text-ivory">Gesamtdurchschnitt{averageOverride != null ? ' (angepasst)' : ''}</span>
        <span className="text-lg font-mono text-mint-light">{avgLabel(effectiveAverage)}</span>
      </div>
    </div>
  );
}

function ReportView({ report, subjects = [] }) {
  const d = report.data;
  return (
    <div className="space-y-4">
      <GradesTable grades={report.grades} subjects={report.subjects||subjects} effectiveAverage={report.effectiveAverage} averageOverride={report.averageOverride} />
      <details className="text-footnote text-sage-muted">
        <summary className="cursor-pointer py-2">Wie zählt die Anwesenheit?</summary>
        Die Quote zeigt, bei wie vielen erfassten Stunden das Kind anwesend war. Verspätete Ankunft zählt als anwesend.
        Entschuldigte und unentschuldigte Fehlzeiten senken die Quote gleichermaßen.
      </details>
      <div className="divide-y divide-line border-y border-line">
        <Stat label="Anwesenheitsquote" value={rateLabel(d.attendance)} tone={rate(d.attendance) == null ? 'neutral' : undefined} />
        <Stat label="Verspätungen" value={d.attendance.late} />
        <Stat label="Minuten zu spät" value={d.attendance.totalMinutesLate ?? 0} />
        <Stat label="Unentschuldigt" value={d.attendance.unexcused} tone={d.attendance.unexcused ? 'absent' : 'mint'} />
        <Stat label="Aufgaben bestanden" value={`${d.homework.passed}/${d.homework.total}`} />
        <Stat label="Verpasste Aufgaben" value={d.homework.missed} tone={d.homework.missed ? 'late' : 'mint'} />
        <Stat label="Prüfungen" value={d.exams?.count ? `${d.exams.count} · Ø ${d.exams.avgPercent} %` : '–'} />
        <Stat label="Eingereichte Audios" value={d.audios?.count ?? 0} />
        <Stat label="Aktivitäten / Spiele" value={d.activities?.count ?? 0} />
        <Stat label="Verhalten (+ / Hinweis)" value={`${d.behavior.positive} / ${d.behavior.hinweis}`} />
      </div>
      {report.teacherComment && (
        <div className="rounded-lg border border-line bg-subtle p-4">
          <div className="text-sm text-ivory mb-1">Kommentar der Lehrkraft</div>
          <p data-noi18n className="text-sage whitespace-pre-line">{report.teacherComment}</p>
        </div>
      )}
    </div>
  );
}

// Noten-Editor (Lehrkraft): Fachnote je Fach + berechneter Ø + Override.
function GradesEditor({ subjects, grades, onChange, computedAvg, override, onOverride }) {
  const setGrade = (subject, value) => {
    const v = value === '' ? null : Number(value);
    onChange((subjects || []).map((s) => {
      const cur = grades.find((g) => g.subject === s.id);
      return s.id === subject ? { subject: s.id, grade: v } : { subject: s.id, grade: cur ? cur.grade : null };
    }));
  };
  const gradeOf = (id) => grades.find((g) => g.subject === id)?.grade ?? '';
  return (
    <div className="rounded-lg border border-line p-4">
      <div className="text-sm text-ivory mb-3 inline-flex items-center gap-1.5"><GraduationCap size={16} /> Fachnoten</div>
      <div className="grid gap-2 sm:grid-cols-2">
        {subjects.map((s) => (
          <label key={s.id} className="flex items-center justify-between gap-2">
            <span className="text-sm text-sage">{s.name}</span>
            <select className="input w-28 py-1.5 text-sm" value={gradeOf(s.id)} onChange={(e) => setGrade(s.id, e.target.value)}>
              <option value="">–</option>
              {GRADE_OPTIONS.map((g) => <option key={g} value={g}>{gradeLabel(g)}</option>)}
            </select>
          </label>
        ))}
      </div>
      <div className="mt-4 pt-3 border-t border-line flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm">
          <span className="text-sage-muted">Berechneter Durchschnitt: </span>
          <span className="font-mono text-ivory">{avgLabel(computedAvg)}</span>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-sage">Ø überschreiben</span>
          <input type="number" min={1} max={6} step={0.1} className="input w-24 py-1.5 text-sm text-center"
            placeholder="auto" value={override ?? ''} onChange={(e) => onOverride(e.target.value === '' ? null : Number(e.target.value))} />
        </label>
      </div>
      <p className="text-caption text-sage-muted mt-2">Leer lassen = automatischer Durchschnitt. Ein eingetragener Wert überschreibt ihn im Zeugnis.</p>
    </div>
  );
}

function Stat({ label, value, tone = 'neutral' }) {
  const colors = { mint: 'text-mint-light', late: 'text-status-late', absent: 'text-status-absent' };
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 text-subhead">
      <span className="text-sage">{label}</span>
      <span className={`font-semibold tabular-nums text-right ${colors[tone] || 'text-ivory'}`}>{value}</span>
    </div>
  );
}

// --- Lehrer/Verwaltung -------------------------------------------------------
// Automatischer Leistungsstand + Notenvorschlag (nur Vorschlag – Lehrkraft entscheidet).
function StandingPanel({ standing, onApplyAverage }) {
  if (!standing) return null;
  if (!standing.available) {
    return <div className="rounded-lg border border-line bg-subtle p-4 text-sm text-sage-muted inline-flex items-center gap-2"><Sparkles size={15} /> {standing.summary}</div>;
  }
  return (
    <div className="rounded-lg border border-mint/30 bg-mint/[0.05] p-4">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="text-sm text-ivory inline-flex items-center gap-1.5"><Sparkles size={16} className="text-mint-light" /> Automatischer Notenvorschlag</div>
        <div className="text-right leading-none">
          <div className="text-2xl font-mono text-mint-light">{gradeLabel(standing.suggestedGradeHalf)}</div>
          <div className="text-[0.625rem] text-sage-muted mt-0.5">rechnerisch {avgLabel(standing.suggestedGrade)}</div>
        </div>
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {standing.dimensions.filter((d) => d.grade != null).map((d) => (
          <div key={d.key} className="flex items-start justify-between gap-2 text-xs">
            <span className="text-sage min-w-0"><span className="text-ivory">{d.label}</span> · {d.detail}</span>
            <span className="font-mono text-ivory shrink-0">{avgLabel(d.grade)}</span>
          </div>
        ))}
      </div>
      <p className="text-caption text-sage-muted mt-3">{standing.summary} Der Vorschlag ist unverbindlich – du entscheidest.</p>
      <div className="mt-3">
        <Button size="sm" variant="outline" onClick={() => onApplyAverage(standing.suggestedGradeHalf)}><Wand2 size={14} /> Als Gesamt-Ø übernehmen</Button>
      </div>
    </div>
  );
}

const liveAverage = (grades) => {
  const vals = (grades || []).map((g) => g.grade).filter((v) => typeof v === 'number');
  return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null;
};

function ManagerView({ active, setActive, busy, setBusy }) {
  const { user } = useAuth();
  const canRelease = user.role !== 'vertretung';
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const toast = useToast();
  const [ink,setInk]=useState([]);
  const [template,setTemplate]=useState(null);
  const [periods, setPeriods] = useState(null);
  const [periodId, setPeriodId] = useState('');
  const [classes, setClasses] = useState([]);
  const [classId, setClassId] = useState('');
  const [rows, setRows] = useState(null);
  const [subjects, setSubjects] = useState([]);
  const [comment, setComment] = useState('');
  const [grades, setGrades] = useState([]);
  const [override, setOverride] = useState(null);
  const [standing, setStanding] = useState(null);
  const [tab, setTab] = useState('students'); // students | overview
  const [month, setMonth] = useState(''); // '' = Gesamt, sonst YYYY-MM

  useEffect(() => {
    let current = true;
    Promise.all([api.get('/report-periods'), api.get('/classes'), api.get('/subjects')]).then(([p, c, s]) => {
      if (!current) return;
      const regular = c.classes.filter(x => x.active !== false && x.kind !== 'extra');
      setPeriods(p.periods);
      setPeriodId(p.periods[0]?.id || '');
      setClasses(regular);
      setClassId(regular[0]?.id || '');
      setSubjects(s.subjects);
    }).catch(err => { if (current) setError(err); });
    return () => { current = false; };
  }, [refresh]);

  useEffect(() => {
    let current = true;
    setRows(null);
    if (!classId || !periodId || active) return;
    const q = new URLSearchParams({ periodId, classId, ...(tab === 'students' ? { roster: '1' } : periodQuery(month)) });
    api.get(`/reports/overview?${q}`).then(d => { if (current) setRows(d.rows); })
      .catch(err => { if (current) setError(err); });
    return () => { current = false; };
  }, [classId, periodId, month, tab, active, refresh]);

  useEffect(() => {
    let current = true;
    setStanding(null);
    if (!active || active.status === 'released') return;
    const q = new URLSearchParams({ periodId: active.periodId, ...periodQuery(month) });
    api.get(`/students/${active.studentId}/standing?${q}`).then(d => { if (current) setStanding(d.standing); })
      .catch(() => { if (current) setStanding({ available: false, summary: 'Leistungsstand konnte nicht geladen werden.' }); });
    return () => { current = false; };
  }, [active, month]);

  const showReport = report => {
    setConflict(false);
    setInk([]);setActive(report);
    setComment(report.teacherComment || '');
    setGrades(report.grades || []);
    setOverride(report.averageOverride ?? null);
  };
  const openReport = async studentId => {
    if (busy) return;
    setBusy(true);
    try {
      const { report } = await api.post('/reports', { studentId, periodId, classId });
      showReport(report);
    } catch (err) {
      toast.push(err.message, 'error');
    } finally { setBusy(false); }
  };

  const save = async (status,sign=false) => {
    const withdraw = active.status === 'released';
    if (withdraw && !window.confirm('Freigabe zurücknehmen? Das Zeugnis ist dann für die Familie nicht mehr sichtbar.')) return;
    setBusy(true);
    try {
      const body = { status, sign, ink:(sign||status==="released")&&ink.length?ink:undefined, revision: active.revision, ...(!withdraw && !(active.signaturesRequired && status==="released") && { teacherComment: comment, grades, averageOverride: override }) };
      const { report } = await api.patch(`/reports/${active.id}`, body);
      showReport(report);
      toast.push(withdraw ? 'Freigabe zurückgenommen' : status === 'released' ? 'Zeugnis freigegeben' : 'Entwurf gespeichert', 'success');
    } catch (err) {
      if (err.status === 409) setConflict(true);
      toast.push(err.message, 'error');
    } finally { setBusy(false); }
  };

  if (error) return <LoadError error={error} retry={() => { setError(null); setRefresh(n => n + 1); }} />;
  if (!periods) return <Spinner />;
  if (active) {
    const computedAvg = liveAverage(grades);
    return (
      <div>
        <Card className="p-4 sm:p-5">
          <CardHeader
            title={active.studentName}
            subtitle={active.periodName}
            icon={FileText}
            action={active.status === 'released' ? <Badge tone="present">Freigegeben</Badge> : <StatusBadge status="draft" />}
          />
          <div className="space-y-4">
            {conflict && (
              <div role="alert" className="space-y-2 text-subhead">
                <p>Der Stand hat sich geändert. Beim Neuladen gehen eigene ungespeicherte Eingaben verloren.</p>
                <Button variant="outline" disabled={busy} onClick={() => openReport(active.studentId)}>Aktuellen Stand laden</Button>
              </div>
            )}
            {active.status === 'released' ? (
              <>
                <ReportView report={active} subjects={subjects} />
                <div className="flex flex-wrap gap-2">
                  <Button as={Link} to={`/bericht/${active.id}/druck`} variant="outline"><Printer size={18} /> PDF / Drucken</Button>
                  {canRelease && <Button variant="ghost" disabled={busy || conflict} onClick={() => save('draft')}>Freigabe zurücknehmen</Button>}
                </div>
              </>
            ) : (
              <fieldset disabled={busy || conflict} className="space-y-4 min-w-0">
                {!canRelease && <p className="text-subhead text-sage-muted">Als Vertretung kannst du einen Entwurf speichern. Die Klassenlehrkraft gibt das Zeugnis frei.</p>}
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-sage-muted">Notenvorschlag für</span>
                  <select className="input w-auto py-1.5 text-sm" value={month} onChange={(e) => setMonth(e.target.value)}>
                    {MONTHS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </div>
                <StandingPanel standing={standing} onApplyAverage={(g) => setOverride(g)} />
                {active.teacherSign&&<p>Gezeichnet von {active.teacherSign.name}. Eine Bearbeitung hebt die Bestätigung auf.</p>}
                <fieldset className="space-y-3" disabled={!!active.teacherSign}>
                <GradesEditor subjects={active.subjects||subjects} grades={grades} onChange={setGrades} computedAvg={computedAvg} override={override} onOverride={setOverride} />
                <ReportView report={{ ...active, teacherComment: '', grades: [], effectiveAverage: null }} subjects={subjects} />
                <label className="block">
                  <span className="text-sm text-sage">Kommentar der Lehrkraft</span>
                  <textarea className="input mt-1" rows={4} value={comment} onChange={(e) => setComment(e.target.value)} />
                </label>
                </fieldset>
                <details><summary className="school-row">Zeugnisvorschau · aktueller Entwurf</summary>
                  <ReportView report={{...active,teacherComment:comment,grades,effectiveAverage:override!==''&&override!=null?Number(override):computedAvg}} subjects={active.subjects||subjects}/>
                </details>
                {active.teacherSign&&<Ink value={active.teacherSign.ink}/>}
                {active.signaturesRequired&&(active.teacherSign?['leitung','super_admin']:['klassenlehrer','super_admin']).includes(user.role)&&<Signature value={ink} onChange={setInk}/>}
                <div className="flex gap-2 flex-wrap">
                  <Button variant="outline" onClick={() => save('draft')} disabled={busy}>{active.teacherSign?'Entwurf wieder öffnen':'Entwurf speichern'}</Button>
                  {active.signaturesRequired&&!active.teacherSign&&['klassenlehrer','super_admin'].includes(user.role)&&<Button disabled={busy} onClick={()=>save('draft',true)}>Als Lehrkraft zeichnen</Button>}
                  {canRelease && (!active.signaturesRequired||(active.teacherSign&&['leitung','super_admin'].includes(user.role))) && <Button onClick={() => save('released')} disabled={busy}>Freigeben</Button>}
                  <Button as={Link} to={`/bericht/${active.id}/druck`} variant="ghost"><Printer size={18} /> PDF / Drucken</Button>
                </div>
              </fieldset>
            )}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2 flex-wrap items-center">
        {['leitung','super_admin'].includes(user.role)&&<details className="basis-full border-b border-line">
          <summary className="school-row text-mint-light">Halbjahreszeitraum anlegen</summary>
          <form className="flex flex-wrap gap-3 pb-3 items-end" onSubmit={async e=>{
            e.preventDefault();const f=new FormData(e.currentTarget);
            const year=Number(f.get('year')),second=f.get('half')==='2';
            const name=(second?'2.':'1.')+' Halbjahr '+year+'/'+String(year+1).slice(-2);
            setBusy(true);
            try{
              const {period}=await api.post('/report-periods',{name,reportType:'half',startsOn:second?(year+1)+'-02-01':year+'-09-01',endsOn:(year+1)+(second?'-08-31':'-01-31')});
              setPeriods(old=>[period,...old]);setPeriodId(period.id);toast.push('Zeitraum angelegt','success');
            }catch(err){toast.push(err.message,'error')}finally{setBusy(false)}
          }}>
            <label>Startjahr<input type="number" className="input" min="2000" max="2100" name="year" required defaultValue={new Date().getFullYear()-(new Date().getMonth()<8?1:0)}/></label>
            <label>Halbjahr<select className="input" name="half"><option value="1">September – Januar</option><option value="2">Februar – August</option></select></label>
            <Button disabled={busy} type="submit">Zeitraum anlegen</Button>
          </form>
        </details>}
        <select disabled={busy} aria-label="Zeitraum"  className="input w-auto max-w-full" value={periodId} onChange={(e) => setPeriodId(e.target.value)}>
          {periods.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {classes.length > 1 && (
          <select disabled={busy} aria-label="Klasse" className="input w-auto max-w-full" value={classId} onChange={(e) => setClassId(e.target.value)}>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        {tab === 'overview' && (
          <select aria-label="Monat" className="input w-auto" value={month} onChange={(e) => setMonth(e.target.value)} title="Auswertungszeitraum">
            {MONTHS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        )}
        <div className="ml-auto inline-flex rounded-lg border border-line overflow-hidden">
          <button onClick={() => setTab('students')} className={`px-3 py-1.5 text-sm ${tab === 'students' ? 'bg-mint/10 text-mint-light' : 'text-sage-muted'}`}>Schüler</button>
          <button onClick={() => setTab('overview')} className={`px-3 py-1.5 text-sm inline-flex items-center gap-1 ${tab === 'overview' ? 'bg-mint/10 text-mint-light' : 'text-sage-muted'}`}><Table2 size={14} /> Klassenübersicht</button>
        </div>
      </div>

      {classId && canRelease && <details key={classId} className="py-2" onToggle={e=>{
        if(e.currentTarget.open){
          const c=classes.find(c=>c.id===classId);
          setTemplate({id:classId,version:c.reportVersion||0,text:(c.reportSubjects||[...subjects,{name:'Arabisch'},{name:'Hausaufgaben'}]).map(s=>s.name).join('\n')});
        }
      }}><summary className="cursor-pointer">Zeugnisfächer einrichten</summary>
      {template?.id===classId&&<div className="space-y-3 py-3"><p>Ein Fach je Zeile. Neue Zeugnisse dieser Klasse brauchen danach die Bestätigung der Lehrkraft und die Freigabe einer zweiten Person aus der Leitung. Bestehende Zeugnisse behalten ihre Vorlage.</p>
      <textarea className="input" rows={10} aria-label="Fächer" value={template.text} onChange={e=>setTemplate({...template,text:e.target.value})}/>
      <Button disabled={busy} onClick={async()=>{
        setBusy(true);
        try{
          const d=await api.patch('/classes/'+classId+'/report-template',{names:template.text.split('\n').filter(n=>n.trim()),version:template.version});
          setClasses(rows=>rows.map(c=>c.id===classId?{...c,reportSubjects:d.subjects,reportVersion:d.version}:c));
          setTemplate({...template,version:d.version});toast.push('Vorlage gespeichert','success');
        }catch(e){toast.push(e.message,'error');}finally{setBusy(false);}
      }}>Vorlage aktivieren</Button></div>}</details>}
      {!periodId || !classId ? (
        <p className="text-subhead text-sage-muted">Für Zeugnisse braucht es eine aktive Stammklasse und einen Berichtszeitraum.</p>
      ) : !rows ? <Spinner /> : tab === 'overview' ? (
        <ClassOverview rows={rows} onOpen={openReport} busy={busy} />
      ) : (
        <Card className="p-4 sm:p-5">
          <CardHeader title="Schüler" subtitle="Zeugnis erstellen oder öffnen" icon={FileText} />
          <div className="divide-y divide-line">
            {rows.map((s) => (
              <div key={s.studentId} className="py-3 flex items-center justify-between gap-3">
                <span className="min-w-0 text-ivory [overflow-wrap:anywhere]" data-noi18n>{s.studentName}</span>
                <div className="flex items-center gap-2">
                  {s.status && <StatusBadge status={s.status === 'released' ? 'approved' : 'draft'} />}
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => openReport(s.studentId)}>
                    {s.status ? 'Öffnen' : 'Erstellen'}
                  </Button>
                </div>
              </div>
            ))}
            {rows.length === 0 && <p className="p-4 text-sage-muted text-sm">Keine Schüler in dieser Klasse.</p>}
          </div>
        </Card>
      )}
    </div>
  );
}

// Klassenübersicht (Leitung/Lehrkraft): alle Schüler mit Ø-Note + Status.
function ClassOverview({ rows, onOpen, busy }) {
  if (!rows.length) return <Card className="p-6 text-sage-muted text-sm">Keine Schüler für diese Auswahl.</Card>;
  const withAvg = rows.filter((r) => r.effectiveAverage != null);
  const classAvg = withAvg.length ? Math.round((withAvg.reduce((a, r) => a + r.effectiveAverage, 0) / withAvg.length) * 100) / 100 : null;

  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Klassenübersicht" subtitle={`Ø der Klasse: ${avgLabel(classAvg)} · ${rows.filter(r => r.status === 'released').length} von ${rows.length} freigegeben`} icon={Table2} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-sage-muted border-b border-line">
              <th className="py-2 font-medium">Schüler/in</th>
              <th className="py-2 font-medium">Klasse</th>
              <th className="py-2 font-medium text-center">Vorschlag</th>
              <th className="py-2 font-medium text-center">Ø-Note</th>
              <th className="py-2 font-medium text-center">Status</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.studentId}>
                <td className="py-2 pr-3 sticky left-0 bg-card text-ivory">{r.studentName}</td>
                <td className="py-2 text-sage-muted">{r.className}</td>
                <td className="py-2 text-center font-mono text-mint-light" title="Automatischer Notenvorschlag">{gradeLabel(r.suggestedGrade)}</td>
                <td className="py-2 text-center font-mono text-ivory">{avgLabel(r.effectiveAverage)}</td>
                <td className="py-2 text-center">
                  {r.status ? <StatusBadge status={r.status === 'released' ? 'approved' : 'draft'} /> : <span className="text-sage-muted">–</span>}
                </td>
                <td className="py-2 text-right">
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => onOpen(r.studentId)}>{r.status ? 'Öffnen' : 'Erstellen'}</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// --- Schüler / Eltern --------------------------------------------------------
function ReadView({ active, setActive }) {
  const [reports, setReports] = useState(null);
  const [error, setError] = useState(null);
  const [opening, setOpening] = useState(false);
  const latest = useRef(0);
  const [subjects, setSubjects] = useState([]);

  const refresh = async () => {
    const seq = ++latest.current;
    try {
      const { reports: list } = await api.get('/reports');
      if (seq !== latest.current) return;
      setReports(list);
      setActive(last => list.find(r => r.id === last?.id) ?? null);
      setError(null);
    } catch (err) {
      if (seq === latest.current) setError(err);
    } finally { if (seq === latest.current) setOpening(false); }
  };
  // Eine ältere Liste ist keine aktuelle Freigabe. Beim Öffnen und bei
  // Rückkehr in die App die Berechtigung erneut abgleichen.
  const open = async id => {
    const seq = ++latest.current;
    setOpening(true);
    try {
      const { report } = await api.get(`/reports/${id}`);
      if (seq === latest.current) setActive(report);
    } catch (err) {
      if (seq !== latest.current) return;
      if ([403, 404].includes(err.status)) await refresh();
      else setError(err);
    } finally { if (seq === latest.current) setOpening(false); }
  };
  useEffect(() => {
    refresh();
    api.get('/subjects').then(d => setSubjects(d.subjects)).catch(() => {});
    const reload = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', reload);
    return () => { ++latest.current; document.removeEventListener('visibilitychange', reload); };
  }, []);

  if (error) return <LoadError error={error} retry={refresh} />;
  if (active) {
    return (
      <div>
        <Card className="p-4 sm:p-5">
          <CardHeader
            title={active.periodName}
            subtitle={active.studentName}
            icon={FileText}
            action={<Button as={Link} to={`/bericht/${active.id}/druck`} variant="outline" size="sm"><Printer size={16} /> PDF</Button>}
          />
          <div><ReportView report={active} subjects={subjects} /></div>
        </Card>
      </div>
    );
  }

  if (!reports) return <Spinner />;
  if (reports.length === 0) return <Card className="p-6 text-sage-muted">Noch keine freigegebenen Berichte.</Card>;
  return (
    <div className="space-y-2">
      {reports.map((r) => (
        <button key={r.id} type="button" disabled={opening} className="text-left w-full rounded-2xl bg-card border border-line p-4 hover:bg-hover transition flex items-center justify-between gap-3" onClick={() => open(r.id)}>
          <div>
            <div className="text-ivory">{r.periodName}</div>
            <div className="text-xs text-sage-muted">{r.studentName} · freigegeben {fmt(r.releasedAt)}</div>
          </div>
          <Badge tone="present">Freigegeben</Badge>
        </button>
      ))}
    </div>
  );
}
