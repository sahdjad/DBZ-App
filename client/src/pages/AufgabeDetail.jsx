import PendingAudio from '../components/PendingAudio.jsx';
import { useEffect, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Mic, Square, Upload, ArrowLeft, Pause, Camera, AlertTriangle, Info, Trash2, Pencil, FolderOpen, Lock } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api } from '../lib/api.js';
import { Card, CardHeader, Button, StatusBadge, Spinner, useToast, FileAttachment } from '../components/ui.jsx';
import { useAuth } from '../lib/AuthContext.jsx';
import { AssignmentEditForm } from '../components/AssignmentEditForm.jsx';
import { useHomeworkRecorder } from '../lib/RecorderContext.jsx';
import { mmss } from '../lib/recording.js';

const fmtDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit' });
const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// Audio-Dateien aus der Dateien-App, Sprachmemos, WhatsApp-/Telegram-
// Sprachnachrichten: die Endungen ausdrücklich nennen, sonst graut das
// iPhone z. B. .opus-Dateien in der Auswahl aus.
const AUDIO_ACCEPT = 'audio/*,.m4a,.mp3,.wav,.aac,.ogg,.oga,.opus,.amr,.3gp,.caf,.webm,.flac';
const AUDIO_EXT = /\.(m4a|mp3|wav|aac|ogg|oga|opus|amr|3gp|caf|webm|flac)$/i;
const isAudio = (f) => String(f.type).startsWith('audio') || AUDIO_EXT.test(f.name || '');
const MAX_MB = 25;

const fmt = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'offen');

export default function AufgabeDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  return <StudentAssignment key={`${user.id}:${id}`} id={id} />;
}

