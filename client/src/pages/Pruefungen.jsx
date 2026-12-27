import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { GraduationCap, Plus, Trash2, Mic, Square, Paperclip } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api, peek } from '../lib/api.js';
import { Card, CardHeader, Button, Badge, StatusBadge, Spinner, useToast } from '../components/ui.jsx';
import { useAuth } from '../lib/AuthContext.jsx';
import { useRecorder, mmss } from '../lib/recorder.js';

const MANAGER = ['klassenlehrer', 'vertretung', 'super_admin', 'leitung'];

export default function Pruefungen() {
  const { user } = useAuth();
  return <AppLayout title="Prüfungen">{MANAGER.includes(user.role) ? <ManagerView /> : <StudentView />}</AppLayout>;
}

function StudentView() {
  const [list, setList] = useState(() => peek('/exams')?.exams ?? null);
  const [error, setError] = useState(null);
  const load = () => api.get('/exams').then((d) => { setError(null); setList(d.exams); }).catch(setError);
  useEffect(() => { load(); }, []);
  if (error) return <LoadError error={error} retry={load} />;
  if (!list) return <Spinner />;
  if (!list.length) return <Card className="p-6 text-sage-muted">Aktuell sind keine Prüfungen verfügbar.</Card>;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 items-start">
      {list.map((e) => {
        const card = (
          <Card className={`p-4 flex items-center justify-between gap-3 ${e.readOnly ? '' : 'hover:bg-hover transition'}`}>
            <div className="min-w-0">
              <div className="text-ivory font-semibold break-words">{e.title}</div>
              <div className="text-xs text-sage-muted">{e.childName ? <span data-noi18n>{e.childName} · </span> : null}{e.subjectName || 'Prüfung'} · {e.linkOnly ? 'Externe Prüfung (Link)' : `${e.questionCount} Fragen`}</div>
            </div>
            <div className="flex items-center flex-wrap gap-2">
              {e.link && <Badge tone="neutral">Link</Badge>}
              {e.result?.total != null && <span className="font-mono text-sm text-mint-light">{e.result.total}/{e.result.max}</span>}
              <StatusBadge status={e.studentStatus === 'open' ? 'not_opened' : e.studentStatus} />
            </div>
          </Card>
        );
        // Eltern sehen Stand und Ergebnis, öffnen die Prüfung aber nicht.
        return e.readOnly
          ? <div key={`${e.childId}-${e.id}`}>{card}</div>
          : <Link key={e.id} to={`/pruefung/${e.id}`} className="block">{card}</Link>;
      })}
    </div>
  );
}

function ManagerView() {
  const [list, setList] = useState(() => peek('/exams')?.exams ?? null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState(null);
  const load = () => api.get('/exams').then((d) => { setError(null); setList(d.exams); }).catch(setError);
  useEffect(() => { load(); }, []);

  if (creating) return <CreateExam onDone={() => { setCreating(false); load(); }} onCancel={() => setCreating(false)} />;
  if (error) return <LoadError error={error} retry={load} />;
  if (!list) return <Spinner />;
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button onClick={() => setCreating(true)}><Plus size={18} /> Neue Prüfung</Button></div>
      {list.length === 0 ? (
        <Card className="p-6 text-sage-muted">Noch keine Prüfungen erstellt.</Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 items-start">
        {[...list].sort((a,b) => (b.pendingGrading || 0) - (a.pendingGrading || 0)).map((e) => (
          <Link key={e.id} to={`/pruefung/${e.id}`} className="block">
            <Card className="p-4 hover:bg-hover transition flex flex-col gap-3">
              <div className="min-w-0">
                <div className="text-ivory font-semibold break-words">{e.title}</div>
                <div className="text-xs text-sage-muted">{e.className} · {e.subjectName || 'Prüfung'} · {e.questionCount} Fragen</div>
              </div>
              <div className="flex items-center flex-wrap gap-2">
                <Badge tone={e.status === 'published' ? 'present' : 'neutral'}>{e.status === 'published' ? 'Veröffentlicht' : 'Entwurf'}</Badge>
                {e.pendingGrading > 0 && <Badge tone="late">{e.pendingGrading} zu bewerten</Badge>}
              </div>
            </Card>
          </Link>
        ))}
        </div>
      )}
    </div>
  );
}

