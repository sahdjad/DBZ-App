import TartilTraining, { SoundReview, NextPractice } from './TartilTraining.jsx';
import { ClipBuffer } from '../lib/recitation/clips.js';
import TajweedPractice from './TajweedPractice.jsx';
import SimilarAyat from './SimilarAyat.jsx';
import { isCleanReview, reviewAyat } from '../lib/recitation/review.js';
import { sendSession } from '../lib/recitation/outbox.js';
// „Auswendig rezitieren" – KI-Rezitation auf der echten Mushaf-Seite, im
// selben Vollbild-Leser wie „Lesen" (components/mushaf/MushafShell.jsx).
//
// Zwei Anzeigen, EINE Sitzung (lib/recitation/liveTracker.js):
//  - Text versteckt: noch nicht rezitierte Wörter sind verdeckt (die Wort-
//    breite bleibt, die Seite springt nicht) und erscheinen, sobald die
//    Erkennung sie bestätigt.
//  - Text sichtbar: die ganze Seite bleibt lesbar, die App folgt der
//    Rezitation (dezente Markierung des aktuellen Wortes).
// Das Augen-Symbol wechselt jederzeit -- ohne das Mikrofon neu zu starten,
// ohne Stand/Position zu verlieren und ohne Ladebildschirm.
//
// Zwei Übungsumfänge: frei (einfach anfangen, die App findet die Stelle im
// ganzen Qur'an -- Live-Erkennung) oder gezielt (Sure/Ayat, Seiten, Juzʼ).
// Die Sitzung läuft über Seiten- und Surengrenzen weiter; die Seite blättert
// (bzw. scrollt) mit. Wer selbst blättert, kann jederzeit „Zurück zur Rezitation".
//
// Spracherkennung: Lautvergleich mit dem Qur'an direkt auf dem
// Gerät (lib/asr/). Audio verlässt das Gerät nie. KEIN simulierter
// Fortschritt. Gespeichert wird nur die Übungsstatistik (Server, sichtbar für
// die Person und die Lehrkräfte ihrer Klasse) -- keine Bewertung.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic, Pause, Play, Award, BookOpenText, Eye, EyeOff, Lightbulb, Target, History, Square, AlertTriangle, Undo2, Search, Loader2, BookOpen, ChevronRight, Info, Download,
} from 'lucide-react';
import { Button, Segmented, Spinner } from '../components/ui.jsx';
import MushafShell, { Sheet } from '../components/mushaf/MushafShell.jsx';
import { api } from '../lib/api.js';
import { LiveSpeech } from '../lib/asr/liveSpeech.js';
import { modelCached as hasCachedModel } from '../lib/asr/liveModel.js';
import { useAuth } from '../lib/AuthContext.jsx';
import { clampPage, lastPage, rememberPage, prefetchPage } from '../lib/mushafPages.js';
import { loadQuranIndex } from '../lib/recitation/quranIndex.js';
import { LiveTracker, wordIndex, issueLabels } from '../lib/recitation/liveTracker.js';
import { KIND } from '../lib/recitation/record.js';
import { RecitationSessionList, fmtDuration, fmtRange } from '../components/RecitationSessions.jsx';

