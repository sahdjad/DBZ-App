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
export default function Schulbetrieb() {
  const { user } = useAuth(),
    toast = useToast();
  const [params]=useSearchParams();
  const [data, set] = useState(null),
    [err, error] = useState(''),
    [mode, choose] = useState(['lernen','weeks'].includes(params.get('ansicht'))?params.get('ansicht'):'today'),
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
        <div className="max-w-4xl mx-auto">
          <Segmented
            value={mode}
            onChange={choose}
            options={[
              ['today', 'Heute'],
              ['year', 'Schuljahr'],
              ['weeks', 'Berichte'],['lernen','Lernen'],
            ]}
          />
          {mode === 'today' && (
            <div className="py-6">
              <p className="text-sage text-subhead">
                Aktuell vor Ort · {data.date.split('-').reverse().join('.')}
              </p>
              <p className="text-4xl font-semibold tabular-nums mt-1">
                {data.people} <span className="text-lg text-sage-muted">von {data.expected} erwartet</span>
              </p>
              <p className="text-footnote text-sage-muted mt-2">
                {data.total} eingeteilt · Mehrfachbelegungen einmal gezählt · Stand {new Date(data.updatedAt).toLocaleTimeString('de-DE')} · Aktualisierung alle 30 Sekunden
              </p>
              <dl className="grid grid-cols-2 md:grid-cols-4 border-y border-line mt-4 py-3 gap-3">
                {Object.entries({late:'Verspätet',excused:'Entschuldigt',open:'Offen',missing:'Unentschuldigt'}).map(([k,label])=>
                  <div key={k}><dt className="text-footnote text-sage-muted">{label}</dt>
                    <dd className="text-2xl tabular-nums">{classes.filter(c=>c.today).reduce((n,c)=>n+c[k],0)}</dd></div>)}
              </dl>
              <p className="text-footnote text-sage-muted mt-1">Einträge je Klasse · {filter ? 'gefilterte Auswahl' : 'alle Klassen'} · einschließlich beendeter Stunden</p>
              <Link className="text-mint-light inline-block py-3" to="/unterricht">
                Zum Unterricht →
              </Link>
            </div>
          )}
          {mode === 'year' && (
            <>
              <Rates value={data.rates} />
              <p className="text-footnote text-sage-muted mb-4">
                Alle Stammklassen · {data.rates.sessions} erfasste Personentermine. Verspätete zählen als
                teilgenommen.
              </p>
            </>
          )}
          <select
            aria-label="Klasse filtern"
            className="input mb-3"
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
                <summary className="cursor-pointer min-h-11">
                  <strong>{c.name}</strong> · {c.size}
                  {c.capacity ? ' / ' + c.capacity : ''} Schüler
                  {mode === 'today' && (
                    <span className="block text-sage text-subhead">
                      {c.ended
                        ? 'Beendet'
                        : !c.today
                          ? 'Kein Unterricht'
                          : c.onsite +
                            ' da · davon ' +
                            c.late +
                            ' spät · ' +
                            c.excused +
                            ' entschuldigt · ' +
                            c.open +
                            ' offen · ' +
                            c.missing +
                            ' fehlen'}
                    </span>
                  )}
                  <span className="block text-status-late text-footnote">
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
