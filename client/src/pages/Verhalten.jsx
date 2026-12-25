import { useEffect, useState } from 'react';
import { Sparkles, Plus, ThumbsUp, AlertTriangle, Mic, Square, Trash2 } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api } from '../lib/api.js';
import { Card, CardHeader, Button, Badge, Spinner, useToast } from '../components/ui.jsx';
import { useAuth } from '../lib/AuthContext.jsx';
import { useRecorder, mmss } from '../lib/recorder.js';

const MANAGER = ['klassenlehrer', 'vertretung', 'super_admin', 'leitung'];
const fmt = (iso) => new Date(iso).toLocaleDateString('de-DE', { dateStyle: 'medium' });

export default function Verhalten() {
  const { user } = useAuth();
  return (
    <AppLayout title="Verhalten & Tarbiyah" wide>
      {MANAGER.includes(user.role) ? <ManagerView /> : <ReadView role={user.role} />}
    </AppLayout>
  );
}

function ToneIcon({ tone }) {
  return tone === 'negative' ? (
    <AlertTriangle size={16} className="text-status-late" />
  ) : (
    <ThumbsUp size={16} className="text-status-present" />
  );
}

function RecordList({ records, showStudent }) {
  if (!records) return <Spinner />;
  if (records.length === 0) return <p className="p-4 text-sage-muted text-sm">Noch keine Vermerke.</p>;
  return (
    <div className="grid gap-3 lg:grid-cols-2 items-start">
      {records.map((r) => (
        <div key={r.id} className="flex items-start gap-3 rounded-lg border border-line bg-subtle/40 p-3">
          <ToneIcon tone={r.tone} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              {showStudent && <span className="text-ivory">{r.studentName}</span>}
              <Badge tone="neutral">{r.categoryLabel || r.category}</Badge>
              <span className="text-xs text-sage-muted">{fmt(r.createdAt)}</span>
            </div>
            {r.note && <p className="text-sage text-sm mt-1">{r.note}</p>}
            {r.hasAudio && <audio controls src={`/api/behavior/${r.id}/audio`} className="w-full h-9 mt-2" />}
          </div>
        </div>
      ))}
    </div>
  );
}

