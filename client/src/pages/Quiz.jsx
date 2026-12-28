import {useSearchParams} from 'react-router-dom';
import { useEffect, useState, useRef } from 'react';
import { api } from '../lib/api.js';
import AppLayout from '../components/AppLayout.jsx';
import { Button, useToast, Spinner } from '../components/ui.jsx';

const blank = () => ({ text: '', options: ['', ''], correct: 0 });
const labels = { live: 'Live', homework: 'Hausaufgabe', practice: 'Freies Üben' };
export default function Quiz() {
  const [rooms, setRooms] = useState(null),
    [classes, setClasses] = useState([]),
    [game, setGame] = useState(null);
  const [items, setItems] = useState(null),
    [title, setTitle] = useState(''),
    [mode, setMode] = useState('live');
  const [busy, setBusy] = useState(false),
    token = useRef(0),
    toast = useToast();
  const [params]=useSearchParams();
  const linked=params.get('runde');
  useEffect(()=>{if(linked&&/^[a-zA-Z0-9_-]+$/.test(linked))run(linked);},[linked]);
  function load() {
    Promise.all([api.get('/quiz'), api.get('/classes')])
      .then(([a, b]) => {
        setRooms(a.games);
        setClasses(b.classes.filter((c) => c.canEdit && c.active));
      })
      .catch((e) => toast.push(e.message, 'error'));
  }
  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (!document.hidden && !game && !items) load();
    }, 15000);
    return () => clearInterval(t);
  }, [game?.id, !!items]);
  useEffect(() => {
    if (!game || game.finished || (game.mode !== 'live' && !game.manager)) return;
    const t = setInterval(
      async () => {
        if (document.hidden || busy) return;
        const n = ++token.current;
        try {
          const d = await api.get('/quiz/' + game.id);
          if (n === token.current) setGame(d);
        } catch (e) {
          if (n === token.current) {
            toast.push(e.message, 'error');
            setGame(null);
          }
        }
      },
      game.mode === 'live' ? 1500 : 10000,
    );
    return () => {
      clearInterval(t);
      token.current++;
    };
  }, [game?.id, game?.finished, busy]);
  async function run(id, body) {
    if (busy) return;
    token.current++;
    setBusy(true);
    try {
      const path = '/quiz' + (id ? '/' + id : '');
      setGame(await (body ? api.post(path, body) : api.get(path)));
      setItems(null);
    } catch (e) {
      toast.push(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const action = (action, choice) => run(game.id, { action, choice, index: game.index });
  const edit = (i) => (patch) => setItems((a) => a.map((q, j) => (i === j ? { ...q, ...patch } : q)));
  const live = game?.mode === 'live',
    q = game?.question;
  return (
    <AppLayout title="Klassenquiz">
      <section className="max-w-2xl mx-auto space-y-5 pb-12">
        {(items || game) && (
          <Button
            disabled={busy}
            variant="ghost"
            onClick={() => {
              setItems(null);
              setGame(null);
            }}
          >
            ‹ Alle Runden
          </Button>
        )}
        {items ? (
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.target);
              run(null, {
                title,
                mode,
                items,
                classId: f.get('classId'),
                seconds: Number(f.get('seconds') || 30),
                deadline: f.get('deadline') ? new Date(f.get('deadline')).toISOString() : null,
              });
            }}
          >
            <input
              className="input"
              placeholder="Titel der Runde"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <select className="input" aria-label="Klasse" name="classId">
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              className="input"
              aria-label="Spielweise"
              value={mode}
              onChange={(e) => setMode(e.target.value)}
            >
              {Object.entries(labels).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            {mode === 'live' ? (
              <select className="input" aria-label="Zeit" name="seconds" defaultValue="30">
                {[15, 30, 60, 90].map((t) => (
                  <option key={t} value={t}>
                    {t} Sekunden je Frage
                  </option>
                ))}
              </select>
            ) : (
              <label className="block">
                Verfügbar bis
                <input className="input" type="datetime-local" name="deadline" required />
              </label>
            )}
            {items.map((item, i) => (
              <fieldset key={i} className="space-y-3 border-t border-line pt-4">
                <input
                  required
                  className="input"
                  placeholder={'Frage ' + (i + 1)}
                  value={item.text}
                  onChange={(e) => edit(i)({ text: e.target.value })}
                />
                <p className="text-sm">Richtige Antwort auswählen</p>
                {item.options.map((o, j) => (
                  <label key={j} className="flex items-center gap-3">
                    <input
                      type="radio"
                      name={'solution' + i}
                      checked={item.correct === j}
                      onChange={() => edit(i)({ correct: j })}
                    />
                    <input
                      required
                      className="input"
                      placeholder={'Antwort ' + (j + 1)}
                      value={o}
                      onChange={(e) =>
                        edit(i)({ options: item.options.map((x, k) => (k === j ? e.target.value : x)) })
                      }
                    />
                  </label>
                ))}
                {item.options.length < 4 && (
                  <button
                    type="button"
                    className="p-3"
                    onClick={() => edit(i)({ options: [...item.options, ''] })}
                  >
                    + Antwort
                  </button>
                )}
                {items.length > 1 && (
                  <button
                    type="button"
                    className="p-3"
                    onClick={() => setItems(items.filter((_, k) => k !== i))}
                  >
                    Frage entfernen
                  </button>
                )}
              </fieldset>
            ))}
            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={items.length >= 50}
                onClick={() => setItems([...items, blank()])}
              >
                + Frage
              </Button>
              <Button disabled={busy} type="submit">
                Für Klasse öffnen
              </Button>
            </div>
          </form>
        ) : game ? (
          <>
            <p className="text-sage-muted">
              {labels[game.mode]} · {game.title} · {game.count} {game.count === 1 ? 'Frage' : 'Fragen'}
            </p>
            {game.finished ? (
              <h2 className="text-2xl font-bold">Auswertung</h2>
            ) : !game.manager && !game.joined ? (
              <Button disabled={busy} onClick={() => action('join')}>
                Mitmachen
              </Button>
            ) : (
              <>
                {live && (
                  <p aria-live="polite">
                    {game.players} dabei ·{' '}
                    {q ? game.received + ' Antworten · ' + game.remaining + ' s' : 'Warten auf den Start'}
                  </p>
                )}
                {q && (
                  <>
                    <div className="flex items-center gap-3 text-sm tabular-nums">
                      <span>Frage {game.index+1} von {game.count}</span>
                      <progress className="flex-1 min-w-0 h-2 accent-emerald-700" aria-label="Quizfortschritt" value={game.index+1} max={game.count}/>
                    </div>
                    {live && !game.answered && game.remaining<=5 && <p role="status" className="font-semibold text-status-late">{game.remaining===0?'Zeit abgelaufen':'Letzte fünf Sekunden'}</p>}
                    <h2 className="text-2xl font-bold break-words">
                      {game.index + 1}. {q.text}
                    </h2>
                    <div className="grid sm:grid-cols-2 gap-3">
                      {q.options.map((o, i) => (
                        <button
                          key={i}
                          className="quiz-choice rounded-2xl text-left p-5 text-lg font-semibold min-h-24 text-white break-words"
                          style={{ background: ['#125544', '#314e70', '#844624', '#644267'][i] }}
                          disabled={busy || game.manager || game.answered || game.remaining === 0}
                          onClick={() => action('answer', i)}
                        >
                          <span aria-hidden="true" className="inline-block mr-3">{['◆','●','▲','■'][i]}</span>{'ABCD'[i]} · {o} {q.correct === i ? '✓' : ''}
                        </button>
                      ))}
                    </div>
                    {game.answered && <p role="status">Antwort gespeichert</p>}
                  </>
                )}
                {game.manager && (
                  <div className="flex gap-3">
                    {live && (
                      <Button disabled={busy} onClick={() => action('next')}>
                        {!q ? 'Start' : game.index + 1 === game.count ? 'Auswerten' : 'Nächste Frage'}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => window.confirm('Für alle beenden?') && action('close')}
                    >
                      Beenden
                    </Button>
                  </div>
                )}
              </>
            )}
            {game.board.map((r, i) => (
              <div key={i} className="flex justify-between border-b border-line py-2">
                <strong>{r.mine ? 'Du' : r.name}</strong>
                <span>
                  {r.score} richtig · {r.done} beantwortet
                </span>
              </div>
            ))}
            {game.review?.map((r, i) => (
              <div key={i}>
                <strong>{r.text}</strong>
                <p>
                  {r.correct ? '✓' : '×'} {r.answer}
                </p>
                {!r.correct && <p>Lösung · {r.solution}</p>}
              </div>
            ))}
            {game.finished &&
              game.mode === 'practice' &&
              game.review?.length === game.count &&
              Date.now() < game.deadline && <Button onClick={() => action('retry')}>Noch einmal üben</Button>}
            {game.manager && (
              <Button
                variant="outline"
                onClick={() => {
                  setTitle(game.title);
                  setItems(game.items);
                  setMode(game.mode);
                  setGame(null);
                }}
              >
                Als Vorlage nutzen
              </Button>
            )}
          </>
        ) : !rooms ? (
          <Spinner />
        ) : (
          <>
            {!!classes.length && (
              <Button
                onClick={() => {
                  setTitle('');
                  setItems([blank()]);
                }}
              >
                Neue Runde
              </Button>
            )}
            {!rooms.length && <p>Noch keine Runden in deiner Klasse.</p>}
            {rooms.map((g) => (
              <button
                key={g.id}
                disabled={busy}
                className="w-full text-left py-3 border-b border-line"
                onClick={() => run(g.id)}
              >
                <strong>{g.title}</strong>
                <p className="text-sage-muted">
                  {labels[g.mode]} ·{' '}
                  {g.finished ? 'Beendet' : 'Bis ' + new Date(g.deadline).toLocaleString('de-DE')}
                </p>
              </button>
            ))}
          </>
        )}
      </section>
    </AppLayout>
  );
}
