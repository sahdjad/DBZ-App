import { useSchoolData } from '../lib/useSchoolData.js';
import LoadError from '../components/LoadError.jsx';
import AttendanceNote from '../components/AttendanceNote.jsx';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CalendarCheck, Download, Users2 } from 'lucide-react';
import AppLayout from '../components/AppLayout.jsx';
import { api } from '../lib/api.js';
import { Card, CardHeader, Button, Segmented, Ring, StatusBadge, Spinner, useToast } from '../components/ui.jsx';
import { useAuth } from '../lib/AuthContext.jsx';
import { currentSchoolYear, schoolYearLabel, pastSchoolYears } from '../lib/schoolYear.js';

const MANAGER = ['klassenlehrer', 'vertretung', 'super_admin', 'leitung'];

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' }) : '–');

export default function Anwesenheit() {
  const { user } = useAuth();
  return (
    <AppLayout title="Anwesenheit">
      {MANAGER.includes(user.role) ? (
        <ManagerView />
      ) : user.role === 'klassensprecher' ? (
        <div className="space-y-4">
          <TodayStatus classId={(user.classIds || [])[0]} />
          <SelfView />
        </div>
      ) : (
        <SelfView />
      )}
    </AppLayout>
  );
}

// Für den Klassensprecher: wer ist heute grün (da), wer rot (fehlt/zu spät),
// wer krank gemeldet und vom Lehrer bestätigt ist – auf einen Blick, ohne dass
// er selbst etwas ändern kann (nur lesend, entlastet die Lehrkraft).
function TodayStatus({ classId }) {
  const {data, error, reload} = useSchoolData(classId ? `/classes/${classId}/today-status` : null);
  if (!classId) return null;
  if (error) return <LoadError error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const green = ['present'];
  return (
    <Card flat className="p-0 overflow-hidden">
      <CardHeader title="Heute" subtitle={data.hasSession ? 'Meldungen und tatsächlicher Check-in' : 'Noch kein Check-in geöffnet'} icon={Users2} />
      <ul className="divide-y divide-line px-1">
        {data.rows.length === 0 ? (
          <p className="p-4 text-sage-muted text-sm">Keine Schüler in dieser Klasse.</p>
        ) : data.rows.map((r) => (
          <li key={r.id} className="py-2.5 px-3 flex items-center justify-between gap-3">
            <span className="text-ivory text-sm flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${green.includes(r.status) ? 'bg-status-present' : r.status === 'open' ? 'bg-subtle border border-line' : 'bg-status-absent'}`} />
              <span>{r.name}<AttendanceNote row={r} /></span>
            </span>
            <span className="flex items-center gap-2">
              {r.minutesLate > 0 && <span className="font-mono text-status-late text-xs">{r.minutesLate} Min</span>}
              <StatusBadge status={r.status} />
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function rate(a) {
  return a.sessions ? Math.round(((a.present + a.late) / a.sessions) * 100) : 0;
}

function SelfView() {
  const {data, error, reload} = useSchoolData('/me/attendance', true);
  if (error) return <LoadError error={error} retry={reload} />;
  const stats = data?.stats;
  if (!stats) return <Spinner />;
  return (
    <div className="space-y-4">
      <Card className="p-6">
        <div className="flex items-center gap-6 flex-wrap">
          <Ring value={rate(stats)} size={110} stroke={9} label={stats.sessions ? `${rate(stats)}%` : '–'} sublabel="Anwesend" />
          <div className="grid grid-cols-2 gap-x-8 gap-y-2 text-sm">
            <Row label="Sitzungen" value={stats.sessions} />
            <Row label="Anwesend" value={stats.present} />
            <Row label="Verspätet" value={stats.late} />
            <Row label="Entschuldigt" value={stats.excused} />
            <Row label="Unentschuldigt" value={stats.unexcused} />
            <Row label="Davon unentschuldigt verspätet" value={stats.lateUnexcused || 0} />
            <Row label="Verspätung gesamt"  value={`${stats.totalMinutesLate || 0} Min`} />
          </div>
        </div>
      </Card>
      <AttendanceDetail records={stats.records || []} />
    </div>
  );
}

// Einzelnachweis: wann genau war ich verspätet/abwesend und wie viele Minuten.
function AttendanceDetail({ records }) {
  const [showAll, setShowAll] = useState(false);
  const issues = records.filter((r) => r.status !== 'present');
  const shown = showAll ? records : issues;
  return (
    <Card flat className="p-0 overflow-hidden">
      <CardHeader
        title="Einzelnachweis"
        subtitle={showAll ? 'Alle Sitzungen' : 'Verspätungen & Fehlzeiten'}
        icon={CalendarCheck}
      />
      <div>
        <div className="flex justify-end mb-3">
          <Button variant="outline" size="sm" onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Nur Auffälligkeiten' : 'Alle Sitzungen zeigen'}
          </Button>
        </div>
        {shown.length === 0 ? (
          <p className="text-sage-muted text-sm py-2">Keine Verspätungen oder Fehlzeiten – weiter so, maschallah! 🌟</p>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((r, i) => (
              <li key={i} className="py-2.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-ivory text-sm">{fmtDate(r.date)}</div>
                  {r.note && <div className="text-caption text-sage-muted">{r.note}</div>}
                </div>
                <div className="flex items-center gap-3">
                  {r.status === 'late' && r.minutesLate > 0 && (
                    <span className="font-mono text-status-late text-sm">{r.minutesLate} Min</span>
                  )}
                  <StatusBadge status={r.status} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-center justify-between gap-6">
      <span className="text-sage-muted">{label}</span>
      <span className="font-mono text-ivory">{value}</span>
    </div>
  );
}

const columns = [
  ['name','Schüler'], ['rate','Quote'], ['sessions','Erfasst'], ['present','Pünktlich'],
  ['late','Verspätet'], ['totalMinutesLate','Minuten'], ['excused','Entsch.'],
  ['unexcused','Unentsch.'], ['remote','Online'], ['leftEarly','Früher weg'],
  ['other','Sonstige'], ['missing','Nicht erfasst'],
];
const dayLabels = { present:'Pünktlich', late:'Verspätet', excused:'Entschuldigt', unexcused:'Unentschuldigt',
  remote:'Online', left_early:'Früher weg', other:'Sonstige', missing:'Nicht erfasst', open:'Offen' };
function lessonLabel(l) {
  const date = new Date(l.date + 'T12:00:00').toLocaleDateString('de-DE',{ day:'2-digit', month:'2-digit', weekday:'short' });
  return date + (l.scheduledStart ? ' · ' + new Date(l.scheduledStart).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Berlin'}) : '');
}

function ManagerView() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  function change(values) {
    const next = new URLSearchParams(params);
    for (const [k,v] of Object.entries(values)) {
      if (v) next.set(k,v);
      else next.delete(k);
    }
    setParams(next, {replace:true});
  }
  const groups = useSchoolData('/classes');
  const classes = groups.data?.classes || [];
  const group = classes.find(c => c.id === params.get('klasse')) || classes[0];
  const classId = group?.id;
  const years = pastSchoolYears(2);
  const year = years.includes(Number(params.get('jahr'))) ? params.get('jahr') : '';
  const overview = useSchoolData(classId ? `/classes/${classId}/attendance-overview${year ? '?schoolYear='+year : ''}` : null);
  const { rows = [], lessons = [] } = overview.data || {};
  const daily = params.get('ansicht') === 'tage';
  const sort = columns.find(([key])=>key===params.get('sort'))?.[0] || 'name';
  const descending = params.get('richtung') === 'ab';
  const chooseSort = key => change({sort:key, richtung:(key===sort ? !descending : key!=='name') ? 'ab' : ''});
  const sorted = [...rows].sort((a,b)=>{
    const byName = a.name.localeCompare(b.name,'de');
    if (sort === 'rate' && Boolean(a.sessions) !== Boolean(b.sessions)) return a.sessions ? -1 : 1;
    const diff = sort === 'name' ? byName : sort === 'rate' ? rate(a)-rate(b) : a[sort]-b[sort];
    return (descending ? -diff : diff) || byName;
  });
  const visibleColumns = columns.filter(([key])=>key!=='other'||rows.some(r=>r.other));
  const pupil = r => year ? r.name : <Link className="inline-flex items-center min-h-11 hover:underline" to={'/profil/'+r.id}>{r.name}</Link>;
  const missing = rows.reduce((sum,r)=>sum+(r.missing || 0),0);
  if (groups.error) return <LoadError error={groups.error} retry={groups.reload} />;
  if (!groups.data) return <Spinner />;
  if (!classId) return <Card className="p-4">Keine Klasse zugewiesen.</Card>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {classes.length > 1 ? (
          <select aria-label="Klasse" className="input w-auto max-w-full" value={classId} onChange={e=>change({klasse:e.target.value})}>
            {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        ) : <h2 className="text-xl font-semibold mr-2">{group.name}</h2>}
        <select aria-label="Schuljahr" className="input w-auto max-w-full" value={year} onChange={e=>change({jahr:e.target.value})}>
          <option value="">Schuljahr {schoolYearLabel(currentSchoolYear())} (laufend)</option>
          {years.map(y => <option key={y} value={y}>Schuljahr {schoolYearLabel(y)}</option>)}
        </select>
        <Button className="sm:ml-auto" variant="outline" size="sm"
          onClick={() => api.download(`/export/attendance.csv?classId=${classId}&schoolYear=${year}`, `anwesenheit_${classId}_${year || currentSchoolYear()}.csv`).catch(e => toast.push(e.message, 'error'))}>
          <Download size={16}/> CSV exportieren
        </Button>
      </div>
      {overview.error ? <LoadError error={overview.error} retry={overview.reload} /> : !overview.data ? <Spinner /> : !rows.length ?
        <p>Keine Schüler in diesem Schuljahr.</p> : <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented options={[['gesamt','Klassenübersicht'],['tage','Unterrichtstage']]} value={daily?'tage':'gesamt'}
            onChange={v=>change({ansicht:v})} />
          <span className="text-footnote text-sage-muted">{rows.length} Schüler · {lessons.length} Termine{missing ? ' · '+missing+' Einträge fehlen' : ''}</span>
        </div>
        {!daily && <div className="sm:hidden">
          <div className="flex items-center gap-2 mb-3">
            <select className="input flex-1" aria-label="Sortieren nach" value={sort} onChange={e=>chooseSort(e.target.value)}>
              {visibleColumns.map(([key,label])=><option key={key} value={key}>Nach {label}</option>)}
            </select>
            <Button variant="outline" aria-label="Reihenfolge umkehren" onClick={()=>chooseSort(sort)}>{descending?'↓':'↑'}</Button>
          </div>
          <Card flat className="divide-y divide-line">
            {sorted.map(r=><div key={r.id} className="px-4 py-3 text-footnote">
              <div className="flex justify-between items-center font-semibold text-base gap-2">
                <span className="break-words min-w-0">{pupil(r)}</span>
                <span>{r.sessions ? rate(r)+'%' : '–'}</span>
              </div>
              <p>{r.present} pünktlich · {r.late} verspätet ({r.totalMinutesLate} Min.)</p>
              <p>{r.excused} entschuldigt · <span className={r.unexcused ? 'text-status-absent' : ''}>{r.unexcused} unentschuldigt</span></p>
              <p>{r.remote} online · {r.leftEarly} früher weg{r.other ? ' · '+r.other+' sonstige' : ''}</p>
              <p className="mt-1 text-sage-muted">{r.sessions} erfasst{r.missing>0 && <span className="text-status-late"> · {r.missing} nicht erfasst</span>}</p>
            </div>)}
          </Card>
        </div>}
        {daily && !lessons.length ? <p>Noch keine Unterrichtstermine.</p> :
          <Card flat className={daily ? "overflow-hidden" : "hidden sm:block overflow-hidden"}>
            <div key={classId+year+daily} className="attendance-grid" tabIndex={0} role="region" aria-label="Anwesenheitstabelle">
              <table className="w-full text-sm" aria-label={daily?'Unterrichtstage':'Klassenübersicht'}>
                <thead><tr>
                  {visibleColumns.filter(([key])=>key==='name'||!daily).map(([key,label])=>
                    <th key={key} scope="col" aria-sort={sort===key ? descending?'descending':'ascending' : 'none'}>
                      <button type="button" className="min-h-11 w-full" onClick={()=>chooseSort(key)}>{label}{sort===key ? descending?' ↓':' ↑':''}</button>
                    </th>)}
                  {daily && lessons.map((l,i)=><th scope="col" key={i}>{lessonLabel(l)}</th>)}
                </tr></thead>
                <tbody>{sorted.map(r=><tr key={r.id}>
                  <th scope="row">{pupil(r)}</th>
                  {daily ? r.days.map((d,i)=><td key={i} data-state={d?.status}>{d ? dayLabels[d.status] || 'Sonstige' : '–'}{d?.status==='late' ? ' · '+d.minutes+' Min' : ''}</td>) :
                    visibleColumns.slice(1).map(([key])=>
                      <td key={key} data-state={r[key] ? key : undefined}>{key==='rate' ? r.sessions ? rate(r)+'%' : '–' : r[key] ?? 0}</td>)}
                </tr>)}</tbody>
              </table>
            </div>
          </Card>}
        <p className="text-footnote text-sage-muted">{daily ?
          'Neueste Termine zuerst. „–“ bedeutet keine belegte Teilnahmeverpflichtung. „Offen“ bezeichnet laufenden Unterricht.' :
          'Quote = pünktlich und verspätet geteilt durch alle erfassten Einträge. Online und früher gegangen zählen separat.'}</p>
        <p className="text-footnote text-sage-muted">„Nicht erfasst“ bedeutet, dass für einen erwarteten Schüler nach Unterrichtsende ein Eintrag fehlt. Das zählt weder als Fehlzeit noch zur Quote.</p>
      </>}
    </div>
  );
}