function ManagerView() {
  const toast = useToast();
  const [cats, setCats] = useState([]);
  const [classes, setClasses] = useState(null);
  const [classId, setClassId] = useState('');
  const [students, setStudents] = useState(null);
  const [records, setRecords] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const retry = () => setRefresh((n) => n + 1);
  const [form, setForm] = useState({ studentId: '', category: 'adab', tone: 'positive', note: '', visibleToStudent: false, visibleToParent: true });
  const [audioFile, setAudioFile] = useState(null);
  const rec = useRecorder((f, err) => { if (err) return toast.push(err.message, 'error'); if (f) setAudioFile(f); });

  useEffect(() => {
    let current = true;
    Promise.all([api.get('/classes'), api.get('/behavior-categories')]).then(([d, c]) => {
      if (!current) return;
      setClasses(d.classes);
      setCats(c.categories);
      setClassId((id) => d.classes.some((k) => k.id === id) ? id : d.classes[0]?.id || '');
      if (!d.classes.length) setError(null);
    }).catch((e) => { if (current) setError(e); });
    return () => { current = false; };
  }, [refresh]);

  useEffect(() => {
    if (!classId) return;
    let current = true;
    Promise.all([api.get(`/classes/${classId}/students`), api.get('/behavior')]).then(([d, history]) => {
      if (!current) return;
      setError(null);
      setStudents(d.students);
      setForm((f) => ({ ...f, studentId: d.students.some((s) => s.id === f.studentId) ? f.studentId : d.students[0]?.id || '' }));
      setRecords(history.records.filter((r) => r.classId === classId));
    }).catch((e) => { if (current) setError(e); });
    return () => { current = false; };
  }, [classId, refresh]);

  const chooseClass = (id) => {
    if ((form.note.trim() || audioFile) && !window.confirm('Vermerk verwerfen und Klasse wechseln?')) return;
    setStudents(null);
    setRecords(null);
    setForm((f) => ({ ...f, studentId: '', note: '' }));
    setAudioFile(null);
    setClassId(id);
  };
  const ready = !!classId && students?.some((s) => s.id === form.studentId) && cats.some((c) => c.id === form.category);
  const save = async (e) => {
    e.preventDefault();
    if (!ready || busy || rec.recording) return;
    if (!form.note.trim() && !audioFile) {
      toast.push('Bitte einen Vermerk eingeben oder eine Audio-Nachricht aufnehmen', 'error');
      return;
    }
    setBusy(true);
    try {
      let result;
      if (audioFile) {
        const fd = new FormData();
        Object.entries({ ...form, classId }).forEach(([k, v]) => fd.append(k, v));
        fd.append('audio', audioFile);
        result = await api.upload('/behavior', fd);
      } else {
        result = await api.post('/behavior', { ...form, classId });
      }
      toast.push('Vermerk gespeichert', 'success');
      setForm((f) => ({ ...f, note: '' }));
      setAudioFile(null);
      setRecords((old) => [result.record, ...old]);
    } catch (err) {
      toast.push(err.message, 'error');
    } finally { setBusy(false); }
  };

  if (error) return <LoadError error={error} retry={retry} />;
  if (!classes) return <Spinner />;
  if (!classes.length) return <p>Keine Klasse zugeordnet.</p>;
  return (
    <div className="space-y-4">
      {classes.length > 1 && (
        <select aria-label="Klasse" className="input w-auto" value={classId} disabled={busy || rec.recording} onChange={(e) => chooseClass(e.target.value)}>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      )}

      <div className="xl:grid xl:grid-cols-[28rem_minmax(0,1fr)] xl:gap-6 items-start space-y-4 xl:space-y-0">
      <Card className="p-4 sm:p-5 xl:sticky xl:top-0">
        <CardHeader title="Neuer Vermerk" subtitle="Positive oder verbesserungswürdige Beobachtung" icon={Sparkles} />
        {!students ? <Spinner /> : !students.length ? <p>Keine Schüler in dieser Klasse.</p> : (
        <form onSubmit={save}>
          <fieldset disabled={busy} className="min-w-0 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="text-sm text-sage">Schüler</span>
              <select className="input mt-1" value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })} required>
                {students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-sm text-sage">Kategorie</span>
              <select className="input mt-1" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
          </div>
          <div className="flex gap-2">
            <Button type="button" variant={form.tone === 'positive' ? 'primary' : 'outline'} size="sm" onClick={() => setForm({ ...form, tone: 'positive' })}>
              <ThumbsUp size={16} /> Positiv
            </Button>
            <Button type="button" variant={form.tone === 'negative' ? 'primary' : 'outline'} size="sm" onClick={() => setForm({ ...form, tone: 'negative' })}>
              <AlertTriangle size={16} /> Hinweis
            </Button>
          </div>
          <label className="block">
            <span className="text-sm text-sage">Vermerk {audioFile ? '(optional bei Audio-Nachricht)' : ''}</span>
            <textarea className="input mt-1" rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </label>

          {rec.recording && <span hidden data-dbz-recording="true" />}
      {rec.recording ? (
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-2 text-status-absent text-sm"><span className="w-2.5 h-2.5 rounded-full bg-status-absent animate-pulse" /> Aufnahme … {mmss(rec.seconds)}</span>
              <div className="flex-1" />
              <Button type="button" size="sm" variant="ghost" onClick={rec.cancel}>Abbrechen</Button>
              <Button type="button" size="sm" onClick={rec.stop}><Square size={15} /> Fertig</Button>
            </div>
          ) : audioFile ? (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm text-sage inline-flex items-center gap-1">🎤 Audio-Nachricht bereit</span>
              <button type="button" className="text-sage-muted hover:text-status-absent" onClick={() => setAudioFile(null)} aria-label="Verwerfen"><Trash2 size={16} /></button>
            </div>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={rec.start}><Mic size={15} /> Audio-Rückmeldung aufnehmen</Button>
          )}
          <p className="text-caption text-sage-muted -mt-2">Eine kurze gesprochene Rückmeldung wirkt oft persönlicher, gerade wenn Eltern sie abends anhören.</p>

          <div className="flex flex-wrap gap-4 text-sm text-sage">
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={form.visibleToStudent} onChange={(e) => setForm({ ...form, visibleToStudent: e.target.checked })} /> Für Schüler sichtbar
            </label>
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={form.visibleToParent} onChange={(e) => setForm({ ...form, visibleToParent: e.target.checked })} /> Für Eltern sichtbar
            </label>
          </div>
          <p className="text-caption text-sage-muted">Standard: nur Eltern sehen den Vermerk. Schüler sehen Verhalten normalerweise erst im Zeugnis – „Für Schüler sichtbar" nur bei Bedarf aktivieren.</p>
          <Button type="submit" disabled={!ready || rec.recording} loading={busy}><Plus size={18} /> Speichern</Button>
          </fieldset>
        </form>
        )}
      </Card>

      <Card className="p-4 sm:p-5 min-w-0">
        <CardHeader title="Vermerke der Klasse" />
        <RecordList records={records && withLabels(records, cats)} showStudent />
      </Card>
      </div>
    </div>
  );
}

function ReadView({ role }) {
  const [records, setRecords] = useState(null);
  const [children, setChildren] = useState(null);
  const [childId, setChildId] = useState('');
  const [error, setError] = useState(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (role !== 'eltern' || children) return;
    let current = true;
    api.get('/dashboard').then((d) => {
      if (!current) return;
      setChildren(d.children || []);
      setChildId(d.children?.[0]?.id || '');
      setError(null);
      if (!d.children?.length) setRecords([]);
    }).catch((e) => { if (current) setError(e); });
    return () => { current = false; };
  }, [role, children, refresh]);

  useEffect(() => {
    if (role === 'eltern' && !childId) return;
    let current = true;
    const url = childId ? `/behavior?studentId=${childId}` : '/behavior';
    Promise.all([api.get(url), api.get('/behavior-categories')]).then(([d, c]) => {
      if (!current) return;
      setError(null);
      setRecords(withLabels(d.records, c.categories));
    }).catch((e) => { if (current) setError(e); });
    return () => { current = false; };
  }, [childId, role, refresh]);

  if (error) return <LoadError error={error} retry={() => setRefresh((n) => n + 1)} />;
  return (
    <div className="space-y-4">
      {role === 'eltern' && children?.length > 0 && (
        <select aria-label="Kind" className="input w-auto" value={childId} onChange={(e) => { setRecords(null); setChildId(e.target.value); }}>
          {children.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      )}
      <Card className="p-4 sm:p-5">
        <CardHeader title="Rückmeldungen & Tarbiyah" subtitle="Beobachtungen der Lehrkraft" icon={Sparkles} />
        <RecordList records={records} />
      </Card>
    </div>
  );
}

function withLabels(records, cats) {
  return records.map((r) => ({ ...r, categoryLabel: cats.find((c) => c.id === r.category)?.label || r.category }));
}