function StudentAssignment({ id }) {
  const toast = useToast();
  const { user } = useAuth();
  const [proposing, setProposing] = useState(false);
  const [data, setData] = useState(null);
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]); // File[]
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [offline,setOffline] = useState(!navigator.onLine);
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online',update);
    window.addEventListener('offline',update);
    return () => {
      window.removeEventListener('online',update);
      window.removeEventListener('offline',update);
    };
  }, []);

  // Audioaufnahme: läuft über Seitenwechsel weiter (lib/RecorderContext.jsx).
  const recorder = useHomeworkRecorder();
  const cameraInputRef = useRef(null);
  const audioInputRef = useRef(null);
  // Dateien hinzufügen – zu große gleich hier abfangen (verständliche Meldung).
  const addFiles = (list) => {
    const arr = Array.from(list || []);
    const tooBig = arr.filter((f) => f.size > MAX_MB * 1024 * 1024);
    if (tooBig.length) toast.push(`„${tooBig[0].name}" ist größer als ${MAX_MB} MB`, 'error');
    const ok = arr.filter((f) => f.size <= MAX_MB * 1024 * 1024);
    if (ok.length) setFiles((f) => [...f, ...ok]);
  };

  const [error, setError] = useState(null);
  const [conflict, setConflict] = useState('');
  const load = () => api.get(`/assignments/${id}`).then((d) => { setConflict(''); setError(null); setData(d); }).catch(setError);
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);

  const submit = async () => {
    if (busy || conflict || offline || sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      // Läuft noch eine Aufnahme für diese Hausaufgabe: erst beenden (wird gesichert).
      if (recorder.state !== 'idle' && recorder.target?.id === id) await recorder.stop();
      const takes = recorder.takesFor(id);
      const all = [...files, ...takes.map((t, i) => recorder.toFile(t, i))];
      if (!text.trim() && all.length === 0) return toast.push('Bitte Text oder Datei hinzufügen', 'error');
      const form = new FormData();
      form.set('revision', String(data.submission ? data.submission.revision ?? 0 : -1));
      if (text.trim()) form.set('text', text.trim());
      all.forEach((f) => form.append('files', f));
      await api.upload(`/assignments/${id}/submit`, form);
      // Erst nach erfolgreichem Senden vom Gerät löschen – bei Fehlern bleibt alles da.
      await recorder.clearTakes(takes.map((t) => t.id));
      toast.push('Abgabe gesendet', 'success');
      setText('');
      setFiles([]);
      await load();
    } catch (err) {
      if (!err.status || err.status >= 500) setFailed(true);
      if (err.status === 409) setConflict(err.message);
      toast.push(err.message, 'error');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  if (error) return <AppLayout title="Aufgabe"><LoadError error={error} retry={load} back="/aufgaben" /></AppLayout>;
  if (!data) return <AppLayout title="Aufgabe"><Spinner /></AppLayout>;
  const a = data.assignment;
  const sub = data.submission;
  const review = data.review;
  const canSubmit = a.canSubmit;
  const isAudioType = ['audio', 'quran', 'mixed'].includes(a.type);
  // Andere Audio-Hausaufgabe heute schon abgegeben? Je nach Lehrer-Einstellung
  // gesperrt ("block") oder nur für die Lehrkraft rot markiert ("mark").
  const isWrittenType = ['text', 'file', 'mixed'].includes(a.type);
  const otherToday = isAudioType ? (a.otherAudioToday || []) : [];
  const otherWritten = isWrittenType ? (a.otherWrittenToday || []) : [];
  const blockedToday = otherToday.length > 0 && a.audioDayRule === 'block';
  const blockedWritten = otherWritten.length > 0 && a.audioDayRule === 'block';
  // Abgegebene Dateien nach Tag gruppieren (mehrere Aufnahmen pro Tag erlaubt).
  const fileDays = [];
  (sub?.files || []).filter((f) => !f.deleted).forEach((f) => {
    const day = f.day || localDay(f.uploadedAt || sub.submittedAt);
    const g = fileDays.find((x) => x.day === day);
    if (g) g.files.push(f); else fileDays.push({ day, files: [f] });
  });

  return (
    <AppLayout title="Aufgabe">
      <Link to="/aufgaben" className="hidden">
        <ArrowLeft size={16} /> Zurück zu den Aufgaben
      </Link>

      <Card className="p-4 sm:p-5 mb-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-xl text-ivory">{a.title}</h2>
            <p className="text-xs text-sage-muted mt-1">{a.subjectName || 'Aufgabe'} · {a.type} · Frist {fmt(a.dueAt)}</p>
          </div>
          <StatusBadge status={a.studentStatus} />
        </div>
        {a.description && <p data-noi18n className="text-sage mt-3 whitespace-pre-line">{a.description}</p>}
        {/* Klassensprecher: Fehler in der Hausaufgabe melden -> Lehrkraft bestätigt. */}
        {user?.role === 'klassensprecher' && !proposing && (
          <button type="button" onClick={() => setProposing(true)} className="mt-3 inline-flex items-center gap-1.5 text-xs text-sage-muted hover:text-ivory">
            <Pencil size={13} /> Fehler? Korrektur vorschlagen
          </button>
        )}
        {proposing && (
          <div className="mt-4 border-t border-line pt-4">
            <div className="text-sm text-ivory mb-2">Korrektur vorschlagen – die Lehrkraft bestätigt sie</div>
            <AssignmentEditForm assignment={a} withNote submitLabel="Vorschlag senden"
              onCancel={() => setProposing(false)}
              onSubmit={async (edits, note) => {
                if (!Object.keys(edits).length && !note) { toast.push('Du hast nichts geändert', 'error'); return; }
                try {
                  await api.post(`/assignments/${a.id}/change-proposal`, { ...edits, note });
                  toast.push('Korrektur an die Lehrkraft gesendet', 'success');
                  setProposing(false);
                } catch (err) { toast.push(err.message, 'error'); }
              }} />
          </div>
        )}
      </Card>

      {sub && (
        <Card className="p-4 sm:p-5 mb-4">
          <CardHeader title="Deine Abgabe" subtitle={`Abgegeben ${fmt(sub.submittedAt)}`} />
          <div className="space-y-3">
            {sub.text && <p data-noi18n className="text-sage whitespace-pre-line">{sub.text}</p>}
            {fileDays.map((g) => (
              <div key={g.day} className="space-y-2">
                {fileDays.length > 1 && <div className="text-caption font-bold uppercase tracking-wider text-mint">{fmtDay(g.day)}</div>}
                {g.files.map((f) => (
                  <div key={f.id}><FileAttachment url={`/api/submissions/${sub.id}/file/${f.id}`} name={f.originalName} mediaType={f.mediaType} /></div>
                ))}
              </div>
            ))}
            {review && (
              <div className="mt-3 rounded-lg border border-line bg-subtle p-3">
                <div className="text-sm text-ivory mb-1">Feedback der Lehrkraft</div>
                {review.gradeLabel && <div className="text-sm text-mint-light">Bewertung: {review.gradeLabel}</div>}
                {review.feedbackText && <p data-noi18n className="text-sage text-sm whitespace-pre-line mt-1">{review.feedbackText}</p>}
                {[review.tajwid, review.pronunciation, review.fluency, review.memorization, review.errorCount].some((v) => v != null) && (
                  <div className="text-xs text-sage-muted mt-2 flex flex-wrap gap-3">
                    {review.tajwid != null && <span>Tajwid: {review.tajwid}</span>}
                    {review.pronunciation != null && <span>Aussprache: {review.pronunciation}</span>}
                    {review.fluency != null && <span>Flüssigkeit: {review.fluency}</span>}
                    {review.memorization != null && <span>Hifz: {review.memorization}</span>}
                    {review.errorCount != null && <span>Fehler: {review.errorCount}</span>}
                  </div>
                )}
              </div>
            )}
          </div>
        </Card>
      )}

      {canSubmit ? (
        <Card className="p-4 sm:p-5">
          <CardHeader title={sub ? 'Erneut abgeben / überarbeiten' : 'Abgabe'} icon={Upload} />
          <div className="space-y-4">
            {isAudioType && a.audioToday && (
              <div className="flex items-start gap-2 rounded-lg border border-mint/40 bg-mint/10 p-3 text-sm text-sage">
                <Info size={16} className="shrink-0 mt-0.5 text-mint" />
                <span>Du kannst heute noch weitere Aufnahmen zu dieser Hausaufgabe hinzufügen (z. B. wenn eine Aufnahme abgebrochen ist). Ab morgen ist die Abgabe abgeschlossen.</span>
              </div>
            )}
            {otherToday.length > 0 && (
              <div className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${blockedToday ? 'border-status-absent/50 bg-status-absent/10 text-status-absent' : 'border-gold/50 bg-gold/10 text-sage'}`}>
                <AlertTriangle size={16} className={`shrink-0 mt-0.5 ${blockedToday ? '' : 'text-gold'}`} />
                <span>
                  {blockedToday
                    ? `Du hast heute schon „${otherToday.join('“, „')}“ abgegeben. Pro Tag nur eine Hausaufgabe – bitte nimm diese an einem anderen Tag auf.`
                    : `Du hast heute schon „${otherToday.join('“, „')}“ abgegeben. Normal ist eine Hausaufgabe pro Tag – wenn du jetzt abgibst, sieht deine Lehrkraft das markiert.`}
                </span>
              </div>
            )}
            {otherWritten.length > 0 && (
              <div className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${blockedWritten ? 'border-status-absent/50 bg-status-absent/10 text-status-absent' : 'border-gold/50 bg-gold/10 text-sage'}`}>
                <AlertTriangle size={16} className={`shrink-0 mt-0.5 ${blockedWritten ? '' : 'text-gold'}`} />
                <span>
                  {blockedWritten
                    ? `Du hast heute schon die schriftliche Hausaufgabe „${otherWritten.join('“, „')}“ abgegeben. Pro Tag nur eine schriftliche Hausaufgabe – bitte an einem anderen Tag.`
                    : `Du hast heute schon „${otherWritten.join('“, „')}“ schriftlich abgegeben. Normal ist eine pro Tag – wenn du jetzt abgibst, sieht deine Lehrkraft das markiert.`}
                </span>
              </div>
            )}
            {isAudioType && !blockedToday && (
              <div className="rounded-lg border border-line p-4">
                <div className="text-sm text-sage mb-2">Audio aufnehmen oder hochladen</div>
                <RecordPanel recorder={recorder} assignment={{ id, title: a.title }} busy={busy}
                  onPickFile={() => audioInputRef.current?.click()} />
                <input ref={audioInputRef} type="file" multiple accept={AUDIO_ACCEPT} className="hidden"
                       onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
              </div>
            )}

            <div className="rounded-lg border border-line p-4">
              <div className="text-sm text-sage mb-2">Foto direkt aufnehmen (z. B. ein Hausaufgabenblatt)</div>
              <Button onClick={() => cameraInputRef.current?.click()} variant="outline">
                <Camera size={18} /> Foto aufnehmen
              </Button>
              {/* capture="environment" öffnet auf dem Handy direkt die Kamera
                  (Rückkamera) statt erst die Datei-/Galerieauswahl -- kein
                  Umweg über "erst in Fotos speichern, dann Datei suchen". */}
              <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" className="hidden"
                     onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
            </div>

            <label className="block">
              <span className="text-sm text-sage">Datei(en) hochladen (Audio, PDF, Bild – max. 25 MB)</span>
              <input type="file" multiple accept={`${AUDIO_ACCEPT},application/pdf,image/*`}
                     onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
                     className="mt-1 block w-full text-sm text-sage file:mr-3 file:rounded-lg file:border-0 file:bg-mint file:px-3 file:py-2 file:text-onaccent" />
            </label>

            {files.length > 0 && (
              <ul className="text-sm text-sage-muted space-y-1">
                {files.map((f, i) => (
                  <li key={i} className="rounded-lg border border-line p-2 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate">{f.name.startsWith('aufnahme-') ? `Aufnahme ${i + 1}` : f.name} · {(f.size / 1024 / 1024).toFixed(2)} MB</span>
                      <button onClick={() => setFiles((arr) => arr.filter((_, j) => j !== i))} className="text-status-absent inline-flex items-center gap-1"><Trash2 size={14} /> entfernen</button>
                    </div>
                    {isAudio(f) && <PendingAudio file={f} />}
                  </li>
                ))}
              </ul>
            )}

            {(a.type === 'text' || a.type === 'mixed') && !blockedWritten && (
              <label className="block">
                <span className="text-sm text-sage">Schriftliche Antwort</span>
                <textarea className="input mt-1" rows={4} value={text} onChange={(e) => setText(e.target.value)} />
              </label>
            )}

            {conflict && <div role="alert">
              <p>{conflict}</p>
              <Button variant="outline" type="button" onClick={load}>Neue Fassung laden</Button>
            </div>}
            {(offline || failed) && <p role="status" className="text-sm text-sage py-2">
              {offline ? 'Offline. Lass diese Seite geöffnet und sende nach der Verbindung erneut.' : 'Versand nicht bestätigt. Prüfe den Abgabestand vor einem neuen Versuch.'}
            </p>}
            <Button onClick={() => submit()} disabled={offline || busy || !!conflict || (blockedToday && (files.some(isAudio) || recorder.takesFor(id).length > 0)) || (blockedWritten && (text.trim() || files.some((f) => !isAudio(f))))}>
              <Upload size={18} /> {busy ? 'Senden …' : recorder.state !== 'idle' && recorder.target?.id === id ? 'Aufnahme beenden und abgeben' : 'Abgeben'}
            </Button>
            <p className="text-caption text-sage-muted flex items-start gap-1.5"><Lock size={13} className="shrink-0 mt-0.5" aria-hidden="true" /> Abgegebene Aufnahmen können nicht mehr gelöscht werden. Du kannst aber jederzeit weitere Aufnahmen nachreichen, solange die Abgabe offen ist.</p>
          </div>
        </Card>
      ) : (
        <Card className="p-4 sm:p-5 text-sage-muted">
          {a.studentStatus === 'passed'
            ? 'Bestanden. Für eine neue Abgabe muss deine Lehrkraft die Aufgabe zur Überarbeitung zurückgeben.'
            : a.locked
            ? 'Deine Abgabe ist gesperrt. Bitte deine Lehrkraft, sie zur Überarbeitung zurückzugeben.'
            : 'Die Abgabefrist ist abgelaufen. Wende dich an deine Lehrkraft für eine Verlängerung.'}
        </Card>
      )}
    </AppLayout>
  );
}

