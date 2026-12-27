import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CalendarX, Send, MessageCircle } from 'lucide-react';
import { reasonLabel, meaningfulContentWords, ABSENCE_REASON_MIN_WORDS as MIN_WORDS } from '../../../server/absence.js';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api } from '../lib/api.js';
import { Card, CardHeader, Button, StatusBadge, Spinner, useToast } from '../components/ui.jsx';
import { useAuth } from '../lib/AuthContext.jsx';

const fmtTime = (iso) => new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });

// Rückfrage der Lehrkraft direkt in der App beantworten, statt außerhalb
// (WhatsApp/Telefon) zu klären. Antworten schickt den Antrag automatisch
// zurück auf "offen", damit die Lehrkraft erneut entscheidet.
function ReplyThread({ request, onSent }) {
  const toast = useToast();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    if (!body.trim()) return;
    setBusy(true);
    try {
      await api.post(`/absence-requests/${request.id}/comments`, { body: body.trim() });
      setBody('');
      onSent();
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 rounded-lg border border-status-late/30 bg-status-late/5 p-3 space-y-2">
      {(request.comments || []).map((c) => (
        <div key={c.id} className="text-sm">
          <span className="text-ivory">{c.authorName}</span>
          <span className="text-caption text-sage-muted"> · {fmtTime(c.createdAt)}</span>
          <div className="text-sage" data-noi18n>{c.body}</div>
        </div>
      ))}
      <div className="flex gap-2 pt-1">
        <input
          className="input text-sm py-1.5"
          placeholder="Antworten …"
          aria-label="Antwort auf die Rückfrage"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
        />
        <Button size="sm" onClick={send} disabled={busy || !body.trim()} aria-label="Antwort senden"><Send size={14} /></Button>
      </div>
    </div>
  );
}

const TYPES = [
  ['absent', 'Fehlt ganz'],
  ['late', 'Kommt später'],
  ['leave_early', 'Geht früher'],
  ['other', 'Sonstiges'],
];
const fmt = (iso) => new Date(iso).toLocaleDateString('de-DE', { dateStyle: 'medium' });

