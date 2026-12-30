import { useEffect, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { familyTasks } from '../components/FamilyChildren.jsx';
import { ArrowLeft, CalendarCheck, BookOpen, Sparkles, ThumbsUp, AlertTriangle, Users, Scale } from 'lucide-react';
import AppLayout from '../components/AppLayout.jsx';
import { api } from '../lib/api.js';
import { Card, CardHeader, Ring, StatusBadge, Badge, Spinner, Segmented } from '../components/ui.jsx';
import { useAuth } from '../lib/AuthContext.jsx';
import { PersonAdminPanel } from '../components/PersonAdmin.jsx';

const MANAGER = ['klassenlehrer', 'vertretung', 'super_admin', 'leitung'];

function FamilyCodeCard({ studentId }) {
  const [code, setCode] = useState(null);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    api.get(`/students/${studentId}/family-code`).then((d) => setCode(d.code)).catch(() => setHidden(true));
  }, [studentId]);
  if (hidden) return null;
  return (
    <Card className="p-4 sm:p-5 mt-4">
      <CardHeader title="Familien-Code" subtitle="Den Eltern geben, damit sie ihr Kind verknüpfen können" icon={Users} />
      <div>
        {!code ? <Spinner /> : <span data-noi18n className="inline-block max-w-full break-all font-mono text-[clamp(20px,6vw,1.5rem)] tracking-[0.16em] text-ivory bg-subtle rounded-lg px-4 py-2">{code}</span>}
      </div>
    </Card>
  );
}

