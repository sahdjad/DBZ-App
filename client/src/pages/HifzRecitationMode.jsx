import { reviewAyat } from '../lib/recitation/review.js';
import { sendSession } from '../lib/recitation/outbox.js';
// „Auswendig rezitieren" – KI-Rezitation auf der echten Mushaf-Seite, im
// selben Vollbild-Leser wie „Lesen" (components/mushaf/MushafShell.jsx).
//
// Zwei Anzeigen, EINE Sitzung (lib/recitation/tracker.js):
//  - Text versteckt: noch nicht rezitierte Wörter sind verdeckt (die Wort-
//    breite bleibt, die Seite springt nicht) und erscheinen, sobald die
//    Erkennung sie bestätigt.
//  - Text sichtbar: die ganze Seite bleibt lesbar, die App folgt der
//    Rezitation (dezente Markierung des aktuellen Wortes).
// Das Augen-Symbol wechselt jederzeit -- ohne das Mikrofon neu zu starten,
// ohne Stand/Position zu verlieren und ohne Ladebildschirm.
//
// Zwei Übungsumfänge: frei (einfach anfangen, die App findet die Stelle im
// ganzen Qur'an -- locator.js) oder gezielt (Sure/Ayat, Seiten, Juzʼ).
// Die Sitzung läuft über Seiten- und Surengrenzen weiter; die Seite blättert
// (bzw. scrollt) mit. Wer selbst blättert, kann jederzeit „Zurück zur Rezitation".
//
// Spracherkennung: NVIDIA FastConformer (Qur'an-Feinabstimmung) direkt auf dem
// Gerät (lib/asr/). Audio verlässt das Gerät nie. KEIN simulierter
// Fortschritt. Gespeichert wird nur die Übungsstatistik (Server, sichtbar für
// die Person und die Lehrkräfte ihrer Klasse) -- keine Bewertung.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic, Pause, Play, BookOpenText, Eye, EyeOff, Lightbulb, Target, History, Square, AlertTriangle, X, Undo2, Search, Loader2, BookOpen, ChevronRight, Info, Download,
} from 'lucide-react';
import { Button, Segmented, Spinner } from '../components/ui.jsx';
import MushafShell, { Sheet } from '../components/mushaf/MushafShell.jsx';
import { api } from '../lib/api.js';
import { NvidiaSpeech } from '../lib/asr/nvidiaSpeech.js';
import { useAuth } from '../lib/AuthContext.jsx';
import { clampPage, lastPage, rememberPage, prefetchPage } from '../lib/mushafPages.js';
import { loadQuranIndex } from '../lib/recitation/quranIndex.js';
import { RecitationTracker, KIND } from '../lib/recitation/tracker.js';
import { RecitationSessionList, fmtDuration, fmtRange } from '../components/RecitationSessions.jsx';

const DISPLAY_KEY = 'dbz-hifz-display';
const fmtMb = (b) => `${(b / 1048576).toFixed(0)} MB`;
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
    (async () => {
      try {
        const c = await caches.open('dbz-asr-v1');
        if (alive) setCached(Boolean(await c.match('/api/asr/model')));
      } catch { /* kein Cache-Zugriff */ }
    })();
    return () => { alive = false; };
  }, []);
  return cached;
}