// Aufnahme-Bereich: starten, pausieren, beenden; darunter alle noch nicht
// abgegebenen Aufnahmen zum Anhören (und vor dem Abgeben entfernen).
function RecordPanel({ recorder, assignment, busy, onPickFile }) {
  const mine = recorder.state !== 'idle' && recorder.target?.id === assignment.id;
  const otherRunning = recorder.state !== 'idle' && !mine;
  const takes = recorder.takesFor(assignment.id);
  const canPause = typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.prototype?.pause === 'function';
  const remove = (t) => { if (window.confirm('Diese Aufnahme wirklich entfernen? Sie wurde noch nicht abgegeben.')) recorder.removeTake(t.id); };
  return (
    <div className="space-y-3">
      {recorder.notice && (
        <div className="flex items-start gap-2 rounded-lg border border-gold/50 bg-gold/10 p-3 text-footnote text-sage">
          <Info size={16} className="shrink-0 mt-0.5 text-gold" aria-hidden="true" />
          <span className="flex-1">{recorder.notice}</span>
          <button type="button" onClick={() => recorder.setNotice('')} className="text-sage-muted underline">OK</button>
        </div>
      )}
      {mine ? (
        <div className="rounded-xl bg-subtle/60 p-4 space-y-3">
          <div className="flex items-center gap-3">
            <span className={`h-3 w-3 rounded-full ${recorder.state === 'paused' ? 'bg-gold' : 'bg-status-absent animate-pulse motion-reduce:animate-none'}`} aria-hidden="true" />
            <span className="text-title2 font-semibold text-ivory tabular-nums">{mmss(recorder.seconds)}</span>
            <span className="text-subhead text-sage-muted">{recorder.state === 'paused' ? 'pausiert' : 'nimmt auf …'}</span>
          </div>
          <div className={`grid gap-2 ${canPause ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {canPause && (recorder.state === 'recording'
              ? <Button variant="outline" onClick={recorder.pause}><Pause size={18} /> Pause</Button>
              : <Button variant="outline" onClick={recorder.resume}><Mic size={18} /> Weiter</Button>)}
            <Button variant="outline" onClick={() => recorder.stop()}><Square size={16} /> Beenden</Button>
          </div>
          <p className="text-caption text-sage-muted leading-snug">
            Du kannst diese Seite verlassen, z. B. um im Qur'an zu lesen – die Aufnahme läuft weiter (Balken unten).
            Wenn du die App ganz verlässt oder das Handy sperrst, kann das Handy die Aufnahme anhalten; alles bis dahin bleibt gespeichert.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => recorder.start(assignment)} variant="outline" disabled={busy || otherRunning}>
              <Mic size={18} /> {takes.length ? 'Weitere Aufnahme' : 'Aufnahme starten'}
            </Button>
            <Button onClick={onPickFile} variant="outline" disabled={busy}><FolderOpen size={18} /> Audio-Datei wählen</Button>
          </div>
          {otherRunning && <p className="text-caption text-status-late">Gerade läuft eine Aufnahme für „{recorder.target?.title}“. Beende sie zuerst.</p>}
          <p className="text-caption text-sage-muted leading-snug">
            Schon aufgenommen? Wähle die Datei aus der Dateien-App oder den Sprachmemos. Sprachnachricht aus WhatsApp:
            Nachricht lange drücken → Teilen → „In Dateien sichern“ und dann hier auswählen.
          </p>
        </div>
      )}
      {takes.length > 0 && (
        <div className="space-y-2">
          <div className="text-footnote font-semibold text-ivory">Noch nicht abgegeben ({takes.length})</div>
          {takes.map((t, i) => (
            <div key={t.id} className="rounded-lg border border-line p-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-footnote text-sage">
                <span>Aufnahme {i + 1}{t.duration ? ` · ${mmss(t.duration)}` : ''}{t.recovered ? ' · wiederhergestellt' : ''}</span>
                <button type="button" onClick={() => remove(t)} className="text-status-absent inline-flex items-center gap-1 min-h-9"><Trash2 size={14} /> entfernen</button>
              </div>
              <PendingAudio file={t.blob} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
