// Hausaufgaben-Aufnahme, die über Seitenwechsel hinweg weiterläuft.
// Der Rekorder lebt oberhalb aller Seiten: Man kann während der Aufnahme z. B.
// im Qur'an lesen und über den Balken unten jederzeit pausieren, beenden oder
// zur Abgabe zurückkehren. Teilstücke werden alle 2 s auf dem Gerät gesichert
// (IndexedDB) – beendet das Handy die App, ist die Aufnahme bis dahin nicht
// verloren. Fertige Aufnahmen bleiben auf dem Gerät, bis sie abgegeben sind,
// und sind nur für die Person sichtbar, die sie aufgenommen hat.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Mic, Pause, Square, ChevronRight } from 'lucide-react';
import { useAuth } from './AuthContext.jsx';
import { takeStore } from './takeStore.js';
import { pickMime, extFor, mmss, groupChunks, visibleTakes, expiredTakes } from './recording.js';

const Ctx = createContext(null);
const newId = () => `take_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const SLICE_MS = 2000;
const BITRATE = 64000; // Sprache: wie Sprachmemos, deutlich kleiner als die Standardqualität

export function RecorderProvider({ children }) {
  const { user } = useAuth();
  const [state, setState] = useState('idle'); // idle | recording | paused
  const [target, setTarget] = useState(null); // { id, title }
  const [seconds, setSeconds] = useState(0);
  const [takes, setTakes] = useState([]);
  const [notice, setNotice] = useState('');
  const r = useRef({ rec: null, stream: null, takeId: null, seq: 0, parts: [], mime: '', startedAt: null, activeSince: 0, activeMs: 0, wake: null, resolveStop: null, userId: null, target: null });

  // Gespeicherte und abgebrochene Aufnahmen dieser Person laden.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!user) { setTakes([]); return; }
      const stored = await takeStore.allTakes();
      for (const t of expiredTakes(stored)) await takeStore.deleteTake(t.id);
      // Teilstücke ohne fertige Aufnahme (App wurde beendet): wiederherstellen.
      const live = r.current.takeId;
      for (const g of groupChunks(await takeStore.allChunks())) {
        if (g.takeId === live) continue;
        const take = { id: g.takeId, userId: g.userId, assignmentId: g.assignmentId, assignmentTitle: g.assignmentTitle || '', mime: g.mime, blob: new Blob(g.parts, { type: (g.mime || 'audio/mp4').split(';')[0] }), duration: null, createdAt: g.startedAt || new Date().toISOString(), recovered: true };
        await takeStore.putTake(take);
        await takeStore.clearChunks(g.takeId);
        stored.push(take);
      }
      if (!cancelled) setTakes(visibleTakes(stored, user.id));
    })();
    return () => { cancelled = true; };
  }, [user]);

  const tick = useCallback(() => {
    const x = r.current;
    const ms = x.activeMs + (x.activeSince ? Date.now() - x.activeSince : 0);
    setSeconds(Math.floor(ms / 1000));
  }, []);
  useEffect(() => {
    if (state !== 'recording') return undefined;
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, [state, tick]);

  const lockScreenOn = async () => {
    try { r.current.wake = await navigator.wakeLock?.request('screen'); } catch { /* nicht unterstützt */ }
  };
  const releaseLock = () => { try { r.current.wake?.release(); } catch { /* egal */ } r.current.wake = null; };

  const finalize = useCallback(async (interrupted = false) => {
    const x = r.current;
    if (x.activeSince) { x.activeMs += Date.now() - x.activeSince; x.activeSince = 0; }
    x.stream?.getTracks().forEach((t) => t.stop());
    releaseLock();
    const type = (x.mime || x.rec?.mimeType || 'audio/mp4').split(';')[0];
    let take = null;
    if (x.parts.length) {
      take = { id: x.takeId, userId: x.userId, assignmentId: x.target?.id, assignmentTitle: x.target?.title || '', mime: type, blob: new Blob(x.parts, { type }), duration: Math.round(x.activeMs / 1000), createdAt: x.startedAt, recovered: false };
      await takeStore.putTake(take);
      setTakes((list) => [...list.filter((t) => t.id !== take.id), take]);
    }
    await takeStore.clearChunks(x.takeId);
    Object.assign(x, { rec: null, stream: null, takeId: null, seq: 0, parts: [], activeMs: 0, activeSince: 0 });
    setState('idle');
    setSeconds(0);
    if (interrupted) setNotice('Die Aufnahme wurde unterbrochen (z. B. weil das Handy die App angehalten hat). Alles bis dahin ist gespeichert – du kannst eine weitere Aufnahme anhängen.');
    const done = x.resolveStop; x.resolveStop = null;
    done?.(take);
    return take;
  }, []);

  const start = useCallback(async (assignment) => {
    if (r.current.rec) return false;
    setNotice('');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setNotice('Kein Zugriff aufs Mikrofon. Erlaube das Mikrofon in den Einstellungen oder wähle eine Audio-Datei.');
      return false;
    }
    const mime = typeof MediaRecorder !== 'undefined' ? pickMime((t) => MediaRecorder.isTypeSupported?.(t)) : '';
    let rec;
    try {
      rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: BITRATE });
    } catch {
      rec = new MediaRecorder(stream);
    }
    const x = r.current;
    Object.assign(x, { rec, stream, takeId: newId(), seq: 0, parts: [], mime: rec.mimeType || mime, startedAt: new Date().toISOString(), activeSince: Date.now(), activeMs: 0, userId: user?.id, target: assignment });
    rec.ondataavailable = (e) => {
      if (!e.data?.size) return;
      x.parts.push(e.data);
      takeStore.addChunk({ takeId: x.takeId, seq: x.seq++, blob: e.data, assignmentId: assignment.id, assignmentTitle: assignment.title, userId: x.userId, mime: x.mime, startedAt: x.startedAt });
    };
    rec.onstop = () => { finalize(false); };
    // Mikrofon vom System beendet (Anruf, App im Hintergrund …): sichern.
    stream.getAudioTracks().forEach((t) => { t.onended = () => { if (x.rec && x.rec.state !== 'inactive') { x.rec.onstop = () => finalize(true); x.rec.stop(); } }; });
    rec.start(SLICE_MS);
    setTarget(assignment);
    setState('recording');
    setSeconds(0);
    lockScreenOn();
    return true;
  }, [finalize, user]);

  const pause = useCallback(() => {
    const x = r.current;
    if (x.rec?.state !== 'recording' || typeof x.rec.pause !== 'function') return;
    x.rec.pause();
    x.rec.requestData?.();
    if (x.activeSince) { x.activeMs += Date.now() - x.activeSince; x.activeSince = 0; }
    setState('paused');
    tick();
    releaseLock();
  }, [tick]);

  const resume = useCallback(() => {
    const x = r.current;
    if (x.rec?.state !== 'paused') return;
    x.rec.resume();
    x.activeSince = Date.now();
    setState('recording');
    lockScreenOn();
  }, []);

  // Beenden: Aufnahme landet in der Liste (anhören, dann abgeben).
  const stop = useCallback(() => new Promise((resolve) => {
    const x = r.current;
    if (!x.rec || x.rec.state === 'inactive') return resolve(null);
    x.resolveStop = resolve;
    x.rec.stop();
  }), []);

  // Zurück in die App: war das Mikrofon weg, Aufnahme sichern; Bildschirm wach halten.
  useEffect(() => {
    const onVis = () => {
      const x = r.current;
      if (document.visibilityState !== 'visible' || !x.rec) return;
      const ended = x.stream?.getAudioTracks().some((t) => t.readyState === 'ended');
      if (ended && x.rec.state !== 'inactive') { x.rec.onstop = () => finalize(true); x.rec.stop(); return; }
      if (x.rec.state === 'inactive') { finalize(true); return; }
      if (x.rec.state === 'recording') lockScreenOn();
    };
    const onUnload = (e) => { if (r.current.rec?.state === 'recording' || r.current.rec?.state === 'paused') { e.preventDefault(); e.returnValue = ''; } };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('beforeunload', onUnload);
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('beforeunload', onUnload); };
  }, [finalize]);

  const removeTake = useCallback(async (id) => {
    await takeStore.deleteTake(id);
    setTakes((list) => list.filter((t) => t.id !== id));
  }, []);
  const clearTakes = useCallback(async (ids) => {
    for (const id of ids) await takeStore.deleteTake(id);
    setTakes((list) => list.filter((t) => !ids.includes(t.id)));
  }, []);
  const takesFor = useCallback((assignmentId) => takes.filter((t) => t.assignmentId === assignmentId).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))), [takes]);
  const toFile = (take, i) => new File([take.blob], `aufnahme-${i + 1}.${extFor(take.mime)}`, { type: take.mime });

  const value = useMemo(() => ({ state, target, seconds, takes, notice, setNotice, start, pause, resume, stop, removeTake, clearTakes, takesFor, toFile }),
    [state, target, seconds, takes, notice, start, pause, resume, stop, removeTake, clearTakes, takesFor]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {state !== 'idle' && <span hidden data-dbz-recording="true" />}
      <RecorderBar />
    </Ctx.Provider>
  );
}

export const useHomeworkRecorder = () => useContext(Ctx);

// Schwebender Balken auf allen anderen Seiten: läuft eine Aufnahme oder wartet
// eine Aufnahme aufs Abgeben, sieht man das überall.
function RecorderBar() {
  const rec = useContext(Ctx);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const pendingIds = [...new Set(rec.takes.map((t) => t.assignmentId))];
  const active = rec.state !== 'idle';
  const id = active ? rec.target?.id : pendingIds[0];
  if (!id || pathname === `/aufgaben/${id}`) return null;
  const title = active ? rec.target?.title : rec.takes.find((t) => t.assignmentId === id)?.assignmentTitle;
  const open = () => navigate(`/aufgaben/${id}`);
  return (
    <div className="fixed inset-x-0 z-[80] px-3 bottom-[calc(var(--dbz-tabbar-h,0px)+0.5rem)] md:bottom-4 md:left-[var(--dbz-side-md,0px)] lg:left-[var(--dbz-side-lg,0px)] pointer-events-none">
      <div className="pointer-events-auto mx-auto max-w-md flex items-center gap-2 rounded-2xl bg-sidebar text-white shadow-xl border border-white/10 pl-3 pr-1.5 py-1.5" role="status" aria-live="polite">
        {active ? (
          <>
            <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${rec.state === 'paused' ? 'bg-gold' : 'bg-status-absent animate-pulse motion-reduce:animate-none'}`} aria-hidden="true" />
            <button type="button" onClick={open} className="min-w-0 flex-1 text-left min-h-11">
              <span className="block text-subhead font-semibold tabular-nums">{mmss(rec.seconds)} · {rec.state === 'paused' ? 'pausiert' : 'Aufnahme läuft'}</span>
              <span className="block text-caption text-white/70 truncate" data-noi18n>{title}</span>
            </button>
            {rec.state === 'recording'
              ? <button type="button" onClick={rec.pause} aria-label="Pause" className="grid place-items-center h-11 w-11 rounded-full bg-white/10 active:bg-white/20"><Pause size={18} /></button>
              : <button type="button" onClick={rec.resume} aria-label="Weiter aufnehmen" className="grid place-items-center h-11 w-11 rounded-full bg-white/10 active:bg-white/20"><Mic size={18} /></button>}
            <button type="button" onClick={async () => { await rec.stop(); open(); }} aria-label="Beenden und zur Abgabe" className="grid place-items-center h-11 w-11 rounded-full bg-white text-sidebar active:opacity-80"><Square size={16} /></button>
          </>
        ) : (
          <button type="button" onClick={open} className="flex-1 flex items-center gap-2 min-h-11 text-left">
            <Mic size={16} className="shrink-0 text-gold" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-subhead font-semibold">Aufnahme noch nicht abgegeben</span>
              <span className="block text-caption text-white/70 truncate" data-noi18n>{title}</span>
            </span>
            <ChevronRight size={18} className="shrink-0" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
