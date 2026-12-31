import { ArrowUpRight, ChevronRight, Clock3, CircleHelp, UserMinus, CalendarCheck } from 'lucide-react';
import {Learning} from '../components/Learning.jsx';
import {useSearchParams} from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../lib/AuthContext.jsx';
import { api } from '../lib/api.js';
import AppLayout from '../components/AppLayout.jsx';
import { Button, Segmented, Spinner, useToast } from '../components/ui.jsx';

const percent = (n) => (n == null ? '–' : n + ' %');
function Rates({ value: r }) {
  return (
    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-4">
      {[
        ['Teilnahme', percent(r.presence)],
        ['Verspätet', percent(r.late)],
        ['Unentschuldigt', percent(r.absent)],
        ['Verspätung', r.minutes + ' Min.'],
      ].map(([label, v]) => (
        <div key={label}>
          <dt className="text-caption text-sage-muted">{label}</dt>
          <dd className="font-semibold text-title3 tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
const counts = [
  ['late', 'Verspätet', Clock3], ['excused', 'Entschuldigt', CalendarCheck],
  ['open', 'Offen', CircleHelp], ['missing', 'Unentschuldigt', UserMinus],
];
function Today({ data, classes, filtered }) {
  const active = classes.filter(c=>c.today);
  const fraction = data.expected ? Math.min(1,data.people/data.expected) : 0;
  const day = new Date(data.date+'T12:00:00').toLocaleDateString('de-DE',{ weekday:'long',day:'numeric',month:'long' });
  return <section className="school-today">
    <div className="school-census">
      <div>
        <p className="text-sm opacity-85">{day}</p>
        <h2 className="text-2xl font-semibold mt-1 text-white">Aktuell vor Ort</h2>
        <p className="text-sm mt-1">{data.expected ? data.expected+' Personen erwartet' : 'Keine offenen Ankünfte geplant'}</p>
        <Link to="/unterricht" className="mt-4 inline-flex gap-2 items-center min-h-11 font-semibold">Zum Unterricht <ArrowUpRight size={17}/></Link>
      </div>
      <div className="school-ring">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle cx="60" cy="60" r="55" fill="none" stroke="#ffffff30" strokeWidth="7"/>
          <circle cx="60" cy="60" r="55" fill="none" stroke="#9de9c2" strokeWidth="7" strokeLinecap="round" pathLength="100" strokeDasharray={fraction*100+' 100'} transform="rotate(-90 60 60)" opacity={fraction?1:0}/>
        </svg>
        <strong>{data.people}</strong><span>vor Ort</span>
      </div>
    </div>
    <div className="school-totals">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">{filtered ? classes[0]?.name : 'Alle Klassen'}</h3>
        <time className="text-footnote text-sage-muted">Stand {new Date(data.updatedAt).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'})}</time>
      </div>
      <dl>{counts.map(([k,label,Icon])=>{
        const count=active.reduce((n,c)=>n+c[k],0);
        return <div key={k}><dt><Icon size={17} aria-hidden="true"/>{label}</dt>
          <dd className={count && k==='missing'?'text-status-absent':''}>{count}</dd></div>;
      })}</dl>
    </div>
  </section>;
}
export default function Schulbetrieb() {
  const { user } = useAuth(),
    toast = useToast();
  const [params]=useSearchParams();
  const [data, set] = useState(null),
    [err, error] = useState(''),
    [mode, choose] = useState(['lernen','weeks','year'].includes(params.get('ansicht'))?params.get('ansicht'):'today'),
    [filter, select] = useState('');
  const admin = ['leitung', 'super_admin'].includes(user.role);
  useEffect(() => {
    let live = true, request = 0;
    const run = () => {
      const token = ++request;
      return api
        .get('/office')
        .then((d) => {
          if (live && token === request) {
            set(d);
            error('');
          }
        })
        .catch((e) => {
          if (live && token === request) error(e.message);
        });
    };
    const refresh = () => { if (!document.hidden) run(); };
    document.addEventListener("visibilitychange",refresh);
    run();
    const id = setInterval(() => {
      if (!document.hidden) run();
    }, 30000);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", refresh);
      clearInterval(id);
    };
  }, [user.id]);
  const classes = data?.classes.filter((c) => !filter || c.id === filter) || [];
  const save = async (e, c) => {
    e.preventDefault();
    try {
      await api.patch('/admin/classes/' + c.id + '/capacity', {
        capacity: Number(e.currentTarget.elements.places.value),
      });
      set(await api.get('/office'));
      toast.push('Kapazität gespeichert', 'success');
    } catch (ex) {
      toast.push(ex.message, 'error');
    }
  };
  return (
    <AppLayout title="Schulbetrieb" wide>
      {err && <p role="alert">{err} · Automatischer Neuversuch</p>}
      {!data && !err && <Spinner />}
      {data && (
        <div className="school-office max-w-5xl mx-auto">
          <Segmented
            value={mode}
            onChange={choose}
            options={[
              ['today', 'Heute'],
              ['year', 'Schuljahr'],
              ['weeks', 'Berichte'],['lernen','Lernen'],
            ]}
          />
          {mode === 'today' && <>
            <Today data={data} classes={classes} filtered={!!filter}/>
            <p className="text-footnote text-sage-muted mb-5">Vor Ort zählt jede Person einmal. Die Klassenwerte enthalten auch beendete Stunden. Aktualisierung alle 30 Sekunden.</p>
          </>}
          {mode === 'year' && (
            <>
              <Rates value={data.rates} />
              {admin&&<details className="border-y border-line mb-4">
                <summary className="school-row font-semibold">Prüfungen im Schuljahr</summary>
                <p className="text-sm text-sage-muted">Ø aller freigegebenen Ergebnisse je Klasse ab drei geprüften Personen. Fächer und Aufgaben können sich unterscheiden.</p>
                {classes.map(c=><div key={c.id} className="py-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap"><strong>{c.name}</strong>
                    <span>{c.performance?c.performance.average+' % · '+c.performance.count+' Ergebnisse':'Zu wenig Daten'}</span>
                  </div>
                  {c.performance&&<progress className="w-full accent-mint" value={c.performance.average} max={100} aria-label={c.name}/>}
                </div>)}
              </details>}
              <p className="text-footnote text-sage-muted mb-4">
                Alle Stammklassen · {data.rates.sessions} erfasste Personentermine. Verspätete zählen als
                teilgenommen.
              </p>
            </>
          )}
          <div className="flex flex-wrap gap-2 items-center justify-between py-3">
            <h2 className="font-semibold text-xl">{({today:'Klassen',year:'Jahresübersicht',weeks:'Wochenberichte',lernen:'Lernen'})[mode]}</h2>
          <select
            aria-label="Klasse filtern"
            className="input !w-auto max-w-full"
            value={filter}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">Alle Klassen</option>
            {data.classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          </div>
          {mode === 'year' &&
            filter &&
            classes.length === 1 &&
            ['super_admin', 'klassenlehrer'].includes(user.role) && (
              <LateImport
                key={filter}
                group={classes[0]}
                refresh={() =>
                  api
                    .get('/office')
                    .then(set)
                    .catch((e) => error(e.message))
                }
              />
            )}
          {mode==='lernen'&&(filter||data.classes.length===1?<Learning key={filter||data.classes[0].id} id={filter||data.classes[0].id}/>:<p>Klasse für die Lernbegleitung auswählen.</p>)}
          {mode !== 'weeks' && mode!=='lernen' &&
            classes.map((c) => (
              <details key={mode + c.id} className="border-b border-line py-3">
                <summary className="school-row">
                  <ChevronRight className="school-caret" size={18} aria-hidden="true"/>
                  <strong>{c.name}</strong>
                  <span className="text-sage-muted text-sm">{c.size}{c.capacity ? ' / '+c.capacity : ''} Schüler</span>
                  {mode==='today' && <span className="school-status">{c.cancelled?'Entfällt':c.ended ? 'Beendet' : !c.today ? 'Kein Unterricht' :
                    c.onsite+' da · '+c.late+' spät · '+c.excused+' entschuldigt · '+c.open+' offen · '+c.missing+' fehlen'}</span>}
                  <span className="basis-full text-status-late text-footnote empty:hidden">
                    {!c.teachers.length ? 'Lehrkraft fehlt. ' : ''}
                    {c.capacity && c.size > c.capacity ? 'Überbelegt. ' : ''}
                    {c.conflicts.length ? 'Terminüberschneidung bei ' + c.conflicts.join(', ') : ''}
                  </span>
                </summary>
                <p className="text-sage my-3">{c.teachers.join(' · ')}</p>
                {mode === 'today' && admin && (
                  <form className="flex items-center gap-2" onSubmit={(e) => save(e, c)}>
                    <label>
                      Plätze{' '}
                      <input
                        name="places"
                        className="input max-w-24"
                        type="number"
                        min="1"
                        max="500"
                        required
                        defaultValue={c.capacity}
                      />
                    </label>
                    <Button type="submit">Speichern</Button>
                  </form>
                )}
                <Rates value={c.rates} />
                <Development group={c} weeks={data.weeks}/>
                {c.rows.map((r) => (
                  <details key={r.id} className="border-t border-line py-2">
                    <summary className="cursor-pointer">
                      {r.name} · {r.late} spät · {r.totalMinutesLate} Min.
                    </summary>
                    {mode === 'today' && r.todayStatus && <p className="font-medium">Heute · {({present:'Anwesend', late:'Verspätet', excused:'Entschuldigt', unexcused:'Unentschuldigt', remote:'Online', left_early:'Früher gegangen', open:'Offen'})[r.todayStatus] || 'Sonstige'}</p>}
                    <Rates value={r.rates} />
                    <p>
                      {r.excused} entschuldigt · {r.unexcused} unentschuldigt · {r.leftEarly} früher gegangen
                      · {r.unexcusedMinutes} Min. unentschuldigte Verspätung
                    </p>
                  </details>
                ))}
              </details>
            ))}
          {mode === 'weeks' && (
            <>
              <p className="text-sage text-subhead py-3">
                Nach jeder Unterrichtswoche erscheint hier der Stand zum Wochenabschluss.
              </p>
              {data.weeks
                .filter((w) => classes.some((c) => c.id === w.classId))
                .map((w) => (
                  <details key={w.id} className="border-b border-line py-3">
                    <summary className="cursor-pointer font-semibold">
                      {classes.find((c) => c.id === w.classId)?.name} · {w.from} – {w.to}
                    </summary>
                    <Rates value={w.rates} />
                    <p>{w.lessons} abgeschlossene Stunden</p>
                    {w.team?.map((t) => (
                      <p className="py-2 text-sm" key={t.id}>
                        {t.name} · {t.confirmed} persönlich bestätigte Anwesenheitseinträge
                      </p>
                    ))}
                    {w.rows.map((r) => (
                      <p className="border-t border-line py-2 text-subhead" key={r.id}>
                        <strong>{r.name}</strong> · {r.late} spät · {r.excused} entschuldigt · {r.unexcused}{' '}
                        unentschuldigt · {r.missed} Aufgaben verpasst
                        {r.hints?.length>0&&<span className="block text-sage-muted">Letzte vier Wochen · {r.hints.join(' ')}</span>}
                      </p>
                    ))}
                  </details>
                ))}
            </>
          )}
        </div>
      )}
    </AppLayout>
  );
}

function LateImport({ group, refresh }) {
  const [text, change] = useState(''),
    [result, set] = useState(null),
    [busy, wait] = useState(false);
  const toast = useToast();
  async function submit() {
    wait(true);
    try {
      const rows = text
        .trim()
        .split('\n')
        .filter(line=>line.trim()&&!/^Datum[;\t]/i.test(line))
        .map((line) => {
          const [raw, name, m, extra] = line.split(/[;\t]/).map((s) => s.trim());
          const date=/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(raw)?raw.split('.').reverse().map(v=>v.padStart(2,'0')).join('-'):raw;
          return { date, name, minutes: extra === undefined ? Number(m) : null };
        });
      const d = await api.post('/classes/' + group.id + '/late-import', {
        rows,
        confirm: result?.confirm || undefined,
      });
      if (result?.confirm) {
        change('');
        set(null);
        toast.push('Verspätungen eingetragen', 'success');
        refresh();
      } else set(d);
    } catch (e) {
      set(null);
      toast.push(e.message, 'error');
    } finally {
      wait(false);
    }
  }
  return (
    <details className="py-4 border-b border-line">
      <summary>Verspätungen für {group.name} nachtragen</summary>
      <p className="py-3 text-sm">
        Vergangene Unterrichtstage, bis zu 300 Zeilen aus einer Tabelle. Datum, Name oder Schüler-ID und Minuten
        ab Beginn. Bestehende Einträge bleiben unverändert.
      </p>
      <label className="block py-3 text-sm">CSV oder Textdatei einlesen
        <input type="file" className="block w-full mt-2" accept=".csv,.tsv,.txt" disabled={busy} onChange={async e=>{
          const file=e.target.files[0];if(!file)return;
          e.target.value='';
          if(file.size>150000){toast.push('Maximal 150 KB','error');return;}
          try{change(await file.text());set(null);}catch{toast.push('Datei konnte nicht gelesen werden','error');}
        }}/></label>
      <textarea
        disabled={busy}
        className="input"
        rows={4}
        aria-label="Verspätungen"
        placeholder="2026-10-10;Vorname Nachname;16"
        value={text}
        onChange={(e) => {
          change(e.target.value);
          set(null);
        }}
      />
      {result?.preview.map((r) => (
        <p key={r.line}>
          {r.line} ·{' '}
          {r.error ||
            [r.date, r.name, r.minutes + ' Min.', r.lateUnexcused ? 'unentschuldigt' : ''].join(' ')}
        </p>
      ))}
      <Button disabled={busy || !text.trim() || (!!result && !result.confirm)} onClick={submit}>
        {result?.confirm ? 'Geprüfte Einträge speichern' : 'Vorschau prüfen'}
      </Button>
    </details>
  );
}

function Development({group,weeks}){
  const [last,previous]=weeks.filter(w=>w.classId===group.id && w.rates?.presence!=null)
    .sort((a,b)=>b.to.localeCompare(a.to));
  const diff=previous?Math.round((last.rates.presence-previous.rates.presence)*10)/10:null;
  const count=key=>group.rows.reduce((sum,r)=>sum+(r[key]||0),0);
  return <div className="pb-4 text-subhead">
    <strong>Bilanz im Schuljahr</strong>
    <p>{group.rates.sessions ? group.rates.sessions+' Einträge · '+count('late')+' verspätet · '+count('excused')+' entschuldigt · '+count('unexcused')+' unentschuldigt' : 'Noch keine Anwesenheitsdaten.'}</p>
    {previous && <p className="text-sage-muted">Teilnahme bis {last.to} gegenüber der Woche bis {previous.to} · {diff>0?'+':''}{diff.toLocaleString('de-DE')} Prozentpunkte</p>}
  </div>;
}