const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString('de-DE', { dateStyle: 'medium' }) : 'offen');
const fmtDay = (d) => (d ? new Date(d).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' }) : '–');
const rate = (a) => (a.sessions ? Math.round(((a.present + a.late) / a.sessions) * 100) : 0);

export default function StudentProfil() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  // Leitung/Admin: Steckbrief & Rollen (Verwaltung) zusätzlich zum Lernstand.
  const isAdmin = ['super_admin', 'leitung'].includes(user.role);
  const [history, setHistory] = useState('all');
  const [tab, setTab] = useState('steckbrief');

  useEffect(() => {
    let active = true;
    setError(null);
    setData(null);
    api.get(`/students/${id}/profile`).then(d => { if (active) setData(d); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [id]);

  if (error)
    return (
      <AppLayout title="Profil">
        <Card className="p-6 text-status-absent">{error}</Card>
      </AppLayout>
    );
  if (!data || data.student.id !== id) return <AppLayout title="Profil"><Spinner /></AppLayout>;

  const a = data.attendance;
  const entries = (a.records || []).filter(r=>history==='all' || (history==='late'
    ? r.status==='late' : ['excused','unexcused','left_early'].includes(r.status)));
  const passed = data.assignments.filter(item => item.status === 'passed').length;
  const corrections = data.assignments.filter(item => item.status === 'revision_required').length;
  return (
    <AppLayout title={data.student.name}>
      <button onClick={() => navigate(-1)} className="hidden">
        <ArrowLeft size={16} /> Zurück
      </button>

      {isAdmin && (
        <Segmented className="w-full sm:w-auto mb-5" options={[['steckbrief', 'Steckbrief & Rollen'], ['lernstand', 'Lernstand']]} value={tab} onChange={setTab} />
      )}
      {isAdmin && tab === 'steckbrief' && <PersonAdminPanel userId={id} viewer={user} />}
      {(!isAdmin || tab === 'lernstand') && (<>
      <header className="student-overview">
        <div><h2 className="text-title2 font-semibold">{data.student.name}</h2><p>{data.student.classNames.join(' · ')}</p></div>
        <dl><div><dt>Teilnahme</dt><dd>{a.sessions?rate(a)+' %':'–'}</dd></div>
        <div><dt>Bestanden</dt><dd>{passed} / {data.assignments.length}</dd></div>
        <div><dt>Überarbeiten</dt><dd>{corrections}</dd></div></dl>
      </header>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Anwesenheit */}
        <Card className="p-4 sm:p-5">
          <CardHeader title="Anwesenheit" icon={CalendarCheck} />
          <div className="flex flex-wrap items-center gap-4">
            <Ring value={rate(a)} size={84} stroke={8} label={a.sessions ? `${rate(a)}%` : '–'} sublabel="Anwesend" />
            <div className="text-sm space-y-1">
              <div>Anwesend: <span className="text-ivory">{a.present}</span></div>
              <div>Verspätet: <span className="text-ivory">{a.late}</span></div>
              <div>Entschuldigt: <span className="text-ivory">{a.excused}</span></div>
              <div>Unentschuldigt: <span className="text-ivory">{a.unexcused}</span></div>
              <div>Versp. gesamt: <span className="text-ivory">{a.totalMinutesLate || 0} Min</span></div>
            </div>
          </div>
          <div className="px-4 pb-4 text-xs text-sage-muted">
            {data.student.classNames.join(', ')} · {a.sessions} Sitzungen
          </div>
        </Card>

        {/* Aufgaben */}
        <Card className="md:col-span-2 p-5">
          <CardHeader title="Aufgaben" icon={BookOpen} />
          {!!data.assignments.length && <div className="home-progress mb-3">
            <div className="flex flex-wrap justify-between gap-2 text-subhead"><strong>{passed} von {data.assignments.length} bestanden</strong>
              {corrections > 0 && <span className="text-status-late">Überarbeiten · {corrections}</span>}</div>
            <progress aria-label="Bestandene Aufgaben" max={data.assignments.length} value={passed} />
          </div>}
          <div className="divide-y divide-line">
            {data.assignments.length === 0 ? (
              <p className="p-4 text-sage-muted text-sm">Keine Aufgaben.</p>
            ) : (
              data.assignments.map((asg) => (
                <div key={asg.id} className="relative py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    {user.role === 'eltern'
                      ? <Link className="block text-mint-light dark:text-mint font-medium py-1 [overflow-wrap:anywhere] after:absolute after:inset-0" data-noi18n to={familyTasks(id, asg.id)}>{asg.title}</Link>
                      : <div className="text-ivory truncate" data-noi18n>{asg.title}</div>}
                    <div className="text-xs text-sage-muted">
                      {asg.subjectName || 'Aufgabe'} · Frist {fmt(asg.dueAt)}
                      {asg.gradeLabel ? ` · ${asg.gradeLabel}` : ''}
                    </div>
                  </div>
                  <StatusBadge status={asg.status} />
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      {!!a.records?.length && (
        <Card className="p-4 sm:p-5 mt-4">
          <CardHeader title="Unterrichtsverlauf" subtitle={a.records.length+' dokumentierte Termine'} icon={CalendarCheck} />
          <Segmented options={[['all','Alle'],['late','Verspätet'],['missing','Fehlzeiten']]} value={history} onChange={setHistory}/>
          {!entries.length && <p className="py-4 text-sage-muted">Keine Einträge für diese Auswahl.</p>}
          <ul className="divide-y divide-line">
            {entries.map((r, i) => (
              <li key={i} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-ivory text-sm">{fmtDay(r.date)}</div>
                  {r.note && <div className="text-caption text-sage-muted">{r.note}</div>}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {r.status === 'late' && r.minutesLate > 0 && (
                    <span className="font-mono text-status-late text-sm">{r.minutesLate} Min</span>
                  )}
                  <StatusBadge status={r.status} />
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {data.showFamilyCode && <FamilyCodeCard studentId={id} />}

      {/* Verhalten */}
      <Card className="p-4 sm:p-5 mt-4">
        <CardHeader title="Verhalten & Tarbiyah" icon={Sparkles} />
        <div className="divide-y divide-line">
          {data.behavior.length === 0 ? (
            <p className="p-4 text-sage-muted text-sm">Keine Vermerke.</p>
          ) : (
            data.behavior.map((r) => (
              <div key={r.id} className="py-3 flex items-start gap-3">
                {r.tone === 'negative' ? (
                  <AlertTriangle size={16} className="text-status-late mt-0.5" />
                ) : (
                  <ThumbsUp size={16} className="text-status-present mt-0.5" />
                )}
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge tone="neutral">{r.categoryLabel}</Badge>
                    <span className="text-xs text-sage-muted">{fmt(r.createdAt)}</span>
                  </div>
                  <p className="text-sage text-sm mt-1">{r.note}</p>
                </div>
              </div>
            ))
          )}
        </div>
      </Card>

      {/* Strafen: offene (inkl. Zuschlag) + erledigte, mit Herkunft.
          Lehrkräfte/Leitung UND Eltern (für ihre Kinder) sehen sie. */}
      {(MANAGER.includes(user.role) || user.role === 'eltern') && <ProfilePenalties studentId={id} />}
      </>)}
    </AppLayout>
  );
}

function ProfilePenalties({ studentId }) {
  const [data, setData] = useState(null);
  useEffect(() => { api.get(`/penalties?studentId=${studentId}`).then(setData).catch(() => setData({ penalties: [] })); }, [studentId]);
  if (!data) return null;
  const list = data.penalties || [];
  const s = data.summary || { pages: 0, money: 0 };
  const open = list.filter((p) => p.status === 'approved');
  const done = list.filter((p) => p.status === 'settled');
  const line = (p) => (
    <div key={p.id} className="py-2.5 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="text-sm text-ivory">{p.type === 'money' ? `${p.effectiveAmount ?? p.amount} €` : `${p.effectiveAmount ?? p.amount} Seiten`}
          {p.overdue && <span className="ml-2 text-caption text-status-absent">überfällig</span>}
        </div>
        <div className="text-xs text-sage-muted">Grund: {p.reason} · {fmt(p.createdAt)}{p.createdByName ? ` · von ${p.createdByName}` : ''}</div>
      </div>
      <span className={`text-caption px-2 py-0.5 rounded-full ${p.status === 'settled' ? 'bg-status-present/15 text-status-present' : 'bg-status-late/15 text-status-late'}`}>{p.status === 'settled' ? 'erledigt' : 'offen'}</span>
    </div>
  );
  return (
    <Card className="p-4 sm:p-5 mt-4">
      <CardHeader title="Strafen" subtitle={`Offen: ${s.money} € · ${s.pages} Seiten`} icon={Scale} />
      <div className="divide-y divide-line">
        {open.length === 0 && done.length === 0 ? (
          <p className="p-4 text-sage-muted text-sm">Keine Strafen.</p>
        ) : (
          [...open, ...done].map(line)
        )}
      </div>
    </Card>
  );
}