export default function Abwesenheit() {
  const { user } = useAuth();
  const toast = useToast();
  const [reasons, setReasons] = useState([]);
  const [children, setChildren] = useState([]);
  const [requests, setRequests] = useState(null);
  const { state } = useLocation();
  const [form, setForm] = useState(() => ({
    studentId: user.role === 'eltern' ? state?.studentId || '' : '',
    requestType: 'absent', reasonCategory: 'krankheit', comment: '',
    sessionDate: /^\d{4}-\d{2}-\d{2}$/.test(state?.day) ? state.day : '',
  }));

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [touched, setTouched] = useState(false);
  const load = async () => {
    try {
      const [list, options, dashboard] = await Promise.all([
        api.get('/absence-requests'), api.get('/absence-reasons'),
        user.role === 'eltern' ? api.get('/dashboard') : null,
      ]);
      setError(null);
      setRequests(list.requests);
      setReasons(options.reasons);
      if (dashboard) {
        const kids = dashboard.children || [];
        setChildren(kids);
        setForm(f => {
          if (kids.some(c => c.id === f.studentId)) return f;
          if (f.studentId) return { ...f, studentId: '', sessionDate: '', comment: '' };
          return { ...f, studentId: kids[0]?.id || '' };
        });
      }
    } catch (err) { setError(err); }
  };
  useEffect(() => { load(); }, [user.id]);
  const hasClass = user.role === 'eltern'
    ? children.find((c) => c.id === form.studentId)?.hasClass
    : user.classIds?.length > 0;
  const meaningfulWords = meaningfulContentWords(form.comment);
  const commentTooShort = meaningfulWords < MIN_WORDS;
  // Hinweis nur zeigen, wenn schon (zu wenig) getippt wurde oder abgesendet wird.
  const showShort = commentTooShort && (touched || (form.comment || '').trim().length > 0);
  const submit = async (e) => {
    e.preventDefault();
    if (busy || !hasClass) return;
    setTouched(true);
    if (commentTooShort) { toast.push(`Bitte kurz begründen, was los ist (mind. ${MIN_WORDS} aussagekräftige Wörter).`, 'error'); return; }
    try {
      setBusy(true);
      await api.post('/absence-requests', form);
      toast.push('Antrag gesendet', 'success');
      setForm((f) => ({ ...f, comment: '' }));
      setTouched(false);
      load();
    } catch (err) {
      if (err.status === 409) load();
      toast.push(err.message, 'error');
    } finally { setBusy(false); }
  };

  return (
    <AppLayout title="Abwesenheit melden">
      {error && <LoadError error={error} retry={load} />}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 sm:p-5">
          <CardHeader title="Neue Meldung" subtitle="Die Lehrkraft entscheidet über die Entschuldigung" icon={CalendarX} />
          <form onSubmit={submit} className="space-y-3">
            {user.role === 'eltern' && (
              <label className="block">
                <span className="text-sm text-sage">Kind</span>
                <select className="input mt-1" value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })} required>
                  {!form.studentId && <option value="">Kind wählen</option>}
                  {children.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
            )}
            {requests && !hasClass && <p role="status">Keine Klasse zugeordnet. Bitte wende dich an die Verwaltung.</p>}
            <label className="block">
              <span className="text-sm text-sage">Art</span>
              <select className="input mt-1" value={form.requestType} onChange={(e) => setForm({ ...form, requestType: e.target.value })}>
                {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block">
                <span className="text-sm text-sage">Grund</span>
                <select className="input mt-1" value={form.reasonCategory} onChange={(e) => setForm({ ...form, reasonCategory: e.target.value })}>
                  {reasons.map((r) => <option key={r} value={r}>{reasonLabel(r)}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="text-sm text-sage">Datum</span>
                <input type="date" className="input mt-1" value={form.sessionDate} onChange={(e) => setForm({ ...form, sessionDate: e.target.value })} />
              </label>
            </div>
            <label className="block">
              <span className="text-sm text-sage">Begründung <span className="text-status-absent">*</span></span>
              <textarea
                className={`input mt-1 ${showShort ? 'border-status-absent ring-1 ring-status-absent' : ''}`}
                disabled={!hasClass || !requests || busy}
                rows={3}
                value={form.comment}
                onChange={(e) => setForm({ ...form, comment: e.target.value })}
                placeholder="z. B. Assalamu alaikum, mein Kind ist heute krank und kann leider nicht kommen …"
              />
              {/* Der Zähler wird NICHT dauerhaft angezeigt. Erst wenn schon etwas
                  (zu kurz) geschrieben wurde bzw. beim Absenden, kommt der Hinweis. */}
              {showShort && (
                <p className="text-caption text-status-absent mt-1">
                  Bitte etwas ausführlicher – eine Grußformel allein reicht nicht, die Lehrkraft muss den Grund nachvollziehen können.
                </p>
              )}
            </label>
            <Button type="submit" disabled={!hasClass || !requests || busy}><Send size={18} /> Antrag senden</Button>
          </form>
        </Card>

        <Card className="p-4 sm:p-5">
          <CardHeader title="Meine Meldungen" />
          <div className="divide-y divide-line">
            {!requests ? (error ? null : <Spinner />) : requests.length === 0 ? (
              <p className="p-4 text-sage-muted text-sm">Noch keine Meldungen.</p>
            ) : [...requests].sort((a,b)=>Number(b.status==='needs_info')-Number(a.status==='needs_info') || b.createdAt.localeCompare(a.createdAt)).map((r) => (
              <div key={r.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <strong data-noi18n>{user.role === 'eltern' ? r.studentName : TYPES.find(t=>t[0]===r.requestType)?.[1]}</strong>
                    <div className="text-footnote text-sage">{fmt(r.sessionDate || r.createdAt)}{r.className && ' · '+r.className}</div>
                  </div>
                  <StatusBadge status={r.status} />
                </div>
                <p className="mt-2 text-subhead font-medium text-ivory">{user.role === 'eltern' && TYPES.find(t=>t[0]===r.requestType)?.[1]+' · '}{reasonLabel(r.reasonCategory)}</p>
                {r.comment && <p dir="auto" className="text-sage text-footnote [overflow-wrap:anywhere]" data-noi18n>{r.comment}</p>}
                <p className="text-caption mt-1 text-sage-muted">Gesendet {fmtTime(r.createdAt)}</p>
                {r.status === 'needs_info' && (
                  <>
                    <p className="text-xs text-status-late mt-2 inline-flex items-center gap-1"><MessageCircle size={13} /> Die Lehrkraft hat eine Rückfrage – bitte antworten:</p>
                    <ReplyThread request={r} onSent={load} />
                  </>
                )}
                {r.status !== 'needs_info' && (r.comments || []).length > 0 && (
                  <ReplyThread request={r} onSent={load} />
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </AppLayout>
  );
}