export default function HifzRecitationMode({ surahs }) {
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
  const [interim, setInterim] = useState('');
  const previewRef = useRef({ cursor: null, n: 0 });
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
    onSegment: (seg) => {
      heardRef.current = true; setNoAudio(false);
      const tr = trackerRef.current;
      if (!tr || seg.session !== metaRef.current?.id) return;
      noteFirstText();
      const before = previewRef.current;
      tr.setReading(seg.reading ?? readingNow);
      tr.accept(seg);
      tr.setReading(readingNow);
      // Diagnose (nur wenn ein Test/Entwickler es ausdrücklich einschaltet): erkannte Segmente mitschreiben.
      if (Array.isArray(globalThis.__dbzAsrLog)) globalThis.__dbzAsrLog.push({ text: seg.text, phase: tr.phase, cursor: tr.cursor, mismatch: tr.mismatch });
      // Schon vorab Aufgedecktes bleibt stehen (kein Flackern), bis das nächste
      // Zwischenergebnis die Vorschau neu setzt.
      const shown = before.cursor != null ? before.cursor + before.n : 0;
      previewRef.current = { cursor: tr.cursor, n: tr.mismatch || tr.cursor == null ? 0 : Math.max(0, shown - tr.cursor) };
      if (tr.phase === 'complete') finish();
      rerender();
    },
    onInterim: (text) => {
      if (text) { noteFirstText(); heardRef.current = true; setNoAudio(false); }
      setInterim(text);
      const tr = trackerRef.current;
      if (!tr) return;
      const prev = previewRef.current;
      const n = tr.mismatch ? 0 : tr.preview(text);
      previewRef.current = { cursor: tr.cursor, n: prev.cursor === tr.cursor && !tr.mismatch ? Math.max(prev.n, n) : n };
    },
    onState: (state, err) => {
      if (state === 'listening') {
        timing.current.listening ??= performance.now();
        setReady(true);
      }
      if (state === 'error') {
        setReady(speechRef.current?.ready || false);
        if (err === 'timeout') timing.current.timeout = true;
        if (err === 'interrupted') speechRef.current.stop().then(() => save(true));
      }
      setCapture(state); setCaptureError(err || null);
      if (state !== 'listening') { setInterim(''); previewRef.current = { cursor: trackerRef.current?.cursor ?? null, n: 0 }; }
    },
    onProgress: (p) => setProgress(p),
    onPerf: (p) => {
      const t = timing.current;
      t.total = (t.total || 0) + p.rtf * p.windowSec * 1000;
      t.samples = (t.samples || 0) + 1;
      if (p.windowSec >= 2) setSlowDevice(p.rtf > 1.1); },
  };
  const speechRef = useRef(null);
  if (!speechRef.current) {
    speechRef.current = new NvidiaSpeech({
      onSegment: (x) => handlersRef.current.onSegment(x),
      onState: (a, b) => handlersRef.current.onState(a, b),
      onInterim: (x) => handlersRef.current.onInterim(x),
      onProgress: (x) => handlersRef.current.onProgress(x),
      onPerf: (x) => handlersRef.current.onPerf(x),
    });
  }
  const speech = speechRef.current;
  speech.reading = readingNow;
  const supported = speech.supported;
  const [prepFailed, setPrepFailed] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [ready, setReady] = useState(false);
  const prepare = useCallback(() => {
    setPrepFailed(false);
    setPreparing(true);
    speech.preload().then(() => setReady(true)).catch(() => { setReady(false); setPrepFailed(true); }).finally(() => setPreparing(false));
  }, [speech]);
  useEffect(() => {
    if (modelCached && supported && consent) prepare();
  }, [modelCached, supported, consent, prepare]);
  const listening = capture === 'listening';
  const micBusy = capture === 'finishing' || capture === 'loading' || capture === 'requesting';

  // Übungszeit mitzählen (nur während das Mikrofon wirklich zuhört).
  const readingRef = useRef(readingNow);
  readingRef.current = readingNow;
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
      save(true);
      speech.stop().then(() => { save(true); speech.dispose(); });
    };
  }, [speech, save]);

  const resetPreview = () => { previewRef.current = { cursor: trackerRef.current?.cursor ?? null, n: 0 }; };

  const begin = (scope) => {
    setShowPages(false);
    setRangeSheet(false);
    if (!index || !consent || !supported) return;
    setOpen(true);
    if (!globalThis.isSecureContext) { setCapture('error'); setCaptureError('Bitte HTTPS oder localhost verwenden.'); return; }
    if (trackerRef.current && metaRef.current) save();
    timing.current = { start: performance.now() };
    setSlowDevice(false);
    const tr = new RecitationTracker(index, { scope, reading: readingNow });
    trackerRef.current = tr;
    metaRef.current = { id: newSessionId(), startedAt: new Date().toISOString(), activeSec: 0, hiddenSec: 0, visibleSec: 0 };
    setEnded(false); setSaveState('idle'); setFollowing(true); setPeek(false); setSheet(null);
    resetPreview();
    if (tr.phase === 'tracking') setPage(index.pageOf(tr.cursor));
    speech.start(metaRef.current.id);
    rerender();
  };
  const resume = () => { if (trackerRef.current && !ended) { setCaptureError(null); speech.start(metaRef.current.id); } };
  const pause = (background = false) => {
    const current = metaRef.current;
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
  const closeSession = () => { speech.stop(); trackerRef.current = null; metaRef.current = null; setEnded(false); setCapture('idle'); setPeek(false); setSheet(null); rerender(); };
  const closeReader = async () => {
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
    else if (what === 'dismiss') tr.dismissMismatch();
    else if (what === 'search') { tr.searchAgain(); resetPreview(); }
    setSheet(null);
    rerender();
  };
  const choose = (i) => { trackerRef.current?.choose(i); setFollowing(true); resetPreview(); rerender(); };

  // ---- Seite folgt der Rezitation -----------------------------------------
  const active = !!tracker && !ended;
  const provisional = listening && tracker?.phase === 'searching' ? tracker.provisional(interim) : null;
  const trackPage = provisional ? index.pageOf(provisional.end - 1) : tracker && index && tracker.phase === 'tracking' && tracker.cursor != null ? index.pageOf(Math.min(tracker.cursor, index.total - 1)) : null;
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
  const pv = previewRef.current;
  const previewN = listening && tracking && pv.cursor === tracker.cursor ? pv.n : 0;
  const current = tracking ? tracker.cursor + previewN : null;
  const hideMode = !!tracker && display === 'hidden' && !peek && !ended;
  const range = tracker?.range;
  const renderWord = (w) => {
    const g = w.g;
    if (!tracker) return {};
    if (w.e && hideMode && w.v) {
      // Das Endzeichen erscheint zusammen mit dem letzten Wort der Ayah.
      const [s, a] = w.v.split(':').map(Number);
      const last = index.ayahRange(s, a, a)[1] - 1;
      if (last >= range[0] && last < range[1] && !tracker.marks.has(last) && !tracker.hints.has(last)) {
        return { className: 'mushaf-word-hidden', hidden: true };
      }
    }
    if (g == null) return {};
    // 37:130 „إِلْ يَاسِينَ": ein Wort auf der Seite, zwei im Index (g … gEnd).
    const kind = tracker.marks.get(g) ?? (w.gEnd != null ? tracker.marks.get(w.gEnd) : undefined);
    if (g < range[0] || g >= range[1]) return { className: 'opacity-40' };
    const previewMatch = provisional && g >= provisional.start && g < provisional.end;
    const known = previewMatch || !!kind || tracker.hints.has(g) || (tracking && g >= tracker.cursor && g < tracker.cursor + previewN);
    const cls = [];
    const hidden = hideMode && !known;
    if (previewMatch) cls.push('opacity-60');
    if (hidden) cls.push('mushaf-word-hidden');
    if (tracker.approximate.has(g) || tracker.approximate.has(w.gEnd)) cls.push('underline decoration-dotted decoration-status-late underline-offset-4');
    if (kind === KIND.MISSED) cls.push('mushaf-word-missed');
    else if (!hideMode && kind === KIND.ASSISTED) cls.push('text-sage-muted');
    if (tracker.mismatch?.suspected && tracker.mismatch.g === g) cls.push('ring-1 ring-status-absent/60 rounded');
    if ((g === current || (w.gEnd != null && current > g && current <= w.gEnd)) && !ended && !hideMode) cls.push('is-recite-current');
    return { className: cls.join(' '), hidden };
  };
  const version = `${provisional?.start}|${provisional?.end}|${tracker?.version ?? 'x'}|${display}|${peek}|${previewN}|${ended}|${current}|${!!tracker}`;

  // ---- Statuszeile -----------------------------------------------------------
  const cur = tracking && index ? Math.min(tracker.cursor, index.total - 1) : null;
  const where = cur != null ? `${surahName(index.surah[cur])}, Ayah ${index.ayah[cur]}` : null;
  const review = active ? Array.from(tracker.gaps.size ? tracker.gaps : tracker.approximate).slice(-2) : [];
  const reviewLabel = review.map((g,i) => {
    if (i && index.ayahNo[g] === index.ayahNo[review[i-1]]) return ' und ' + index.pos[g];
    return (i ? ' · ' : '') + surahName(index.surah[g]) + ', Ayah ' + index.ayah[g] + ', Wort ' + index.pos[g];
  }).join('');
  let status;
  if (!tracker) status = index ? 'Mikrofon antippen und einfach losrezitieren – die App findet die Stelle selbst.' : 'Qur\'an-Index wird geladen …';
  else if (ended) status = 'Übung beendet.';
  else if (capture === 'finishing') status = 'Letzte Wörter werden ausgewertet …';
  else if (capture === 'loading') status = progress?.phase === 'init' || !progress?.total ? 'Spracherkennung wird vorbereitet …' : `Spracherkennung wird einmalig geladen … ${fmtMb(progress.loaded)} / ${fmtMb(progress.total)}`;
  else if (capture === 'requesting') status = 'Warte auf Mikrofonfreigabe …';
  else if (capture === 'error') status = ERROR_TEXT[captureError] || 'Die Spracherkennung konnte nicht starten. Bitte erneut auf das Mikrofon tippen.';
  else if (capture === 'unsupported') status = 'Dieser Browser unterstützt die Spracherkennung nicht.';
  else if (capture === 'paused' || capture === 'idle') status = `Pausiert${where ? ` · ${where}` : ''}. Der Stand bleibt erhalten.`;
  else if (provisional) status = 'Vorschau · ' + surahName(index.surah[provisional.start]) + ', Ayah ' + index.ayah[provisional.start];
  else if (tracker.phase === 'searching') status = tracker.candidates.length ? 'Mehrere Stellen passen – weiter rezitieren oder unten wählen.' : 'Hört zu · sucht die Stelle …';
  else if (tracker.mismatch) status = where + ', Wort ' + index.pos[tracker.mismatch.g] + ' · ' + (tracker.mismatch.suspected ? 'Bitte wiederholen' : 'Nicht sicher erkannt');
  else status = `Hört zu · ${where}`;
  const micState = !tracker || ended ? 'off' : capture === 'listening' ? (tracker.phase === 'searching' ? 'search' : 'on') : micBusy ? 'busy' : capture === 'error' ? 'error' : 'paused';
  const showReturn = active && !following && trackPage != null && trackPage !== page;

  const candidates = tracker?.candidates.length > 0 && (
    <div className="flex flex-wrap items-center gap-1.5 pt-1">
      <span className="text-caption text-sage-muted">Welche Stelle?</span>
      {tracker.candidates.slice(0, 5).map((c, i) => (
        <button key={c.end} onClick={() => { choose(i); if (ended) save(); }} className="min-h-11 px-3 py-1 rounded-full border border-line bg-card text-footnote text-ivory hover:bg-hover">
          {surahName(index.surah[c.start])} {index.ayah[c.start]}
        </button>
      ))}
    </div>
  );
  const statusBlock = (
    <div className="space-y-1">
      <p className="flex items-center gap-2 text-footnote" role="status" aria-live="polite">
        {micState === 'on' || micState === 'search' ? <span className="h-2 w-2 rounded-full bg-status-present animate-pulse motion-reduce:animate-none shrink-0" aria-hidden="true" /> : null}
        {capture === 'error' && <AlertTriangle size={14} className="text-status-absent shrink-0" />}
        <span className={capture === 'error' ? 'text-status-absent' : 'text-sage'}>{status}</span>
      </p>
      {listening && interim && <p className="text-caption text-sage-muted truncate" aria-live="off">Gehört: <span dir="rtl" lang="ar" className="font-arabic-ui">{interim}</span></p>}
      {slowDevice && listening && <p className="text-caption text-status-late">Dieses Gerät kommt kurz nicht hinterher – Wörter erscheinen etwas verzögert.</p>}
      {noAudio && listening && <p className="text-caption text-status-late">Das Mikrofon scheint nichts zu empfangen. Bitte Mikrofonberechtigung prüfen.</p>}
      {provisional?.check != null && <p className="text-footnote text-status-late" role="status">
        Noch unsicher · {surahName(index.surah[provisional.check])}, Ayah {index.ayah[provisional.check]}, Wort {index.pos[provisional.check]}
      </p>}
      {reviewLabel && <p className={tracker.gaps.size ? 'text-footnote text-status-absent' : 'text-footnote text-status-late'} role="status">
        {tracker.gaps.size ? 'Bitte prüfen' : 'Unsicher'} · {reviewLabel}
      </p>}
      {active && candidates}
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
          <button onClick={() => setSheet('about')} className="flex items-center gap-1.5 min-h-11 text-footnote text-sage" aria-label="Über die DBZ-KI">DBZ · KI <Info size={16} /></button>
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
          {ready ? 'Bereit · Deine Stimme bleibt auf dem Gerät' : preparing ? (progress?.total && !progress.phase ? 'Modell laden · ' + Math.round(100 * progress.loaded / progress.total) + ' %' : 'Spracherkennung startet …') : consent && supported &&
            <button className="inline-flex items-center gap-2 min-h-11 font-medium" onClick={prepare}><Download size={16} />{prepFailed ? 'Laden fehlgeschlagen · Erneut versuchen' : 'Sprachmodell vorladen · 85 MB'}</button>}
        </div>
        <div className="rounded-3xl border border-line/70 bg-card px-4 divide-y divide-line/70">
          {[
            [Target, 'Gezielt üben', 'Sure, Ayat, Seiten oder Juzʾ wählen', () => setRangeSheet(true)],
            [Mic, 'Seite ' + page + ' üben', 'Direkt ab dem ersten Wort', startPage],
            [BookOpen, 'Seite ansehen', 'Muṣḥaf ohne Mikrofon öffnen', () => setOpen(true)],
          ].map(([Icon, title, detail, action]) => (
            <button key={title} className="w-full flex items-center text-left gap-4 py-4 disabled:opacity-50" disabled={!index || (Icon !== BookOpen && (!consent || !supported))} onClick={action}>
              <Icon size={22} strokeWidth={1.7} className="shrink-0 text-mint-light" />
              <span className="flex-1"><span className="block text-body font-medium text-ivory">{title}</span><span className="block text-footnote text-sage-muted">{detail}</span></span>
              <ChevronRight className="text-sage-muted" size={17} />
            </button>
          ))}
        </div>
        <p className="mt-4 text-center text-caption text-sage-muted">KI-Übungshilfe von DBZ · Keine Tadschwīd-Bewertung</p>
      </section>
      {sheet === 'about' && (
        <Sheet title="Über Tartil" onClose={() => setSheet(null)}>
          <div className="space-y-3 text-sage text-subhead">
            <p>DBZ hat die Übungsfunktion und den Wortabgleich für diese App entwickelt. Tartil ist unabhängig von der Tarteel-App.</p>
            <p>Die Spracherkennung nutzt NVIDIA FastConformer aus dem Tilawa-Projekt. Sie läuft auf deinem Gerät. Beim ersten Start werden etwa 85 MB geladen. Dafür empfehlen wir WLAN.</p>
            <p>Die KI verfolgt die Wortfolge. Sie kann Harakāt, Aussprache und Tadschwīd nicht zuverlässig beurteilen.</p>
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
          status={statusBlock}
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
            {tracker.mismatch && <Button variant="ghost" onClick={() => help('dismiss')}><X size={16} /> Markierung verwerfen (falsch erkannt)</Button>}
            {tracker.scope.kind === 'free' && <Button variant="ghost" onClick={() => help('search')}><Search size={16} /> Stelle neu suchen</Button>}
          </div>
          <p className="text-caption text-sage-muted mt-3">Hilfen decken auf, zählen aber nicht als auswendig rezitiert.</p>
        </Sheet>
      )}
      {sheet === 'summary' && tracker && (
        <Sheet title="Übung beendet" onClose={() => setSheet(null)}>
          <div className="space-y-3">
            <div className="text-caption text-sage-muted text-right pt-1">
              {saveState === 'saving' ? 'Wird gespeichert …' : saveState === 'saved' ? 'Gespeichert' : saveState === 'queued' ? 'Auf diesem Gerät gesichert · Synchronisierung ausstehend' : saveState === 'error' ? 'Nicht gespeichert (offline?)' : ''}
            </div>
            {tracker.mismatch && <p className="text-footnote text-status-late">Zuletzt nicht sicher erkannt · Sure {index.surah[tracker.mismatch.g]}, Ayah {index.ayah[tracker.mismatch.g]}, Wort {index.pos[tracker.mismatch.g]}</p>}
            {timing.current.timeout && <p role="alert" className="text-status-late">{ERROR_TEXT.timeout}</p>}
            {candidates}
            {tracker.phase === 'searching' && !candidates && <p className="text-footnote text-sage">Für die freie Suche waren zu wenige eindeutige Wörter erkennbar. Wähle für kurze Ayat „Gezielt üben“.</p>}
            {candidates ? <p className="text-footnote text-sage">Mehrere Stellen passen. Wähle die rezitierte Stelle, um die Wörter zuzuordnen.</p> : <SummaryStats counts={tracker.counts()} summary={tracker.summary()} meta={metaRef.current} surahName={surahName} />}
            {timing.current.listening != null && <details className="text-footnote text-sage">
              <summary className="cursor-pointer py-2">Geschwindigkeit auf diesem Gerät</summary>
              <p>Start bis Mikrofon bereit · {Math.round(timing.current.listening - timing.current.start)} ms</p>
              {timing.current.first != null && <p>Erster Text ab Mikrofonstart · {timing.current.first} ms (inkl. Sprechpausen)</p>}
              {timing.current.samples > 0 && <p>Mittlere Rechenzeit pro Durchlauf · {Math.round(timing.current.total / timing.current.samples)} ms</p>}
              <p className="mt-1 text-sage-muted">Diese Messwerte bleiben auf deinem Gerät.</p>
            </details>}
            <p className="text-caption text-sage-muted">Übungshilfe der Spracherkennung – keine Bewertung von Aussprache oder Tadschwid. Deine Lehrkraft sieht diese Übersicht.</p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => begin(tracker.scope)}><Mic size={16} /> Neue Übung</Button>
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

function SummaryStats({ counts, summary, meta, surahName }) {
  const rows = [
    ['Bei verdecktem Text erkannt', counts.memory],
    ['Mitgelesen (Text sichtbar)', counts.read],
    ['Nach Hilfe', counts.assisted],
    ['Nicht erkannt oder übersprungen', counts.missed],
  ];
  return (
    <div className="space-y-2">
      <p className="text-subhead text-sage flex flex-wrap gap-x-2">
        <span>{fmtRange(summary.from, summary.to, surahName) || 'Keine Stelle erkannt.'}</span>
        {meta && <span className="text-sage-muted">{fmtDuration(meta.activeSec)}</span>}
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {rows.map(([l, v]) => (
          <div key={l} className="rounded-xl bg-subtle px-3 py-2">
            <div className="text-title3 text-ivory tabular-nums">{v}</div>
            <div className="text-caption text-sage-muted">{l}</div>
          </div>
        ))}
      </div>
      {summary.approximateWords?.length > 0 && <p className="text-footnote text-sage">
        Unsicherer Wortabgleich bei {summary.approximateWords.length} {summary.approximateWords.length === 1 ? 'Wort' : 'Wörtern'}. Die markierten Stellen zählen zum Fortschritt. Du kannst sie im Verlauf wiederholen.
      </p>}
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

function HistoryList({ surahName, index, onReview }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { api.get('/recitation-sessions?limit=30').then((d) => setList(d.sessions)).catch((e) => setError(e.message)); }, []);
  if (error) return <p className="text-footnote text-status-absent">{error}</p>;
  if (!list) return <Spinner label="" />;
  if (!list.length) return <p className="text-footnote text-sage-muted">Noch keine Übungen gespeichert.</p>;
  const review = index && onReview ? reviewAyat(list, index) : [];
  return <>
    {review.length > 0 && <section className="mb-5">
      <h3 className="text-body font-semibold">Zum Wiederholen</h3>
      <p className="text-footnote text-sage-muted mb-2">Bei diesen Ayat war die Worterkennung unvollständig oder unsicher. Tippe auf die Stelle, um sie mit Mikrofon zu üben.</p>
      {review.slice(0, 5).map(({key, surah, ayah, count}) => {
        const label = surahName(surah) + ' · Ayah ' + ayah;
        return <button key={key} className="w-full flex items-center justify-between gap-2 min-h-12 text-mint-light text-left" onClick={() => {
          const [from,to] = index.ayahRange(surah,ayah,ayah);
          onReview({kind:'focused',from,to,label});
        }}><Mic size={17} /><span className="flex-1">{label}</span><span className="text-footnote">{count}×</span></button>;
      })}
    </section>}
    <RecitationSessionList sessions={list} surahName={surahName} />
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