const DISPLAY_KEY = 'dbz-hifz-display';
const fmtMb = (b) => `${(b / 1000000).toFixed(0)} MB`;
const ERROR_TEXT = {
  interrupted: 'Mikrofon unterbrochen. Zum Fortsetzen erneut antippen.',
  timeout: 'Die letzten Wörter konnten nicht vollständig ausgewertet werden.',
  'not-allowed': 'Mikrofonzugriff wurde nicht erlaubt. Bitte in den Browser-Einstellungen erlauben.',
  'audio-capture': 'Kein Mikrofon gefunden.',
};
const newSessionId = () => `rs_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

function useModelCached() {
  const [cached, setCached] = useState(null);
  useEffect(() => {
    let alive = true;
    hasCachedModel().then(value => { if (alive) setCached(value); });
    return () => { alive = false; };
  }, []);
  return cached;
}

export function createSpeech() { return new LiveSpeech(); }

export default function HifzRecitationMode({ surahs, initialSpeech }) {
  const { user } = useAuth();
  const consent = Boolean(user?.consentAt);
  const modelCached = useModelCached();
  const surahName = useCallback((n) => surahs?.find((s) => s.n === n)?.name || `Sure ${n}`, [surahs]);

  // ---- Qur'an-Index -------------------------------------------------------
  const [index, setIndex] = useState(null);
  const [indexError, setIndexError] = useState(null);
  useEffect(() => {
    let alive = true;
    loadQuranIndex().then((ix) => { if (alive) setIndex(ix); }).catch((e) => { if (alive) setIndexError(e.message); });
    return () => { alive = false; };
  }, []);

  const [open, setOpen] = useState(false); // Vollbild-Leser offen?
  const [page, setPageState] = useState(() => lastPage(user.id, 'practice', lastPage(user.id)));
  const setPage = (p) => { const q = clampPage(p); rememberPage(q, user.id, 'practice'); setPageState(q); };
  const [rangeSheet, setRangeSheet] = useState(false);

  // ---- Sitzung --------------------------------------------------------------
  const trackerRef = useRef(null);
  const filterKey='tartil-filter-'+user.id;
  const [filtered,setFiltered]=useState(()=>{
    try { return localStorage.getItem(filterKey)==='1'; } catch { return false; }
  });
  const coachKey='tartil-sound-'+user.id;
  const [coach,setCoach]=useState(()=>{
    try { return localStorage.getItem(coachKey)==='1'; } catch { return false; }
  });
  const [clips,setClips] = useState(false);
  const [previous,setPrevious] = useState(null);
  const [, setTick] = useState(0);
  const rerender = useCallback(() => setTick((t) => t + 1), []);
  const tracker = trackerRef.current;
  const [display, setDisplay] = useState(() => { try { return localStorage.getItem(DISPLAY_KEY) === 'visible' ? 'visible' : 'hidden'; } catch { return 'hidden'; } });
  const [peek, setPeek] = useState(false);
  const [capture, setCapture] = useState('idle');
  const [captureError, setCaptureError] = useState(null);
  const [progress, setProgress] = useState(null);
  const [slowDevice, setSlowDevice] = useState(false);
  const [noAudio, setNoAudio] = useState(false);
  const [following, setFollowing] = useState(true);
  const [showPages, setShowPages] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [ended, setEnded] = useState(false);
  const [sheet, setSheet] = useState(null); // 'help' | 'summary'
  const [saveState, setSaveState] = useState('idle');
  const metaRef = useRef(null); // { id, startedAt, activeSec, hiddenSec, visibleSec }
  const heardRef = useRef(false);
  const timing = useRef({});
  const noteFirstText = () => {
    const t = timing.current;
    if (t.listening != null && t.first == null) t.first = Math.round(performance.now() - t.listening);
  };

  const readingNow = display === 'visible' || peek;
  useEffect(() => { trackerRef.current?.setReading(readingNow); }, [readingNow]);

  const handlersRef = useRef(null);
  handlersRef.current = {
    onSignal: () => {
      heardRef.current = true;
      setNoAudio(false);
      timing.current.signal ??= performance.now();
    },
    onRecitation: (message) => {
      const tr = trackerRef.current;
      if (!tr || message.session !== metaRef.current?.id) return;
      if (message.event.type==='signal' && message.runId===tr.take && message.event.state===tr.signal) return;
      tr.accept(message);
      const {event,runId} = message;
      const buffer=speechRef.current?.clipBuffer;
      if (buffer && event.location) {
        const g=wordIndex(tr.index,event.location);
        if (tr.pronunciation.has(g) || tr.issues.has(g) || tr.approximate.has(g)) {
          buffer.capture(g,event.timeMs,runId);
        }
      } else if (buffer && event.type==='word' && !tr.issues.has(tr.current)) {
        buffer.clips.delete(tr.current);
      }
      if (tr.current != null) noteFirstText();
      rerender();
    },
    onState: (state, err) => {
      if (state === 'requesting' && metaRef.current?.freshSearch) {
        // Erst nach dem Abschluss der vorherigen Aufnahme zurücksetzen.
        trackerRef.current.searchAgain();
        metaRef.current.freshSearch = false;
      }
      if (state === 'listening') {
        timing.current.listening ??= performance.now();
        setReady(speechRef.current.ready);
        speechRef.current.readyPromise?.then(() => setReady(true)).catch(() => {});
      }
      if (state === 'error') {
        setReady(speechRef.current?.ready || false);
        if (err === 'timeout') timing.current.timeout = true;
        if (err === 'interrupted') speechRef.current.stop().then(() => save(true));
      }
      setCapture(state); setCaptureError(err || null);
    },
    onProgress: (p) => setProgress(p),
    onPerf: (p) => {
      const t = timing.current;
      t.total = (t.total || 0) + p.elapsed;
      t.audio = (t.audio || 0) + p.windowSec;
      t.maxBacklog = Math.max(t.maxBacklog || 0, p.backlog);
      setSlowDevice(p.backlog >= 1);
    },
  };
  const speechRef = useRef(null);
  if (!speechRef.current) {
    speechRef.current = Object.assign(initialSpeech || createSpeech(), {
      onRecitation: (x) => handlersRef.current.onRecitation(x),
      onState: (a, b) => handlersRef.current.onState(a, b),
      onSignal: () => handlersRef.current.onSignal(),
      onProgress: (x) => handlersRef.current.onProgress(x),
      onPerf: (x) => handlersRef.current.onPerf(x),
    });
  }
  const speech = speechRef.current;
  speech.reading = readingNow;
  const clearClips = () => {
    speech.clipBuffer?.clear();
    speech.clipBuffer=null;
  };
  const supported = speech.supported;
  const [prepFailed, setPrepFailed] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [ready, setReady] = useState(speech.ready);
  const prepare = useCallback(() => {
    setPrepFailed(false);
    setPreparing(true);
    speech.preload().then(() => setReady(true)).catch(() => { setReady(false); setPrepFailed(true); }).finally(() => setPreparing(false));
  }, [speech]);
  useEffect(() => {
    if (modelCached && supported && consent) prepare();
  }, [modelCached, supported, consent, prepare]);
  const listening = capture === 'listening';
  const micBusy = capture === 'finishing' || capture === 'requesting';

  // Übungszeit mitzählen (nur während das Mikrofon wirklich zuhört).
  const readingRef = useRef(readingNow);
  readingRef.current = readingNow || !!tracker?.showsAyah(tracker.current);
  useEffect(() => {
    if (!listening) return undefined;
    const t = setInterval(() => {
      const m = metaRef.current;
      if (!m) return;
      m.activeSec++;
      if (readingRef.current) m.visibleSec++; else m.hiddenSec++;
    }, 1000);
    return () => clearInterval(t);
  }, [listening]);

  // Ehrlicher Hinweis, wenn das Mikrofon an ist, aber nichts ankommt.
  useEffect(() => {
    if (!listening) { setNoAudio(false); return undefined; }
    heardRef.current = false;
    const t = setTimeout(() => { if (!heardRef.current) setNoAudio(true); }, 7000);
    return () => clearTimeout(t);
  }, [listening]);

  // ---- Speichern (nur Zahlen/Stellen, nie Audio) -------------------------
  const save = useCallback((keepalive = false) => {
    const tr = trackerRef.current;
    const m = metaRef.current;
    if (!tr || !m) return;
    const s = tr.summary();
    const c = s.counts;
    if (!(c.memory + c.read + c.assisted + c.missed) && !s.hints && !s.ayahHints) return;
    const body = { id: m.id, startedAt: m.startedAt, endedAt: new Date().toISOString(), activeSec: m.activeSec, hiddenSec: m.hiddenSec, visibleSec: m.visibleSec, ...s };
    const seq = m.seq = (m.seq || 0) + 1;
    if (!keepalive) setSaveState('saving');
    sendSession({ ...body, owner: user.id }, keepalive).then(state => {
      if (metaRef.current === m && seq === m.seq) setSaveState(state);
    });
  }, [user.id]);

  // Mikrofon zuverlässig stoppen (Tab verlassen/verstecken, Ansicht verlassen) und Stand sichern.
  const hiddenRef = useRef(null);
  hiddenRef.current = () => { if (trackerRef.current && !ended) { save(true); pause(true); } };
  useEffect(() => {
    const onHide = () => { if (document.hidden) hiddenRef.current(); };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      clearClips();
      save(true);
      speech.stop().then(() => { save(true); speech.dispose(); });
    };
  }, [speech, save]);

  const begin = (scope) => {
    setShowPages(false);
    setRangeSheet(false);
    if (!index || !consent || !supported) return;
    setOpen(true); setChrome(true);
    if (!globalThis.isSecureContext) { setCapture('error'); setCaptureError('Bitte HTTPS oder localhost verwenden.'); return; }
    if (trackerRef.current && metaRef.current && !ended) save();
    timing.current = { start: performance.now() };
    setSlowDevice(false);
    clearClips();
    if (clips) speech.clipBuffer=new ClipBuffer();
    setClips(false);
    speech.filtered = filtered;
    speech.practice = !!scope.test || coach;
    if (scope.test) setPrevious(scope);
    if (scope.test || scope.reviewWords) setDisplay('hidden');
    const tr = new LiveTracker(index, { scope, reading: !scope.test && !scope.reviewWords && readingNow });
    trackerRef.current = tr;
    metaRef.current = { id: newSessionId(), startedAt: new Date().toISOString(), activeSec: 0, hiddenSec: 0, visibleSec: 0 };
    setEnded(false); setSaveState('idle'); setFollowing(true); setPeek(false); setSheet(null);
    if (tr.phase === 'tracking') setPage(index.pageOf(tr.cursor));
    speech.start(metaRef.current.id, tr.passage(), tr.anchor(), scope.kind === 'free');
    rerender();
  };
  const resume = () => {
    const tr = trackerRef.current, m = metaRef.current;
    if (!tr || !m || ended) return;
    setCaptureError(null);
    setFollowing(true);
    m.freshSearch = tr.shouldSearchOnResume(m.background, Date.now() - (m.pausedAt ?? Date.now()));
    m.background = false;
    m.pausedAt = null;
    speech.start(m.id, tr.passage(), m.freshSearch ? null : tr.anchor(), tr.scope.kind === 'free');
  };
  const pause = (background = false) => {
    const current = metaRef.current;
    if (current) {
      current.background ||= background === true;
      current.pausedAt ??= Date.now();
    }
    setCapture('paused');
    speech.stop().then(() => { if (current === metaRef.current) save(background === true); });
  };
  async function finish() {
    const current = metaRef.current;
    if (!current || current.finishing) return;
    current.finishing = true;
    setCapture('finishing');
    await speech.stop();
    if (current !== metaRef.current) return;
    setCapture('idle');
    setEnded(true); setPeek(false); setSheet('summary');
    save();
  }
  // Positionen kommen schon während des letzten Wortes. Beim Bereichsende
  // noch den Ausklang und die Rückmeldung des Prüfers abwarten.
  const complete = tracker?.phase === 'complete';
  useEffect(() => {
    if (!complete || !listening) return;
    const timer = setTimeout(finish, 1800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [complete, listening, tracker]);
  const closeSession = () => { clearClips(); speech.stop(); trackerRef.current = null; metaRef.current = null; setEnded(false); setCapture('idle'); setPeek(false); setSheet(null); rerender(); };
  const closeReader = async () => {
    clearClips();
    if (trackerRef.current && !ended) { setCapture('finishing'); await speech.stop(); save(); }
    trackerRef.current = null; metaRef.current = null;
    setEnded(false); setCapture('idle'); setPeek(false); setSheet(null); setOpen(false);
    rerender();
  };

  const onMic = () => {
    if (micBusy) return;
    if (!trackerRef.current || ended) { begin({ kind: 'free' }); return; }
    if (listening) pause(); else resume();
  };
  const toggleDisplay = () => {
    const next = display === 'hidden' ? 'visible' : 'hidden';
    setDisplay(next); setPeek(false);
    try { localStorage.setItem(DISPLAY_KEY, next); } catch { /* egal */ }
  };
  const togglePeek = () => {
    setPeek((p) => { if (!p) trackerRef.current?.notePeek(); return !p; });
    setSheet(null);
  };
  const help = (what) => {
    const tr = trackerRef.current;
    if (!tr) return;
    if (what === 'word') tr.hintNext();
    else if (what === 'ayah') tr.hintAyah();
    else if (what === 'search') {
      const restart = listening;
      setCapture('paused');
      speech.stop().then(() => {
        if (tr !== trackerRef.current || metaRef.current?.finishing) return;
        tr.searchAgain();
        setFollowing(true);
        if (restart) resume();
        rerender();
      });
    }
    setSheet(null);
    rerender();
  };

  // ---- Seite folgt der Rezitation -----------------------------------------
  const active = !!tracker && !ended;
  const anchor = tracker?.current ?? tracker?.cursor;
  const trackPage = active && anchor != null ? index.pageOf(anchor) : null;
  useEffect(() => {
    if (!active || !following || trackPage == null || trackPage === page) return;
    setPage(trackPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, following, trackPage, page]);
  // Nächste Seite rechtzeitig vorladen (kein Warten beim Umblättern).
  useEffect(() => { if (trackPage) prefetchPage(trackPage + 1); }, [trackPage]);

  // Blättern/Scrollen durch die Person = selbst durchsehen; die Rezitation
  // läuft weiter, „Zurück zur Rezitation" bringt sie zurück. shown: alle jetzt
  // sichtbaren Seiten (Doppelseite) -- liegt die rezitierte darunter, folgt der
  // Leser weiter und sie bleibt die aktuelle Seite.
  const onPageChange = (p, how, shown) => {
    let q = clampPage(p);
    if (how !== 'auto' && active && trackPage != null) {
      const sees = (shown || [q]).includes(trackPage);
      setFollowing(sees);
      if (sees) q = trackPage;
    }
    setPage(q);
  };
  const backToRecitation = () => { setFollowing(true); if (trackPage) setPage(trackPage); };

  // ---- Tastatur (Mac/iPad mit Tastatur); Pfeiltasten blättert der Leser ----
  const keyRef = useRef(null);
  keyRef.current = (e) => {
    if (!open || e.metaKey || e.ctrlKey || e.altKey || sheet || rangeSheet) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (['input', 'select', 'textarea'].includes(tag)) return;
    // Leertaste auf einem fokussierten Knopf löst diesen Knopf aus (Standard) -- nicht zusätzlich das Mikrofon.
    if (tag === 'button' && e.key === ' ') return;
    if (e.key === ' ') { e.preventDefault(); onMic(); }
    else if ((e.key === 'v' || e.key === 'V') && active) toggleDisplay();
  };
  useEffect(() => {
    const on = (e) => keyRef.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  // ---- Darstellung je Wort --------------------------------------------------
  const tracking = active && tracker.phase === 'tracking';
  const current = active ? tracker.current : null;
  const hideMode = !!tracker && display === 'hidden' && !peek && !ended;
  const range = tracker?.range;
  const renderWord = (w) => {
    const g = w.g;
    if (!tracker) return {};
    if (w.e && hideMode) return { className: 'tartil-verse' };
    if (g == null) return {};
    // 37:130 „إِلْ يَاسِينَ": ein Wort auf der Seite, zwei im Index (g … gEnd).
    const tailKind = w.gEnd != null ? tracker.marks.get(w.gEnd) : undefined;
    const firstKind = tracker.marks.get(g);
    const kind = firstKind === KIND.MISSED || tailKind === KIND.MISSED ? KIND.MISSED
      : w.gEnd == null || tailKind ? firstKind : undefined;
    if (g < range[0] || g >= range[1]) {
      if (tracker.scope.test && hideMode && g>=range[1]) return {className:'mushaf-word-hidden',hidden:true};
      return { className: 'opacity-40' };
    }
    const passed = tracker.passed.has(g) || tracker.passed.has(w.gEnd);
    const known = passed || !!kind || tracker.hints.has(g) || tracker.hints.has(w.gEnd);
    const hidden = hideMode && !known && !tracker.showsAyah(g);
    const cls = [hidden ? 'mushaf-word-hidden' : 'tartil-word'];
    if (!hidden && tracker.scope.reviewWords?.some(word => word === index.pos[g] || word === index.pos[w.gEnd])) cls.push('tartil-review-word');
    if (passed || tracker.approximate.has(g) || tracker.approximate.has(w.gEnd)) cls.push('tartil-uncertain');
    if (listening && retryLine && (checking.g === g || checking.g === w.gEnd)) cls.push('tartil-retry');
    else if (kind === KIND.MISSED) cls.push('mushaf-word-missed');
    else if ([g,w.gEnd].some(at => tracker.issues.get(at)?.kind === 'added_word')) cls.push('tartil-extra');
    else if (g === current || (w.gEnd != null && current > g && current <= w.gEnd)) cls.push('is-recite-current');
    else if (kind === KIND.ASSISTED) cls.push('text-sage-muted');
    return { className: cls.join(' '), hidden };
  };
  const version = `${tracker?.version ?? 'x'}|${display}|${peek}|${ended}|${current}|${!!tracker}`;

  const where = anchor != null ? `${surahName(index.surah[anchor])}, Ayah ${index.ayah[anchor]}` : null;
  const nearby = g => current != null && Math.abs(current - g) <= 7;
  const issue = active ? [...tracker.issues.values()].reverse().find(x => nearby(x.g)) : null;
  const checking = active && tracker.checking;
  const different = checking?.reason === 'different';
  const retryLine = different || checking?.reason === 'mismatch' || checking?.reason === 'omitted';
  const review = checking?.g ?? issue?.g ?? (active ? [...tracker.approximate].reverse().find(nearby) : null);
  const retry = checking?.reason === 'omitted' ? 'Wort fehlt?' : different ? 'Anderes Wort · wiederholen' : retryLine ? 'Wort prüfen · noch einmal' : checking?.reason === 'ending' ? 'Wortende wiederholen'
    : 'Noch einmal';
  const reviewLabel = checking ? retry : issue ? issueLabels[issue.kind]
    : tracker?.soundHints.has(review) ? 'Laut prüfen' : 'Unsicher';
  let status;
  if (!tracker) status = index ? 'Mikrofon antippen und einfach losrezitieren – die App findet die Stelle selbst.' : 'Qur\'an-Index wird geladen …';
  else if (ended) status = 'Übung beendet.';
  else if (capture === 'finishing') status = 'Letzte Wörter werden ausgewertet …';
  else if (capture === 'requesting') status = 'Mikrofon …';
  else if (listening && !ready && progress?.total && !progress.phase && !modelCached)
    status = `Hört zu · Modell laden ${fmtMb(progress.loaded)} / ${fmtMb(progress.total)}`;
  else if (capture === 'error') status = ERROR_TEXT[captureError] || 'Die Spracherkennung konnte nicht starten. Bitte erneut auf das Mikrofon tippen.';
  else if (capture === 'unsupported') status = 'Dieser Browser unterstützt die Spracherkennung nicht.';
  else if (capture === 'paused' || capture === 'idle') status = `Pausiert${where ? ` · ${where}` : ''}. Der Stand bleibt erhalten.`;
  else if (tracker.signal === 'outside') status = 'Außerhalb der Übung · bitte im gewählten Bereich lesen.';
  else if (tracker.signal === 'lost') status = 'Anschluss wird gesucht · lies weiter.';
  else if (tracker.signal === 'ambiguous') status = 'Mehrere Stellen passen · lies weiter.';
  else if (tracker.scope.test && current == null) status = 'Selbsttest · ' + tracker.scope.label + ' · ab Wort 1';
  else if (tracker.scope.reviewWords && current == null) status = 'Wiederholung · ' + where + ' · ab Wort 1';
  else if (tracker.phase === 'searching') status = 'Hört zu · sucht die Stelle …';
  else status = `Hört zu · ${where}`;
  const micState = !tracker || ended ? 'off' : capture === 'listening' ? (tracker.phase === 'searching' ? 'search' : 'on') : micBusy ? 'busy' : capture === 'error' ? 'error' : 'paused';
  const showReturn = active && !following && trackPage != null && trackPage !== page;

  const showReview = review != null && listening && (checking || tracker.signal === 'locked');
  const reviewText = showReview && <span className={retryLine || (issue && !checking) ? 'text-status-absent' : 'text-status-late'}>
    {checking?.alternative
      ? `Ähnlich wie ${checking.alternative.surah}:${checking.alternative.ayah} · Wort ${index.pos[review]} prüfen`
      : `${reviewLabel} · ${surahName(index.surah[review])} ${index.ayah[review]} · Wort ${index.pos[review]}`}
  </span>;
  const statusBlock = (
    <div className="space-y-1">
      <p className="flex items-center gap-2 text-footnote" role="status" aria-live="polite">
        {micState === 'on' || micState === 'search' ? <span className="h-2 w-2 rounded-full bg-status-present animate-pulse motion-reduce:animate-none shrink-0" aria-hidden="true" /> : null}
        {capture === 'error' && <AlertTriangle size={14} className="text-status-absent shrink-0" />}
        {reviewText || <span className={capture === 'error' ? 'text-status-absent' : 'text-sage'}>{status}</span>}
      </p>
      {slowDevice && listening && <p className="text-caption text-status-late">Dieses Gerät kommt kurz nicht hinterher – Wörter erscheinen etwas verzögert.</p>}
      {noAudio && listening && <p className="text-caption text-status-late">Das Mikrofon scheint nichts zu empfangen. Bitte Mikrofonberechtigung prüfen.</p>}
    </div>
  );

  const startPage = () => {
    const [from, to] = index.pageRange(page);
    begin({ kind: 'focused', from, to, label: 'Seite ' + page });
  };
  const recording = micState === 'on' || micState === 'search';
  const paused = active && micState === 'paused';
  const controls = (
    <div className="tartil-dock" data-active={active} role="group" aria-label="Rezitation" data-testid="hifz-controls">
      {active
        ? <BarButton onClick={() => setSheet('help')} disabled={!tracking} label="Hilfe" icon={Lightbulb} />
        : <BarButton onClick={() => setRangeSheet(true)} label="Gezielt" icon={Target} />}
      {active && <BarButton onClick={toggleDisplay} pressed={display === 'visible'} label={display === 'hidden' ? 'Text zeigen' : 'Text verbergen'}
            caption="Text" icon={display === 'hidden' ? Eye : EyeOff} title="Text versteckt / sichtbar (Taste V)" testid="eye-toggle" />}
      <button
        type="button" onClick={onMic}
        disabled={!index || !consent || !supported || micBusy}
        data-testid="mic-button"
        aria-label={recording ? 'Mikrofon pausieren' : paused ? 'Rezitation fortsetzen' : 'Mikrofon starten'}
        className="tartil-primary"
      >
        {micBusy ? <Loader2 size={24} className="animate-spin motion-reduce:animate-none" />
          : recording ? <Pause size={23} fill="currentColor" />
          : paused ? <Play size={23} fill="currentColor" className="ml-0.5" />
          : <Mic size={25} />}
      </button>
      {active
        ? <>
          <BarButton onClick={() => setShowPages(v => !v)} pressed={showPages} label="Seite" icon={BookOpenText} />
          <BarButton onClick={finish} disabled={capture === 'finishing'} label="Beenden" icon={Square} />
        </>
        : <BarButton onClick={() => setSheet('history')} label="Verlauf" icon={History} />}
    </div>
  );

  return (
    <div className="space-y-4">
      <section data-dbz-recording={active || undefined} className="max-w-xl mx-auto" aria-label="Tartil">
        <div className="flex items-center justify-between">
          <button onClick={() => setSheet('history')} className="flex items-center gap-2 min-h-11 text-footnote text-sage"><History size={17} /> Verlauf</button>
          <button onClick={() => setSheet('about')} className="flex items-center gap-1.5 min-h-11 text-footnote text-sage" aria-label="Über Tartil">Über Tartil <Info size={16} /></button>
        </div>
        {!consent && <div className="mt-4"><Notice>Für die Spracherkennung fehlt noch deine Einwilligung (Konto → Datenschutz).</Notice></div>}
        {!supported && <div className="mt-4"><Notice>Die Spracherkennung läuft in diesem Browser nicht. Bitte Safari oder Chrome aktualisieren.</Notice></div>}
        {indexError && <div className="mt-4"><Notice>{indexError}</Notice></div>}

        <button type="button" className="tartil-start w-full py-4 text-center disabled:opacity-50" onClick={() => begin({ kind: 'free' })} disabled={!index || !consent || !supported} data-testid="start-free">
          <span className="flex items-center justify-center gap-5 mb-6" aria-hidden="true">
            <Wave />
            <span className="tartil-mic"><Mic size={38} strokeWidth={1.7} /></span>
            <Wave mirrored />
          </span>
          <span className="block text-title2 font-semibold tracking-tight text-ivory">Frei rezitieren</span>
          <span className="block mt-1 text-subhead text-sage-muted">Tippe aufs Mikrofon und beginne mit einer Ayah.</span>
        </button>
        <div role="status" className="text-center text-footnote text-mint-light mb-4">
          {ready ? 'Bereit · Deine Stimme bleibt auf dem Gerät' : preparing ? (progress?.total && !progress.phase ? 'Modell laden · ' + Math.round(100 * progress.loaded / progress.total) + ' %' : 'Tippen und loslesen') : consent && supported &&
            <button className="inline-flex items-center gap-2 min-h-11 font-medium" onClick={prepare}><Download size={16} />{prepFailed ? 'Laden fehlgeschlagen · Erneut versuchen' : 'Sprachmodell vorladen · ca. 50 MB'}</button>}
        </div>
        <details className="mb-3 text-subhead text-sage">
          <summary className="cursor-pointer min-h-11 py-3 text-center">Mikrofon und Aussprache{filtered || coach?' · angepasst':''}</summary>
          <label className="flex items-center gap-3 min-h-11">
            <input type="checkbox" className="h-5 w-5" checked={coach} onChange={e=>{
              const on=e.target.checked;
              setCoach(on);
              try {localStorage.setItem(coachKey,on?'1':'0');} catch { /* nur bis zum Schließen */ }
            }}/>
            Aussprachehinweise beim freien und gezielten Üben
          </label>
          <p className="text-caption ml-8 mb-2">Experimentelle Hinweise zu Vokalen und Tadschwīd nach der Übung. Im Selbsttest automatisch aktiv, wenn das Lautmodell verfügbar ist.</p>
        <label className="flex items-center gap-3 min-h-11 mb-2 text-subhead text-sage">
          <input type="checkbox" className="h-5 w-5" checked={filtered} onChange={e=>{
            const on=e.target.checked;
            setFiltered(on);
            try {localStorage.setItem(filterKey,on?'1':'0');} catch { /* nur bis zum Schließen */ }
          }}/>
          Mikrofonfilter für laute Räume
        </label>
        {filtered && <p className="text-center text-caption mb-3 text-sage">Dämpft tiefes Rumpeln. Der Echofilter hängt vom Gerät ab. Bei fehlenden Lauten ausschalten.</p>}
        </details>
        {ready && speech.hasVerifier === false && <p className="text-center text-caption text-sage-muted mb-3">Wortvergleich aktiv · Zusätzliche Lautprüfung derzeit nicht verfügbar</p>}
        <div className="rounded-3xl border border-line/70 bg-card px-4 divide-y divide-line/70">
          {[
            [Award, 'Training', 'Lernplan, Selbsttest und Fortschritt', () => setSheet('training')],
            [Target, 'Gezielt üben', 'Sure, Ayat, Seiten oder Juzʾ wählen', () => setRangeSheet(true)],
            [BookOpenText, 'Mutaschābihāt', 'Ähnliche Ayat · Juzʾ 29 und 30', () => setSheet('similar')],
            [Mic, 'Seite ' + page + ' üben', 'Direkt ab dem ersten Wort', startPage],
            [BookOpen, 'Seite ansehen', 'Muṣḥaf ohne Mikrofon öffnen', () => setOpen(true)],
          ].map(([Icon, title, detail, action]) => (
            <button key={title} className="w-full flex items-center text-left gap-4 py-4 disabled:opacity-50" disabled={!index || (Icon !== BookOpen && Icon !== BookOpenText && (!consent || !supported))} onClick={action}>
              <Icon size={22} strokeWidth={1.7} className="shrink-0 text-mint-light" />
              <span className="flex-1"><span className="block text-body font-medium text-ivory">{title}</span><span className="block text-footnote text-sage-muted">{detail}</span></span>
              <ChevronRight className="text-sage-muted" size={17} />
            </button>
          ))}
        </div>
        <p className="mt-4 text-center text-caption text-sage-muted">KI-Übungshilfe von DBZ · Keine Tadschwīd-Bewertung</p>
      </section>
      {sheet === 'training' && index && (
        <Sheet title="Training" onClose={()=>{setClips(false); setSheet(null);}}>
          <TartilTraining index={index} owner={user.id} surahName={surahName} begin={consent && supported ? begin : null}
            clips={clips} setClips={setClips} previous={previous} />
        </Sheet>
      )}
      {sheet === 'similar' && index && (
        <Sheet title="Mutaschābihāt" onClose={() => setSheet(null)}>
          <SimilarAyat index={index} surahName={surahName} begin={consent && supported ? begin : null} />
        </Sheet>
      )}
      {sheet === 'about' && (
        <Sheet title="Über Tartil" onClose={() => setSheet(null)}>
          <div className="space-y-3 text-sage text-subhead">
            <p><strong>Entwickelt von Sahdjad Mahamadou für DBZ</strong></p>
            <p>Die Übungsfunktionen orientieren sich an Tarteel. Tartil ist ein unabhängiges DBZ-Projekt und nutzt die lokale Spracherkennung von Tilawa.</p>
            <p>Beide Modelle und die Lautreferenz benötigen einmalig rund 36 MB, dazu kommen etwa 14 MB für die lokale Verarbeitung. Wir empfehlen WLAN. <a className="underline" href="/ort/quellen.txt" target="_blank" rel="noreferrer">Quellen und Lizenzen</a></p>
            <p>Wörter erscheinen nach dem erkannten Wortende. Du kannst innerhalb der Ayah zurückgehen und wiederholen. Bei „Noch einmal“ oder „Wortende wiederholen“ bleibt das Mikrofon an. Eine rote Linie zeigt, wo die App eine Abweichung vermutet. Wiederhole die Stelle, um dich zu korrigieren. Liest du weiter, markiert die App bestätigte Wortfehler rot.</p>
            <p>„Laut prüfen“ weist auf mögliche Verwechslungen einzelner Konsonanten hin. Gepunktete Wörter sind unsicher. Beim Weiterlesen bleibt der Text an solchen Stellen sichtbar. Ein ungeprüftes Wort zählt dabei nicht als richtig.</p>
            <p>Im Selbsttest können nach dem Beenden experimentelle Lauthinweise erscheinen. Sie bleiben auf dem Gerät. Die KI verfolgt die Wortfolge. Sie kann Harakāt, Aussprache und Tadschwīd nicht zuverlässig beurteilen.</p>
            <p>Deine Stimme bleibt auf dem Gerät. Deine Lehrkräfte können die gespeicherten Übungsstatistiken sehen.</p>
          </div>
        </Sheet>
      )}

      {open && (
        <MushafShell
          onClose={closeReader}
          closeLabel="Schließen"
          onEscape={() => { if (!showReturn) return false; backToRecitation(); return true; }}
          page={page}
          onPageChange={onPageChange}
          index={index}
          surahs={surahs}
          renderWord={renderWord}
          version={version}
          focusG={following ? current : null}
          chrome={chrome}
          onChromeChange={visible => { setChrome(visible); if (!visible) setShowPages(false); }}
          floatingControls={active}
          showPageSlider={!active || showPages}
          status={chrome ? statusBlock : null}
          bottom={controls}
          overlay={(
            <>
              {showReturn && (
                <div className="absolute inset-x-0 z-[3] flex justify-center pointer-events-none" style={{ top: 'calc(env(safe-area-inset-top) + 4.25rem)' }}>
                  <button onClick={backToRecitation} className="pointer-events-auto inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-mint text-onaccent px-4 py-2 text-footnote font-semibold shadow-float">
                    <Undo2 size={15} /> Zurück zur Rezitation · Seite {trackPage}
                  </button>
                </div>
              )}
              {peek && active && (
                <div className="absolute inset-x-0 z-[3] flex justify-center" style={{ bottom: 'calc(env(safe-area-inset-bottom) + 9.5rem)' }}>
                  <button onClick={togglePeek} className="rounded-full bg-elevated border border-line px-4 py-2 text-footnote text-ivory shadow-float inline-flex items-center gap-1.5">
                    <EyeOff size={15} /> Wieder verbergen
                  </button>
                </div>
              )}
              {!chrome && reviewText && (
                <div className="absolute inset-x-3 z-[3] flex justify-center pointer-events-none" style={{ bottom: 'calc(env(safe-area-inset-bottom) + .75rem)' }}>
                  <p role="status" aria-live="polite" className="rounded-full bg-elevated px-4 py-2 text-center text-footnote font-semibold shadow-float">{reviewText}</p>
                </div>
              )}
              {!chrome && (micState === 'on' || micState === 'search') && (
                <span className="absolute z-[3] right-3 h-2.5 w-2.5 rounded-full bg-status-present animate-pulse motion-reduce:animate-none" style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }} aria-label="Mikrofon an" />
              )}
            </>
          )}
        />
      )}

      {sheet === 'help' && tracker && (
        <Sheet title="Hilfe" onClose={() => setSheet(null)}>
          <div className="grid gap-2">
            <Button variant="outline" onClick={() => help('word')}>Nächstes Wort zeigen</Button>
            <Button variant="outline" onClick={() => help('ayah')}>Ganze Ayah zeigen</Button>
            {display === 'hidden' && <Button variant="outline" onClick={togglePeek}>{peek ? 'Wieder verbergen' : 'Seite kurz zeigen'}</Button>}
            {tracker.scope.kind === 'free' && <Button variant="ghost" onClick={() => help('search')}><Search size={16} /> Stelle neu suchen</Button>}
          </div>
          <p className="text-caption text-sage-muted mt-3">Hilfen decken auf, zählen aber nicht als auswendig rezitiert.</p>
        </Sheet>
      )}
      {sheet === 'summary' && tracker && (
        <Sheet title="Übung beendet" onClose={() => {clearClips(); setSheet(null);}}>
          <div className="space-y-3">
            <div className="text-caption text-sage-muted text-right pt-1">
              {saveState === 'saving' ? 'Wird gespeichert …' : saveState === 'saved' ? 'Gespeichert' : saveState === 'queued' ? 'Auf diesem Gerät gesichert · Synchronisierung ausstehend' : saveState === 'error' ? 'Nicht gespeichert (offline?)' : ''}
            </div>
            {timing.current.timeout && <p role="alert" className="text-status-late">{ERROR_TEXT.timeout}</p>}
            {tracker.phase === 'searching' && <p className="text-footnote text-sage">Für die freie Suche waren zu wenige eindeutige Wörter erkennbar. Wähle für kurze Ayat „Gezielt üben“.</p>}
            <SummaryStats counts={tracker.counts()} summary={tracker.summary()} meta={metaRef.current} surahName={surahName} />
            <WordComparison tracker={tracker} />
            <SoundReview tracker={tracker} clips={speech.clipBuffer} />
            {speech.practice && speech.hasVerifier === false && <p className="text-footnote text-sage">Zusätzliche Lautprüfung war nicht verfügbar.</p>}
            {tracker.scope.test && <NextPractice tracker={tracker} saving={saveState==='saving'} begin={begin} onTraining={()=>{closeSession(); setOpen(false); setSheet('training');}}/>}
            <ReviewActions list={[tracker.summary()]} index={index} surahName={surahName} onReview={begin} summary />
            {tracker.current != null && <TajweedPractice key={index.verseKey(tracker.current)}
              index={index} surah={index.surah[tracker.current]} ayah={index.ayah[tracker.current]} />}
            {timing.current.listening != null && <details className="text-footnote text-sage">
              <summary className="cursor-pointer py-2">Geschwindigkeit auf diesem Gerät</summary>
              <p>{speech.hasVerifier ? 'Wortvergleich und zusätzliche Lautprüfung aktiv' : 'Wortvergleich ohne zusätzliche Lautprüfung'}</p>
              <p>Start bis Mikrofon bereit · {Math.round(timing.current.listening - timing.current.start)} ms</p>
              {timing.current.first != null && <p>Zuordnung ab Mikrofonstart · {timing.current.first} ms (inkl. Sprechpausen)</p>}
              {timing.current.signal != null && timing.current.first != null && <p>Erstes Signal bis Zuordnung · {Math.max(0, Math.round(timing.current.first + timing.current.listening - timing.current.signal))} ms</p>}
              {timing.current.audio > 0 && <>
                <p>Rechenzeit pro Sekunde Ton · {Math.round(timing.current.total / timing.current.audio)} ms</p>
                <p>Größter Rückstand · {Math.round(timing.current.maxBacklog * 1000)} ms</p>
              </>}
              <p className="mt-1 text-sage-muted">Diese Messwerte bleiben auf deinem Gerät.</p>
            </details>}
            <p className="text-caption text-sage-muted">Deine Lehrkraft sieht die Übungsstatistik. Aussprachehinweise und Wortvergleich bleiben auf deinem Gerät.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant={tracker.issues.size || tracker.approximate.size ? 'outline' : undefined} onClick={() => begin(tracker.scope)}><Mic size={16} /> Neue Übung</Button>
              <Button variant="outline" onClick={closeSession}>Schließen</Button>
              {['queued','error'].includes(saveState) && <Button variant="ghost" onClick={() => save()}>Erneut speichern</Button>}
            </div>
          </div>
        </Sheet>
      )}
      {sheet === 'history' && (
        <Sheet title="Meine Übungen" onClose={() => setSheet(null)}>
          <HistoryList surahName={surahName} index={index} onReview={consent && supported ? begin : null} />
        </Sheet>
      )}
      {rangeSheet && index && (
        <Sheet title="Gezielt üben" onClose={() => setRangeSheet(false)}>
          <RangePicker index={index} surahs={surahs} page={page} onStart={(scope) => begin(scope)} />
        </Sheet>
      )}
    </div>
  );
}

function Notice({ children }) {
  return (
    <div className="rounded-xl border border-status-late/40 bg-status-late/10 p-3 text-footnote text-status-late flex items-start gap-2 mb-3">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" /> <span>{children}</span>
    </div>
  );
}

function BarButton({ onClick, label, caption, icon: Icon, pressed, disabled, title, testid }) {
  return (
    <button onClick={onClick} disabled={disabled} aria-pressed={pressed} title={title || label} data-testid={testid}
      type="button" aria-label={label} className="tartil-action">
      <Icon size={21} strokeWidth={1.8} aria-hidden="true" />
      <span>{caption || label}</span>
    </button>
  );
}

function WordComparison({ tracker }) {
  const words = [...tracker.issues.values()].filter(x => x.expected).sort((a,b) => a.g-b.g);
  if (!words.length) return null;
  const row = ({g, expected, candidate, kind}) => (
    <div key={g} className="py-2">
      <p className="text-footnote font-semibold">{tracker.index.surah[g]}:{tracker.index.ayah[g]} · Wort {tracker.index.id(g).split(':')[2]}</p>
      <dl className="grid grid-cols-2 gap-3 mt-2 text-center">
        <div>
          <dt className="text-caption text-sage">Erwartet</dt>
          <dd className="text-2xl leading-loose text-brand"><bdi lang="ar" dir="rtl">{expected}</bdi></dd>
        </div>
        <div className="border-l border-line">
          <dt className="text-caption text-sage">Mögliche Lesung</dt>
          {candidate ? <dd className="text-2xl leading-loose text-status-late"><bdi lang="ar" dir="rtl">{candidate}</bdi></dd>
            : <dd className="text-subhead text-sage py-3">{kind === 'omitted_word' ? 'Ausgelassen' : 'Nicht eindeutig'}</dd>}
        </div>
      </dl>
    </div>
  );
  return (
    <section className="border-y border-line py-3">
      <h3 className="font-semibold">Wortvergleich</h3>
      {row(words[0])}
      {words.length > 1 && <details>
        <summary className="py-3 text-subhead font-medium cursor-pointer">Weitere Stellen ({words.length-1})</summary>
        {words.slice(1).map(row)}
      </details>}
      <p className="text-caption text-sage">Die Erkennung kann sich irren. Der Vergleich bleibt nur für diese Übung sichtbar.</p>
    </section>
  );
}

function SummaryStats({ counts, summary, meta, surahName }) {
  const rows = [
    ['Auswendig erkannt', counts.memory],
    ['Mitgelesen', counts.read],
    ['Nach Hilfe', counts.assisted],
    ['Anders oder nicht erkannt', counts.missed],
  ];
  return (
    <div className="space-y-2">
      <p className="text-subhead text-sage flex flex-wrap gap-x-2">
        <span>{fmtRange(summary.from, summary.to, surahName) || 'Keine Stelle erkannt.'}</span>
        {meta && <span className="text-sage-muted">{fmtDuration(meta.activeSec)}</span>}
      </p>
      <dl className="divide-y divide-line/70 text-subhead">
        {rows.map(([label, count]) => (
          <div key={label} className="flex items-center justify-between gap-3 py-2">
            <dt className="text-sage">{label}</dt>
            <dd className="font-semibold tabular-nums text-ivory">{count}</dd>
          </div>
        ))}
      </dl>
      {(summary.hints + summary.ayahHints + summary.peeks) > 0 && (
        <p className="text-caption text-sage-muted">{`Hilfen: ${summary.hints}× Wort, ${summary.ayahHints}× Ayah, ${summary.peeks}× Seite gezeigt`}</p>
      )}
    </div>
  );
}

// ---- Gezielt üben: Sure/Ayat, Seiten oder Juzʼ ------------------------------
function RangePicker({ index, surahs, page, onStart }) {
  const [kind, setKind] = useState('surah');
  const firstSurah = index.surah[index.pageRange(page)[0]];
  const [surah, setSurah] = useState(firstSurah);
  const ayat = index.surahAyat[surah - 1];
  const [a1, setA1] = useState(1);
  const [a2, setA2] = useState(ayat);
  useEffect(() => { setA1(1); setA2(index.surahAyat[surah - 1]); }, [surah, index]);
  const [p1, setP1] = useState(page);
  const [p2, setP2] = useState(page);
  const [juz, setJuz] = useState(1);
  const name = (n) => surahs?.find((s) => s.n === n)?.name || `Sure ${n}`;

  const start = () => {
    let from, to, label;
    if (kind === 'surah') {
      const x = Math.max(1, Math.min(ayat, Number(a1) || 1));
      const y = Math.max(x, Math.min(ayat, Number(a2) || ayat));
      [from, to] = index.ayahRange(surah, x, y);
      label = x === 1 && y === ayat ? name(surah) : `${name(surah)} ${x}–${y}`;
    } else if (kind === 'pages') {
      const x = clampPage(p1); const y = Math.max(x, clampPage(p2));
      from = index.pageRange(x)[0]; to = index.pageRange(y)[1];
      label = x === y ? `Seite ${x}` : `Seiten ${x}–${y}`;
    } else {
      [from, to] = index.juzRange(Number(juz));
      label = `Juzʼ ${juz}`;
    }
    onStart({ kind: 'focused', from, to, label });
  };

  return (
    <div className="space-y-4">
      <Segmented className="w-full" options={[['surah', 'Sure'], ['pages', 'Seiten'], ['juz', 'Juzʼ']]} value={kind} onChange={setKind} />
      {kind === 'surah' && (
        <div className="space-y-3">
          <select className="input" value={surah} onChange={(e) => setSurah(Number(e.target.value))} aria-label="Sure">
            {(surahs || []).map((s) => <option key={s.n} value={s.n}>{s.n}. {s.name}</option>)}
          </select>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="text-footnote text-sage">Ayah von</span>
              <input className="input mt-1" inputMode="numeric" value={a1} onChange={(e) => setA1(e.target.value)} /></label>
            <label className="block"><span className="text-footnote text-sage">bis (max. {ayat})</span>
              <input className="input mt-1" inputMode="numeric" value={a2} onChange={(e) => setA2(e.target.value)} /></label>
          </div>
        </div>
      )}
      {kind === 'pages' && (
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="text-footnote text-sage">Seite von</span>
            <input className="input mt-1" inputMode="numeric" value={p1} onChange={(e) => setP1(e.target.value)} /></label>
          <label className="block"><span className="text-footnote text-sage">bis</span>
            <input className="input mt-1" inputMode="numeric" value={p2} onChange={(e) => setP2(e.target.value)} /></label>
        </div>
      )}
      {kind === 'juz' && (
        <select className="input" value={juz} onChange={(e) => setJuz(Number(e.target.value))} aria-label="Juzʼ">
          {Array.from({ length: 30 }, (_, i) => <option key={i + 1} value={i + 1}>Juzʼ {i + 1}</option>)}
        </select>
      )}
      <Button className="w-full" onClick={start}><Mic size={16} /> Starten</Button>
      <p className="text-caption text-sage-muted">Ohne Auswahl einfach das Mikrofon antippen: dann findet die App die Stelle im ganzen Qur'an selbst.</p>
    </div>
  );
}

function ReviewActions({ list, index, surahName, onReview, summary = false }) {
  const review = index && onReview ? reviewAyat(list,index) : [];
  if (!review.length) {
    const s = list[0];
    if (summary && index && isCleanReview(s,index)) {
      return <p className="text-mint-light text-footnote">Die ganze Ayah wurde auswendig erkannt.</p>;
    }
    return null;
  }
  const quick = summary && review.length === 1;
  return <section aria-label="Zum Wiederholen" className={summary ? '' : 'mb-5'}>
    {!quick && <h3 className="text-body font-semibold">{summary ? 'Fehler wiederholen' : 'Zum Wiederholen'}</h3>}
    {!summary && <p className="text-caption text-sage-muted">Je Wort und Übung einmal gezählt. Tippe auf eine Ayah, um sie verdeckt zu wiederholen.</p>}
    <div className="divide-y divide-line">
      {review.map(({key,surah,ayah,words,frequency}) => {
        const label = surahName(surah)+' · Ayah '+ayah;
        const repeat = () => {
          const [from,to] = index.ayahRange(surah,ayah,ayah);
          onReview({kind:'focused',from,to,label,reviewWords:words});
        };
        const hint = words.map(word => {
          const {deviations,uncertain} = frequency.get(word);
          const id = key+':'+word;
          const kind = list[0].wordIssues?.find(x=>x.word===id)?.kind;
          const known = kind || list[0].missedWords?.includes(id);
          return <span key={word} className={summary ? known ? 'text-status-absent' : 'text-status-late' : 'text-sage'}>
            {summary && (issueLabels[kind] || (known ? 'Wiederholen' : 'Unsicher'))}{summary && ' · '}Wort {word}
            {!summary && deviations > 0 && <span className="text-status-absent"> · {deviations}× Abweichung</span>}
            {!summary && uncertain > 0 && <span> · {uncertain}× unsicher</span>}
          </span>;
        });
        if (quick) return <div key={key} className="space-y-3">
          <div className="text-footnote flex flex-wrap gap-x-3 gap-y-1">
            {list[0].from !== list[0].to && <span>{label}</span>}{hint}
          </div>
          <Button className="w-full" onClick={repeat}><Undo2 size={17} />{list[0].wordIssues?.length || list[0].missedWords?.length ? 'Fehler wiederholen' : 'Ayah wiederholen'}</Button>
        </div>;
        return <button key={key} type="button" className="w-full flex items-center gap-3 text-left min-h-12 py-3" onClick={repeat}>
          <Undo2 size={18} className="text-mint-light shrink-0" />
          <span className="flex-1"><span className="text-subhead font-medium text-ivory">{label}</span>
            <span className="flex flex-wrap gap-x-3 text-footnote mt-0.5">{hint}</span>
          </span>
          <ChevronRight className="text-sage-muted shrink-0" size={17} />
        </button>;
      })}
    </div>
  </section>;
}

function HistoryList({ surahName, index, onReview }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { api.get('/recitation-sessions?limit=200').then((d) => setList(d.sessions)).catch((e) => setError(e.message)); }, []);
  if (error) return <p className="text-footnote text-status-absent">{error}</p>;
  if (!list) return <Spinner label="" />;
  if (!list.length) return <p className="text-footnote text-sage-muted">Noch keine Übungen gespeichert.</p>;
  return <>
    <ReviewActions list={list} surahName={surahName} index={index} onReview={onReview} />
    <RecitationSessionList sessions={list.slice(0,30)} surahName={surahName} />
  </>;
}

function Wave({ mirrored }) {
  return (
    <span className="tartil-wave" style={{ transform: mirrored ? 'scaleX(-1)' : undefined }}>
      {[4,8,14,7,18,29,17,9,24,44,31,16,27,56,70,43,22,36,19,8].map((height, i) =>
        <span key={i} style={{ height, opacity: (i + 3) / 24 }} />)}
    </span>
  );
}