function CreateExam({ onDone, onCancel }) {
  const toast = useToast();
  const [classes, setClasses] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [students, setStudents] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [targetIds, setTargetIds] = useState([]); // leer = ganze Klasse
  const [meta, setMeta] = useState({ classId: '', subjectId: '', title: '', description: '', passPercentage: 50, link: '' });
  const [questions, setQuestions] = useState([blankQuestion()]);
  const [attach, setAttach] = useState([]); // Aufgabe als Audio/PDF (optional)
  const fileRef = useRef(null);
  const rec = useRecorder((f, err) => { if (err) return toast.push(err.message, 'error'); if (f) setAttach((a) => [...a, f]); });

  useEffect(() => {
    api.get('/classes').then((d) => { const active = d.classes.filter(c => c.active !== false); setClasses(active); setMeta((m) => ({ ...m, classId: active[0]?.id || '' })); });
    api.get('/subjects').then((d) => setSubjects(d.subjects));
  }, []);

  useEffect(() => {
    if (!meta.classId) return;
    let current = true;
    setTargetIds([]);
    setStudents(null);
    setLoadError(false);
    api.get(`/classes/${meta.classId}/students`).then(d => { if (current) setStudents(d.students); })
      .catch(() => { if (current) setLoadError(true); });
    return () => { current = false; };
  }, [meta.classId]);

  const toggleTarget = (id) => setTargetIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  const save = async (publish) => {
    if (busy || !students?.length) return;
    setBusy(true);
    try {
      const payload = {
        ...meta,
        passPercentage: Number(meta.passPercentage),
        targetStudentIds: targetIds,
        questions: questions.filter((q) => q.prompt.trim()).map((q) => ({
          type: q.type,
          prompt: q.prompt,
          points: Number(q.points),
          options: q.type === 'text' ? [] : q.options.map((o) => ({ text: o.text })),
          correct: q.type === 'text' ? [] : q.correct,
        })),
      };
      const { exam } = await api.post('/exams', payload);
      if (attach.length) {
        const fd = new FormData();
        attach.forEach((f) => fd.append('files', f));
        await api.upload(`/exams/${exam.id}/files`, fd);
      }
      if (publish) await api.post(`/exams/${exam.id}/publish`);
      toast.push(publish ? 'Prüfung veröffentlicht' : 'Entwurf gespeichert', 'success');
      onDone();
    } catch (err) {
      toast.push(err.message, 'error');
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-5">
        <CardHeader title="Neue Prüfung" icon={GraduationCap} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Titel"><input className="input" value={meta.title} onChange={(e) => setMeta({ ...meta, title: e.target.value })} /></Field>
          <Field label="Bestehensgrenze (%)"><input type="number" className="input" value={meta.passPercentage} onChange={(e) => setMeta({ ...meta, passPercentage: e.target.value })} /></Field>
          <Field label="Klasse">
            <select className="input" disabled={busy} value={meta.classId} onChange={(e) => setMeta({ ...meta, classId: e.target.value })}>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Fach">
            <select className="input" value={meta.subjectId} onChange={(e) => setMeta({ ...meta, subjectId: e.target.value })}>
              <option value="">– Fach –</option>
              {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <div className="sm:col-span-2"><Field label="Beschreibung"><textarea className="input" rows={2} value={meta.description} onChange={(e) => setMeta({ ...meta, description: e.target.value })} /></Field></div>
          <div className="sm:col-span-2">
            <Field label="Externer Link (optional – z. B. Kahoot, Formular, PDF-Link)">
              <input className="input" placeholder="https://…" value={meta.link} onChange={(e) => setMeta({ ...meta, link: e.target.value })} />
            </Field>
            <p className="text-caption text-sage-muted mt-1">Mit Link darf die Prüfung auch ganz ohne Fragen sein – die Schüler öffnen dann einfach den Link.</p>
          </div>
        </div>
      </Card>

      <Card className="p-4 sm:p-5">
        <CardHeader title="Zuweisen an" subtitle="Nichts auswählen = ganze Klasse. Einzelne wählen = nur diese Schüler." />
        <div className="flex flex-wrap gap-2">
          {loadError ? <p role="alert">Die Klassenliste konnte nicht geladen werden.</p> : !students ? <Spinner /> : students.length === 0 ? <p className="text-sm text-sage-muted">Keine Schüler in dieser Klasse.</p> : students.map((s) => (
            <button
              key={s.id}
              type="button"
              disabled={busy} aria-pressed={targetIds.includes(s.id)} onClick={() => toggleTarget(s.id)}
              className={`text-sm px-3 py-1.5 rounded-full border transition ${targetIds.includes(s.id) ? 'bg-mint text-onaccent border-mint' : 'border-line text-sage hover:bg-hover'}`}
            >
              {s.name}
            </button>
          ))}
        </div>
        {targetIds.length > 0 && <p className="px-4 pb-4 text-xs text-sage-muted">Nur {targetIds.length} ausgewählte{targetIds.length === 1 ? 'r Schüler' : ' Schüler'} bekommt/bekommen diese Prüfung.</p>}
      </Card>

      <Card className="p-4 sm:p-5">
        <CardHeader title="Aufgabe als Audio oder PDF (optional)" subtitle="Aufgabe einsprechen oder eine PDF-Klausur anhängen – auch ganz ohne Fragen möglich." icon={Mic} />
        <div className="space-y-3">
          {rec.recording && <span hidden data-dbz-recording="true" />}
      {rec.recording ? (
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-2 text-status-absent text-sm"><span className="w-2.5 h-2.5 rounded-full bg-status-absent animate-pulse" /> Aufnahme … {mmss(rec.seconds)}</span>
              <div className="flex-1" />
              <Button size="sm" variant="ghost" onClick={rec.cancel}>Abbrechen</Button>
              <Button size="sm" onClick={rec.stop}><Square size={15} /> Fertig</Button>
            </div>
          ) : (
            <div className="flex items-center gap-2 flex-wrap">
              <Button variant="outline" size="sm" onClick={rec.start}><Mic size={15} /> Aufgabe einsprechen</Button>
              <input ref={fileRef} type="file" accept="audio/*,application/pdf,image/*" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) setAttach((a) => [...a, f]); e.target.value = ''; }} />
              <Button variant="ghost" size="sm" onClick={() => fileRef.current?.click()}><Paperclip size={15} /> PDF / Datei</Button>
            </div>
          )}
          {attach.length > 0 && (
            <div className="space-y-1">
              {attach.map((f, i) => (
                <div key={i} className="flex items-center gap-2 text-sm bg-subtle rounded-lg px-3 py-1.5">
                  <span className="text-sage">{f.type?.startsWith('audio') ? '🎤 Aufnahme' : `📎 ${f.name}`}</span>
                  <button className="ml-auto text-sage-muted hover:text-status-absent" onClick={() => setAttach((a) => a.filter((_, j) => j !== i))} aria-label="Entfernen"><Trash2 size={15} /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      {questions.map((q, i) => (
        <QuestionEditor key={i} q={q} index={i}
          onChange={(nq) => setQuestions((arr) => arr.map((x, j) => (j === i ? nq : x)))}
          onRemove={() => setQuestions((arr) => arr.filter((_, j) => j !== i))} />
      ))}

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setQuestions((arr) => [...arr, blankQuestion()])}><Plus size={18} /> Frage hinzufügen</Button>
        <div className="flex-1" />
        <Button variant="ghost" disabled={busy} onClick={onCancel}>Abbrechen</Button>
        <Button variant="outline" disabled={busy || !students?.length} onClick={() => save(false)}>Entwurf</Button>
        <Button disabled={busy || !students?.length} onClick={() => save(true)}>Veröffentlichen</Button>
      </div>
    </div>
  );
}

function blankQuestion() {
  return { type: 'single', prompt: '', points: 1, options: [{ text: '' }, { text: '' }], correct: [] };
}

function QuestionEditor({ q, index, onChange, onRemove }) {
  const setType = (type) => onChange({ ...q, type, correct: [], options: type === 'text' ? [] : q.options.length ? q.options : [{ text: '' }, { text: '' }] });
  const toggleCorrect = (i) => {
    if (q.type === 'single') onChange({ ...q, correct: [i] });
    else onChange({ ...q, correct: q.correct.includes(i) ? q.correct.filter((x) => x !== i) : [...q.correct, i] });
  };
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <span className="text-sm text-sage-muted">Frage {index + 1}</span>
        <div className="flex items-center gap-2">
          <select className="input py-1.5 w-auto text-sm" value={q.type} onChange={(e) => setType(e.target.value)}>
            <option value="single">Einfachauswahl</option>
            <option value="multi">Mehrfachauswahl</option>
            <option value="text">Freitext</option>
          </select>
          <input type="number" className="input py-1.5 w-16 text-sm" value={q.points} onChange={(e) => onChange({ ...q, points: e.target.value })} title="Punkte" />
          <button onClick={onRemove} className="text-status-absent p-1.5" aria-label="Frage entfernen"><Trash2 size={16} /></button>
        </div>
      </div>
      <textarea className="input" rows={2} placeholder="Fragetext" value={q.prompt} onChange={(e) => onChange({ ...q, prompt: e.target.value })} />
      {q.type !== 'text' && (
        <div className="mt-3 space-y-2">
          {q.options.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <button onClick={() => toggleCorrect(i)} className={['h-6 w-6 rounded border grid place-items-center text-xs', q.correct.includes(i) ? 'bg-mint border-mint text-onaccent' : 'border-line text-transparent'].join(' ')} title="Als richtig markieren">✓</button>
              <input className="input py-1.5" placeholder={`Option ${i + 1}`} value={o.text} onChange={(e) => onChange({ ...q, options: q.options.map((x, j) => (j === i ? { text: e.target.value } : x)) })} />
              {q.options.length > 2 && <button onClick={() => onChange({ ...q, options: q.options.filter((_, j) => j !== i), correct: q.correct.filter((c) => c !== i).map((c) => (c > i ? c - 1 : c)) })} className="text-status-absent p-1"><Trash2 size={14} /></button>}
            </div>
          ))}
          <Button variant="ghost" size="sm" onClick={() => onChange({ ...q, options: [...q.options, { text: '' }] })}><Plus size={14} /> Option</Button>
        </div>
      )}
    </Card>
  );
}

function Field({ label, children }) {
  return (
    <label className="block">
      <span className="text-sm text-sage">{label}</span>
      <div className="mt-1">{children}</div>
    </label>
  );
}
