import { useState, useEffect } from 'react';
import { ChevronRight } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { Button, Spinner, useToast } from './ui.jsx';

const fmt = (d) =>
  new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('de-DE', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
export function MyWork({ role }) {
  const [params] = useSearchParams(),
    [items, set] = useState([]),
    [failed, fail] = useState(false);
  const child = params.get('kind');
  const [enabled, setEnabled] = useState(null);
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  async function reminders() {
    setSaving(true);
    try {
      const result = await api.patch('/learning-work/reminders', { enabled: !enabled });
      setEnabled(result.enabled);
    } catch (e) { toast.push(e.message, 'error'); }
    finally { setSaving(false); }
  }
  useEffect(() => {
    let mounted = true;
    api
      .get('/learning-work')
      .then((d) => {
        if (mounted) { set(d.items); setEnabled(d.enabled); }
      })
      .catch(() => {
        if (mounted) fail(true);
      });
    return () => {
      mounted = false;
    };
  }, [role]);
  const rows = items.filter((x) => !child || x.childId === child).sort((a, b) => a.due.localeCompare(b.due));
  if (failed) return <p role="alert">Lernziele und Quizaufgaben konnten nicht geladen werden.</p>;
  const family = role === 'eltern' && enabled !== null;
  if (!rows.length && !family) return null;
  return (
    <section className="mb-6">
      {family && <details className="mb-3 border-b border-line">
        <summary className="py-3 cursor-pointer">Wochenhinweise für Eltern · {enabled ? 'Ein' : 'Aus'}</summary>
        <label className="flex items-start gap-3 pb-3 text-sm">
          <input className="mt-1" type="checkbox" checked={enabled} disabled={saving} onChange={reminders}/>
          Für alle verknüpften Kinder höchstens einmal pro Woche an die Prüfung von Aufgaben und Anwesenheit erinnern.
          Auslöser in 28 Tagen sind drei Verspätungen, zwei unentschuldigte Fehltermine oder zwei verpasste Aufgaben.
        </label>
      </details>}
      {rows.length > 0 && <h2 className="text-title3 font-semibold mb-2">Lernziele und Quizaufgaben</h2>}
      {rows.map((x) => (
        <div
          key={x.id + x.childId}
          className="flex items-center justify-between gap-3 border-b border-line py-3"
        >
          <div className="min-w-0 break-words">
            <span className="text-footnote text-sage-muted">
              {role === 'eltern' ? x.name + ' · ' : ''}
              {x.className} · {fmt(x.due)} · {x.done ? 'Erledigt' : x.closed ? 'Beendet' : 'Offen'}
            </span>
            <p className="font-semibold">{x.target}</p>
            {x.step && <p>{x.step}</p>}
          </div>
          {x.quiz && role !== 'eltern' && (
            <Link className="text-mint-light font-medium py-3 shrink-0" to={'/quiz?runde=' + x.id}>
              Quiz öffnen →
            </Link>
          )}
        </div>
      ))}
    </section>
  );
}
export function Learning({ id }) {
  const [rows, set] = useState(null),
    [busy, wait] = useState(false),
    [query, search] = useState(''),
    [filter, toggle] = useState(false),
    [error, fail] = useState(''),
    toast = useToast();
  const path = '/learning/' + id;
  useEffect(() => {
    let current = true;
    api
      .get(path)
      .then((d) => {
        if (current) set(d.rows);
      })
      .catch((e) => {
        if (current) fail(e.message);
      });
    return () => {
      current = false;
    };
  }, [path]);
  async function save(data, form) {
    wait(true);
    try {
      const { goal } = await api.post(path, data);
      set((list) =>
        list.map((r) =>
          r.id !== goal.studentId ? r : { ...r, goals: [goal, ...r.goals.filter((x) => x.id !== goal.id)] },
        ),
      );
      form?.reset();
      toast.push('Lernziel gespeichert', 'success');
    } catch (e) {
      toast.push(e.message, 'error');
    } finally {
      wait(false);
    }
  }
  if (error) return <p role="alert">{error}</p>;
  if (!rows) return <Spinner />;
  const matches = rows.filter(r=>(!filter || r.hints.length) && r.name.toLocaleLowerCase('de').includes(query.trim().toLocaleLowerCase('de')));
  return (
    <section className="pb-6">
      <h2 className="text-title3 font-bold">Lernbegleitung</h2>
      <p className="text-sm text-sage-muted py-2">
        Letzte 28 Tage im Vergleich zum vorherigen Zeitraum. Hinweise sind Gesprächsanlässe und beeinflussen
        keine Note.
      </p>
      <div className="flex items-center justify-between flex-wrap gap-2 py-3">
        <input type="search" className="input sm:max-w-xs" placeholder="Schüler suchen" aria-label="Schüler suchen" value={query} onChange={e=>search(e.target.value)}/>
        <label className="flex gap-2 items-center min-h-11 text-sm">
          <input type="checkbox" checked={filter} onChange={() => toggle(!filter)} /> Nur mit Hinweisen ({rows.filter(r=>r.hints.length).length})
        </label>
      </div>
      {!matches.length && <p role="status">Keine passenden Schüler.</p>}
      {matches.map(r => (
          <details key={r.id} className="learning-person border-b border-line">
            <summary className="school-row">
              <ChevronRight className="school-caret" size={18} aria-hidden="true"/>
              <strong>{r.name}</strong>
              {r.hints.length>0 && <span className="text-status-late text-sm">Gespräch prüfen</span>}
              <span className="ml-auto text-sm text-sage-muted">
                {r.goals.filter(g=>!g.done).length} {r.goals.filter(g=>!g.done).length===1?'Ziel':'Ziele'} offen
              </span>
            </summary>
            <details className="mb-3">
              <summary className="school-row">Entwicklungsbericht · 16 Wochen</summary>
              <p className="text-sm mb-3">Je vier Wochen. Fehlzeiten zeigen nur unentschuldigte Termine. Prüfungswerte erst ab drei Ergebnissen.</p>
              <div className="overflow-auto"><table className="w-full text-sm tabular-nums text-left">
                <thead><tr><th>Ab</th><th>Termine</th><th>Fehlt</th><th>Spät</th><th>Prüfungen</th></tr></thead>
                <tbody>{r.periods?.map(p=><tr key={p.from}><td>{fmt(p.from)}</td><td>{p.days}</td><td>{p.missing}</td><td>{p.late}</td><td>{p.exams>=3?p.score+' %':'–'}</td></tr>)}</tbody>
              </table></div>
              <p className="text-sm py-3">{r.goals.filter(g=>g.done).length} von {r.goals.length} Förderzielen erreicht. {r.hints.join(' ')}</p>
            </details>
            <div className="learning-insights">
            <figure className="mb-4">
              <figcaption className="text-sm font-semibold">Verspätungen in Minuten · je 28 Tage</figcaption>
              {[[r.previous,'Vorher'],[r.current,'Jetzt']].map(([period,label])=>
                <div key={label} className="flex items-center gap-3 text-sm py-1 tabular-nums">
                  <span className="w-14">{label}</span>
                  <span className="flex-1 rounded-full bg-subtle overflow-hidden" aria-hidden="true">
                    <span className="block h-2 rounded-full bg-mint-light" style={{width:100*period.minutes/Math.max(1,r.current.minutes,r.previous.minutes)+'%'}}/>
                  </span>
                  <span className="w-16 text-right">{period.days ? period.minutes+' Min' : '–'}</span>
                </div>)}
              {r.current.late>=3 && <p className="text-sm mt-2">Ø {Math.round(r.current.minutes/r.current.late)} Minuten je Verspätung. Ankunft gemeinsam planen.</p>}
            </figure>
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr>
                  <th className="text-left">Erfasst</th>
                  <th>Vorher</th>
                  <th>Jetzt</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries({
                  days: 'Termine',
                  missing: 'Unentschuldigt',
                  excused: 'Entschuldigt',
                  late: 'Verspätungen',
                  minutes: 'Minuten zu spät',
                  homework: 'Aufgaben verpasst',
                }).map(([k, label]) => (
                  <tr key={k}>
                    <td className="py-1">{label}</td>
                    <td className="text-center">{r.previous[k]}</td>
                    <td className="text-center font-semibold">{r.current[k]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            {r.current.exams>0&&<p className="text-sm py-2">{r.current.exams} freigegebene Prüfungen · Ø {r.current.score} % in 28 Tagen</p>}
            {r.goals.length>0&&<p className="py-2 text-sm">Förderplan · {r.goals.filter(g=>g.done).length} von {r.goals.length} Zielen erreicht</p>}
            {r.meetings&&<details className="border-y border-line">
              <summary className="school-row">Elterngespräche · {r.meetings.length}</summary>
              {[...r.meetings].sort((a,b)=>b.date.localeCompare(a.date)).map(x=><p key={x.id} className="text-sm py-2 whitespace-pre-wrap break-words"><strong>{fmt(x.date)}</strong> · {x.agreement}</p>)}
              <form className="space-y-2 pb-4" onSubmit={async e=>{
                e.preventDefault();const form=e.currentTarget;
                wait(true);
                try{
                  const {note}=await api.post(path+'/meeting',{studentId:r.id,...Object.fromEntries(new FormData(form))});
                  set(list=>list.map(x=>x.id===r.id?{...x,meetings:[note,...x.meetings]}:x));
                  form.reset();toast.push('Gespräch dokumentiert','success');
                }catch(err){toast.push(err.message,'error')}finally{wait(false)}
              }}>
                <label className="block">Gesprächsdatum<input type="date" name="date" required className="input"/></label>
                <label className="block">Vereinbarung und nächster Schritt<textarea name="agreement" required maxLength={600} className="input"/></label>
                <p className="text-footnote">Intern für zuständige Klassenlehrkräfte und Systemadministration. Keine Gesundheitsdaten eintragen.</p>
                <Button type="submit" disabled={busy}>Gespräch dokumentieren</Button>
              </form>
            </details>}
            {r.hints.map((h) => (
              <p key={h} className="py-2 text-sm">
                {h}
              </p>
            ))}
            {r.history.map((h) => (
              <div key={h.id} className="py-2">
                <strong>Früher · {h.name}</strong>
                <p>
                  {h.attendance.sessions} Termine · {h.attendance.late} spät · {h.attendance.unexcused}{' '}
                  unentschuldigt
                </p>
                {h.exams.length > 0 && <p>Prüfungen · {h.exams.join(' %, ')} %</p>}
                {h.reports.map((v, i) => (
                  <p key={i}>
                    {v.name} · {v.grades.map((g) => g.name + ' ' + g.grade).join(' · ')}
                  </p>
                ))}
              </div>
            ))}
            {r.goals.map((g) => (
              <div key={g.id} className="py-3 border-t border-line">
                <strong>{g.target}</strong>
                <p>
                  {g.step} · {fmt(g.due)}
                </p>
                {r.editable ? (
                  <button
                    className="min-h-11 text-mint-light"
                    disabled={busy}
                    onClick={() => save({ id: g.id, studentId: r.id, revision: g.revision, done: !g.done })}
                  >
                    {g.done ? 'Erneut öffnen' : 'Als erreicht markieren'}
                  </button>
                ) : g.done ? (
                  'Erreicht'
                ) : (
                  'Offen'
                )}
              </div>
            ))}
            {r.editable && (
              <form
                className="learning-form space-y-2 py-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  save(
                    { ...Object.fromEntries(new FormData(e.currentTarget)), studentId: r.id },
                    e.currentTarget,
                  );
                }}
              >
                <strong>Förderplan · neues Ziel</strong>
                <p className="text-sm text-sage-muted">Sichtbar für den Schüler und verknüpfte Eltern.</p>
                <input
                  className="input"
                  aria-label="Konkretes Lernziel" placeholder="Konkretes Lernziel"
                  name="target"
                  required
                  maxLength={240}
                />
                <input
                  className="input"
                  aria-label="Nächster Schritt" placeholder="Nächster Schritt"
                  name="step"
                  required
                  maxLength={240}
                />
                <label className="block">
                  Prüftermin
                  <input type="date" className="input" name="due" required />
                </label>
                <Button type="submit" disabled={busy}>
                  Lernziel speichern
                </Button>
              </form>
            )}
          </details>
        ))}
    </section>
  );
}
