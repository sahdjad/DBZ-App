import { schoolTime, inboxDays } from '../lib/inbox.js';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import FamilyChildren, { familyTasks } from '../components/FamilyChildren.jsx';
import {
  QrCode,
  ClipboardCheck,
  CheckSquare,
  ClipboardList,
  CalendarClock,
  Bell,
  Megaphone,
  MessagesSquare,
  Clock,
  GraduationCap,
  Users2,
  UserPlus,
  CheckCircle2,
  ChevronRight,
  UserRoundCog,
  Sparkles,
  BookOpen,
  CalendarDays,
  CalendarX,
  Settings,
} from 'lucide-react';
import AppLayout from '../components/AppLayout.jsx';
import { api, peek } from '../lib/api.js';
import { useAuth } from '../lib/AuthContext.jsx';
import { Card, Segmented, Button, Badge, StatusBadge, Spinner, Ring, Section, ListGroup, ListRow, Stat, EmptyState, useToast } from '../components/ui.jsx';
import { openNotification } from '../lib/notify.js';
import DayHero, { DayReflection } from '../components/DayCard.jsx';

const fmtDue = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'ohne Frist');
const hm = (iso) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

export default function Dashboard() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(() => peek('/dashboard'));
  const [error, setError] = useState(null);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    api.get('/dashboard').then(result => { if (active) { setData(result); setError(null); } })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [attempt]);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) setAttempt(i=>i+1); };
    window.addEventListener('dbz:notifications', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('dbz:notifications', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const retry = () => { setError(null); setAttempt(n => n + 1); };
  const problem = error && <Card className="p-4 mb-4" role="alert">
    <p className="text-status-absent">{error}</p>
    {data && <p className="text-sage-muted text-footnote">Die angezeigten Daten sind möglicherweise veraltet.</p>}
    <Button className="mt-3" onClick={retry}>Erneut laden</Button>
  </Card>;

  if (error && !data) return <AppLayout title="Start">{problem}</AppLayout>;
  if (!data) return <AppLayout title="Start"><Spinner /></AppLayout>;

  const context = data.classLabels?.join(' · ');
  const role = data.user.role;
  const picked = data.children?.find(c => c.id === params.get('kind'));
  const selectChild = id => {
    const next = new URLSearchParams(params);
    if (id) next.set('kind', id);
    else next.delete('kind');
    setParams(next, { replace: true });
  };
  const subtitle = [data.user.roleLabel === data.user.name ? null : data.user.roleLabel, context].filter(Boolean).join(' · ');
  return (
    <AppLayout title="Start" wide>
      {problem}
      {data.storageWarning && <p role="alert" className="mb-4 p-4 bg-card rounded-xl border border-status-absent text-ivory">Der letzte Speicherversuch ist fehlgeschlagen. Der Server versucht es erneut. Änderungen sind möglicherweise noch nicht dauerhaft gespeichert.</p>}
      <div className="home-overview">
        <DayHero name={data.user.name} subtitle={subtitle} />
        <QuickActions role={role} childId={picked?.id} />
      </div>
      {(data.unreadMessages > 0 || data.unread > 0) && (
        <nav aria-label="Posteingang" className="flex flex-wrap mt-3 gap-x-5 border-b border-line">
          {data.unreadMessages > 0 && <Link to="/nachrichten" className="flex gap-2 min-h-11 items-center text-footnote text-ivory">
            <MessagesSquare size={18} className="text-mint-light dark:text-mint"/>Ungelesene Nachrichten <strong>{data.unreadMessages}</strong>
          </Link>}
          {data.unread > 0 && <Link to="/benachrichtigungen" className="flex gap-2 min-h-11 items-center text-footnote text-ivory">
            <Bell size={18} className="text-mint-light dark:text-mint"/>Mitteilungen <strong>{data.unread}</strong>
          </Link>}
        </nav>
      )}
      <div className="home-columns">
        <div className="min-w-0">
          {data.role === 'schueler' && <StudentHome d={data} />}
          {data.role === 'klassensprecher' && <StudentHome d={data} rep />}
          {data.role === 'lehrer' && <TeacherHome d={data} />}
          {data.role === 'eltern' && <ParentHome d={data} child={picked} onSelect={selectChild} />}
          {data.role === 'admin' && <AdminHome d={data} />}
        </div>

        <aside className="min-w-0">
          <LinkedAccountsHome />
          <Upcoming items={data.upcoming} family={data.role === 'eltern'} />
          <Announcements items={data.announcements} />
          <NotificationPeek items={data.notifications} />
          <DayReflection />
        </aside>
      </div>
    </AppLayout>
  );
}

// --- Schüler / Klassensprecher ----------------------------------------------
function StudentHome({ d, rep = false }) {
  const a = d.attendance;
  const rate = a.sessions ? Math.round(((a.present + a.late) / a.sessions) * 100) : 0;
  const open = d.openAssignments || [];
  return (
    <>
      {rep && (
        <Section title="Für meine Klasse">
          <ListGroup>
            <ListRow to="/protokolle" icon={ClipboardList} title="Protokoll schreiben" />
            <ListRow to="/aufgaben" icon={CheckSquare} title="Hausaufgabe vorschlagen" />
          </ListGroup>
        </Section>
      )}
      <NextLesson next={d.nextLesson} />
      <Reminders data={d.reminders} />
      <Section title="Offene Aufgaben" className="mt-7" action={<Link to="/aufgaben" className="text-subhead text-mint-light dark:text-mint font-medium">Alle{d.openCount > 0 ? ` (${d.openCount})` : ''}</Link>}>
        {open.length === 0 ? (
          <Card><EmptyState icon={CheckCircle2} title="Keine offenen Aufgaben" className="!py-4" /></Card>
        ) : (
          <ListGroup>
            {open.map((x) => (
              <ListRow key={x.id} to={`/aufgaben/${x.id}`} title={x.title} subtitle={`${x.subjectName || 'Aufgabe'} · ${x.dueAt ? 'Frist ' : ''}${fmtDue(x.dueAt)}`} chevron>
                <span className="mt-1.5 block"><StatusBadge status={x.studentStatus} /></span>
              </ListRow>
            ))}
          </ListGroup>
        )}
      </Section>

      {d.learning?.total > 0 && (
        <Section title="Lernstand" action={<Link className="text-sm font-medium text-mint-light dark:text-mint" to="/berichte">Zeugnisse</Link>}>
          <div className="home-progress">
            <div className="flex items-center justify-between gap-2 text-subhead">
              <span>Bestandene Aufgaben</span>
              <strong>{d.learning.passed} von {d.learning.total}</strong>
            </div>
            <progress aria-label="Bestandene Aufgaben" value={d.learning.passed} max={d.learning.total} />
            {d.learning.missed > 0 && <p className="text-footnote text-status-late">{`${d.learning.missed} ${d.learning.missed === 1 ? 'Frist' : 'Fristen'} verpasst`}</p>}
          </div>
        </Section>
      )}
      <Section title="Anwesenheit" action={<Link to="/anwesenheit" className="text-subhead text-mint-light dark:text-mint font-medium">Details</Link>}>
        <Card className="dbz-attendance p-4 sm:p-5 flex items-center gap-5">
          <Ring value={rate} size={66} stroke={6} label={a.sessions ? `${rate}%` : '–'} />
          <div className="grid grid-cols-3 gap-2 flex-1 min-w-0">
            <Stat label="Anwesend" value={a.present} tone="present" />
            <Stat label="Verspätet" value={a.late} tone="late" />
            <Stat label="Entschuldigt" value={a.excused} tone="excused" />
          </div>
        </Card>
      </Section>
    </>
  );
}

// --- Lehrkraft ----------------------------------------------------------------
// Vorschläge (Assistent, Phase 0 – ohne KI): fehlende Anwesenheit an erfassten
// Tagen der letzten drei Wochen; ein Tipp trägt ein (rücknehmbar unter Unterricht).
const fmtDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
function Suggestions() {
  const toast = useToast();
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(null);
  const load = () => api.get('/assistant/suggestions').then((d) => setList(d.suggestions)).catch(() => setList([]));
  useEffect(() => { load(); }, []);
  if (!list || !list.length) return null;
  const apply = async (s) => {
    setBusy(s.classId);
    try {
      const r = await api.post(`/classes/${s.classId}/backfill`, { from: s.from, to: s.to, dates: s.dates, dryRun: false });
      toast.push(`${r.entries} Einträge übernommen – rücknehmbar unter Unterricht → „Viele Tage auf einmal nachtragen“`, 'success');
      load();
    } catch (err) { toast.push(err.message, 'error'); } finally { setBusy(null); }
  };
  return (
    <Section title="Vorschläge" footer="Entschuldigt, wer sich abgemeldet hat; sonst fehlend. Nur Tage, an denen schon jemand erfasst ist.">
      <div className="space-y-3">
        {list.map((s) => (
          <Card flat key={s.classId} className="px-1 py-3">
            <div className="flex items-start gap-3">
              <span className="grid place-items-center h-9 w-9 shrink-0 rounded-full bg-mint/10 text-mint-light dark:text-mint"><Sparkles size={18} /></span>
              <div className="min-w-0 flex-1">
                <div className="text-body font-semibold text-ivory">Anwesenheit vervollständigen · <span data-noi18n>{s.className}</span></div>
                <ul className="mt-1 space-y-0.5 text-footnote text-sage-muted">
                  {s.days.slice(0, 4).map((d) => (
                    <li key={d.date}>
                      <span className="text-sage">{fmtDay(d.date)}:</span>{' '}
                      {d.counts.unexcused > 0 && <span>{d.counts.unexcused} fehlend</span>}
                      {d.counts.unexcused > 0 && (d.counts.excused + d.counts.leftEarly + d.counts.present) > 0 && ', '}
                      {d.counts.excused > 0 && <span>{d.counts.excused} entschuldigt</span>}
                      {d.counts.leftEarly > 0 && <span>{d.counts.excused ? ', ' : ''}{d.counts.leftEarly} früher gegangen</span>}
                      {d.counts.present > 0 && <span>{d.counts.excused || d.counts.leftEarly ? ', ' : ''}{d.counts.present} da</span>}
                      {' '}<span className="text-sage-muted/80" data-noi18n>({d.names.join(', ')})</span>
                    </li>
                  ))}
                  {s.days.length > 4 && <li>… und {s.days.length - 4} weitere Tage</li>}
                </ul>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => apply(s)} loading={busy === s.classId}>Übernehmen</Button>
                  <Button size="sm" variant="ghost" as={Link} to="/unterricht">Ansehen</Button>
                </div>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </Section>
  );
}

function TeacherHome({ d }) {
  const p = d.pending;
  const sub = d.user.role === 'vertretung';
  const todo = [
    { to: '/korrektur', icon: CheckSquare, label: 'Abgaben korrigieren', n: p.reviews },
    { to: '/entschuldigungen', icon: ClipboardCheck, label: 'Entschuldigungen prüfen', n: p.absences },
    { to: '/protokolle', icon: ClipboardList, label: 'Protokolle freigeben', n: p.protocols },
  ];
  todo.sort((a,b) => (b.n || 0) - (a.n || 0));
  const openCount = todo.reduce((s, t) => s + (t.n || 0), 0);
  return (
    <>
      {openCount>0&&<Link className="staff-next" to={todo[0].to}>
        <span><small>{openCount} offene Vorgänge</small><strong>{todo[0].label}</strong></span>
        <span className="flex items-center gap-2">{todo[0].n}<ChevronRight size={20}/></span>
      </Link>}
      {sub && <div className="home-sub">
        <Clock size={19} aria-hidden="true" />
        <span>{d.user.validUntil ? 'Vertretung bis ' + d.user.validUntil.split('-').reverse().join('.') : 'Vertretung ohne Enddatum'}</span>
      </div>}
      <Section title={sub ? 'Mein Einsatz' : 'Unterricht heute'} className="mt-0" action={<Link to="/unterricht" className="text-subhead text-mint-light dark:text-mint font-medium">Alle Stunden</Link>}>
        {d.todaySessions.length === 0 ? (
          <Card><EmptyState icon={Users2} title="Heute kein Unterricht" text="Geplante Stunden erscheinen hier mit Uhrzeit." /></Card>
        ) : (
          <ListGroup>
            {d.todaySessions.map((s) => (
              <Link key={s.id} to={`/unterricht?sitzung=${encodeURIComponent(s.id)}`} className="home-session flex items-center gap-4 px-4 py-3.5 active:bg-hover hover:bg-hover/60 transition-colors">
                <span className="w-14 shrink-0 text-right leading-tight">
                  <span className="block text-body font-semibold text-ivory font-mono">{hm(s.scheduledStart)}</span>
                  <span className="block text-footnote text-sage-muted font-mono">{hm(s.scheduledEnd)}</span>
                </span>
                <span className={`w-1 self-stretch rounded-full ${s.status === 'active' ? 'bg-status-present' : 'bg-mint/25'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-body font-semibold text-ivory truncate">{s.className}</span>
                  <span className="block text-footnote text-sage-muted">{s.status === 'active' ? 'Anwesenheit erfassen' : s.status === 'ended' ? 'Beendet' : 'Stunde öffnen'}</span>
                </span>
                {s.status === 'active' ? <Badge tone="present">Aktiv</Badge> : <ChevronRight size={18} className="text-sage-muted/60" />}
              </Link>
            ))}
          </ListGroup>
        )}
      </Section>


      <Section title={openCount ? `Zu erledigen · ${openCount}` : 'Posteingang'}>
        <ListGroup>
          {todo.map((t) => (
            <ListRow
              key={t.to}
              to={t.to}
              icon={t.icon}
              iconTone={t.n > 0 ? 'late' : 'neutral'}
              title={t.label}
              value={t.n > 0 ? undefined : '0'}
              badge={t.n}
            />
          ))}
        </ListGroup>
      </Section>
      <Section title="Lehrerpult">
        <ListGroup>
          <ListRow to="/schulbetrieb?ansicht=lernen" icon={GraduationCap} title="Förderpläne" subtitle="Lernziele und Gesprächshinweise" chevron/>
          <ListRow to="/quiz" icon={ClipboardList} title="Klassenquiz" subtitle="Live, Hausaufgabe oder Übung" chevron/>
          <ListRow to="/schulbetrieb?ansicht=weeks" icon={CalendarClock} title="Wochenberichte" chevron/>
        </ListGroup>
      </Section>
      {!sub && <Suggestions />}
    </>
  );
}

// --- Eltern ---------------------------------------------------------------------
const schoolDay = iso => new Date(iso).toLocaleDateString(document.documentElement.lang || 'de-DE', { timeZone: 'Europe/Berlin', day: 'numeric', month: 'short' });
function Reminders({ data, studentId }) {
  if (!data || !(data.today || data.tomorrow || data.absences.length)) return null;
  return (
    <div className="mt-3 text-sm text-mint-light dark:text-mint">
      {(data.today > 0 || data.tomorrow > 0) && <Link to={studentId ? familyTasks(studentId, null, 'faellig') : "/aufgaben"} className="flex items-center gap-2 min-h-11">
        <Clock size={17} aria-hidden="true" /> <span>Fällige Aufgaben</span>
        <span>{data.today > 0 && <>{data.today} heute</>}{data.today > 0 && data.tomorrow > 0 && ' · '}{data.tomorrow > 0 && <>{data.tomorrow} morgen</>}</span>
        <ChevronRight className="ml-auto" size={16} aria-hidden="true" />
      </Link>}
      {data.absences.map(day => <Link key={day} to="/abwesenheit" state={{ studentId, day }} className="flex items-center gap-2 min-h-11">
        <CalendarX size={17} className="shrink-0" aria-hidden="true" /> <span>Fehlzeit prüfen</span> · {schoolDay(day)}
        <ChevronRight className="ml-auto shrink-0" size={16} aria-hidden="true" />
      </Link>)}
    </div>
  );
}

function FamilyWeek({ students, childId }) {
  const [offset, setOffset] = useState(1);
  const range = students[0]?.weeks?.[offset];
  if (!range) return null;
  return (
    <Section title="Wochenübersicht" className="mt-7" action={<Link to={familyTasks(childId)} className="text-sm text-mint-light dark:text-mint">Aufgaben</Link>}>
      <Segmented className="w-full" options={[[0,'Vorwoche'],[1,'Aktuell'],[2,'Nächste']]} value={offset} onChange={setOffset} />
      <p className="my-3 text-footnote text-sage-muted" aria-live="polite">{schoolDay(range.from)} – {schoolDay(range.to)}</p>
      <div className="space-y-3">
        {students.map(child => {
          const week = child.weeks?.[offset];
          if (!week) return null;
          const a = week.attendance;
          const summary = [[a.present,'anwesend'],[a.late,'verspätet'],[a.left_early,'früher gegangen'],
            [a.excused,'entschuldigt'],[a.unexcused,'unentschuldigt']].filter(([n]) => n);
          return (
            <Card flat key={child.id} className="px-1 py-3">
              <h3 className="font-semibold text-ivory break-words" data-noi18n>{child.name}</h3>
              {offset !== 2 && <p className="mt-1 text-sm text-sage">{summary.length ? summary.map(([n, label], index) => <span key={label}>{index > 0 && ' · '}{n} <span>{label}</span></span>) : 'Keine Anwesenheit erfasst'}</p>}
              {week.assignments.length ? <ul className="mt-2 divide-y divide-line/70">
                {week.assignments.map(task => <li key={task.id}>
                  <Link to={familyTasks(child.id, task.id)} className="flex flex-wrap gap-2 items-center justify-between py-2 min-h-11">
                    <div className="flex-1 min-w-[8rem]">
                      <div className="text-sm font-medium text-ivory break-words" data-noi18n>{task.title}</div>
                      <time className="text-caption text-sage-muted" dateTime={task.dueAt}>{schoolDay(task.dueAt)} · {new Date(task.dueAt).toLocaleTimeString('de-DE',{ timeZone:'Europe/Berlin', hour:'2-digit', minute:'2-digit' })}</time>
                    </div>
                    <StatusBadge status={task.studentStatus} />
                  </Link>
                </li>)}
              </ul> : <p className="mt-2 text-sm text-sage-muted">Keine Abgabefrist in dieser Woche.</p>}
            </Card>
          );
        })}
      </div>
    </Section>
  );
}

function ParentHome({ d, child, onSelect }) {
  const showing = child ? [child] : d.children;
  return (
    <>
    <Section title="Meine Kinder" className="mt-0">
      <FamilyChildren students={d.children} selected={child?.id} onSelect={onSelect} />
      {d.children.length === 0 ? (
        <Card><EmptyState icon={Users2} title="Keine verknüpften Kinder" text="Die DBZ-Leitung verknüpft dein Konto mit deinen Kindern." /></Card>
      ) : (
        // Spalten nach verfügbarer Breite (nicht nach Bildschirm): auf dem iPad steht der
        // Abschnitt in einer halben Spalte – zwei Karten nebeneinander wären dort zu schmal.
        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))]">
          {showing.map((c) => {
            const a = c.attendance;
            const rate = a.sessions ? Math.round(((a.present + a.late) / a.sessions) * 100) : 0;
            return (
              <div key={c.id} className="home-child">
              <Link to={`/profil/${c.id}`} className="block active:scale-[0.99] transition-transform">
                <div className="p-4 flex items-center gap-4">
                  <Ring value={rate} size={58} stroke={5} label={a.sessions ? `${rate}%` : '–'} />
                  <div className="min-w-0 flex-1">
                    <div className="text-body font-semibold text-ivory truncate" data-noi18n>{c.name}</div>
                    <div className="text-footnote text-sage-muted mt-0.5">{a.sessions ? `${a.present} anwesend · ${a.late} verspätet · ${a.excused} entschuldigt` : 'Noch keine Anwesenheit erfasst'}</div>
                  </div>
                  <ChevronRight size={18} className="text-sage-muted/60 shrink-0" />
                </div>
              </Link>
              {c.openCount > 0 && <Link to={familyTasks(c.id, null, 'offen')} className="px-4 flex items-center justify-between min-h-11 border-t border-line text-sm text-mint-light dark:text-mint" aria-label={`Aufgaben von ${c.name}, ${c.openCount} offen`}>
                <span>{c.openCount === 1 ? '1 offene Aufgabe' : `${c.openCount} offene Aufgaben`}</span><ChevronRight size={16} aria-hidden="true" />
              </Link>}
              <div className="home-child-links">
                <Link to={`/profil/${c.id}`} aria-label={`Profil von ${c.name}`}>Profil</Link>
                {c.hasClass && <Link to="/abwesenheit" state={{ studentId: c.id }} aria-label={`Abwesenheit für ${c.name}`}>Abwesenheit</Link>}
              </div>
              <div className="px-4"><Reminders data={c.reminders} studentId={c.id} /></div>
              </div>
            );
          })}
        </div>
      )}
    </Section>
    <FamilyWeek students={showing} childId={child?.id} />
    </>
  );
}

// --- Leitung / Admin -----------------------------------------------------------
function AdminHome({ d }) {
  const s = d.stats;
  const admin = d.user.role === 'super_admin';
  const stats = [
    ['Schüler', s.students, '/admin?tab=users&rolle=schueler'],
    ['Klassen', s.classes, '/admin?tab=classes'],
    ['Konten', s.users, '/admin?tab=users'],
  ];
  return (
    <>
      <Section title={admin ? 'Verwaltung' : 'Schulüberblick'} className="mt-0">
        <div className="home-stats">
          {stats.map(([label, count, to]) => (
            <Link key={label} to={to}><strong>{count}</strong><span>{label}</span></Link>
          ))}
        </div>
      </Section>
      <Section title={admin ? 'Anträge und System' : 'Schulbetrieb'}>
        <ListGroup>
          <ListRow to="/schulbetrieb?ansicht=year" icon={CalendarDays} title="Schuljahr und Entwicklung" />
          <ListRow to="/admin?tab=pending" icon={UserPlus} title="Neue Anmeldungen" badge={s.pendingUsers} />
          {admin ? <>
            <ListRow to="/admin?tab=approvals" icon={ClipboardCheck} title="Genehmigungen" />
            <ListRow to="/admin?tab=settings" icon={Settings} title="Einstellungen und Betrieb" />
            <ListRow to="/admin?tab=audit" icon={ClipboardList} title="Änderungsverlauf" />
          </> : <>
            <ListRow to="/unterricht" icon={CalendarClock} title="Unterricht heute" />
            <ListRow to="/leitung" icon={GraduationCap} title="Klassenteams und Vertretungen" />
            <ListRow to="/admin?tab=invites" icon={UserPlus} title="Einladungen" />
          </>}
        </ListGroup>
      </Section>
    </>
  );
}

function NextLesson({ next }) {
  if (!next) return null;
  const date = new Date(next.date + 'T12:00:00');
  return (
    <Link to="/kalender" className="home-lesson">
      <div className="home-day" aria-hidden="true">
        <span>{date.toLocaleDateString('de-DE', {weekday:'short'}).replace('.', '')}</span>
        <strong>{date.getDate()}</strong>
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-footnote text-sage-muted">Nächster Unterricht</p>
        <p className="font-semibold text-ivory">{next.title}</p>
        <time dateTime={next.date} className="text-sm text-sage">{schoolDay(next.date)} · {next.time} Uhr</time>
      </div>
      <ChevronRight className="text-sage-muted" size={18} />
    </Link>
  );
}

// --- Gemeinsam -------------------------------------------------------------------
function Upcoming({ items, family }) {
  if (!items?.length) return null;
  return (
    <Section title={family ? 'Familientermine' : 'Anstehend'} action={<Link to="/kalender" className="text-subhead text-mint-light dark:text-mint font-medium">Kalender</Link>}>
      <ListGroup>
        {items.map((e, i) => {
          const d = new Date(`${e.date}T12:00:00`);
          return (
            <div key={i} className="flex items-center gap-3.5 px-4 py-3">
              <span className="w-11 shrink-0 text-center leading-none">
                <span className="block text-caption font-semibold uppercase text-mint-light dark:text-mint">{d.toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '')}</span>
                <span className="block text-title3 font-semibold text-ivory font-mono mt-0.5">{d.getDate()}</span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-body text-ivory truncate">{e.title}</span>
                <span className="flex items-center gap-1 text-footnote text-sage-muted">
                  {e.type === 'lesson' ? <GraduationCap size={13} /> : <Clock size={13} />} {e.time || 'Ganztägig'}
                </span>
              </span>
            </div>
          );
        })}
      </ListGroup>
    </Section>
  );
}

function Announcements({ items }) {
  if (!items?.length) return null;
  return (
    <Section title="Ankündigungen" action={<Link to="/ankuendigungen" className="text-subhead text-mint-light dark:text-mint font-medium">Alle</Link>}>
      <ListGroup>
        {items.slice(0, 3).map((a) => (
          <Link key={a.id} to="/ankuendigungen" className="block px-4 py-3 active:bg-hover hover:bg-hover/60 transition-colors">
            <div className="flex items-center gap-2 text-footnote text-sage-muted">
              <Megaphone size={13} className="text-gold" /> {a.audienceLabel}
            </div>
            <div className="text-body font-medium text-ivory mt-0.5" data-noi18n>{a.title}</div>
            {a.body && <div className="text-subhead text-sage-muted line-clamp-2 mt-0.5" data-noi18n>{a.body}</div>}
          </Link>
        ))}
      </ListGroup>
    </Section>
  );
}

// Verknüpfte Konten der Person: Benachrichtigungen aller Konten auf einen Blick,
// mit schnellem Kontowechsel (ohne erneutes Passwort).
function LinkedAccountsHome() {
  const { switchAccount } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [accounts, setAccounts] = useState(null);
  const [busy, setBusy] = useState(null);

  useEffect(() => { api.get('/me/linked-accounts').then((d) => setAccounts(d.accounts)).catch(() => setAccounts([])); }, []);
  if (!accounts || accounts.length === 0) return null;

  const go = async (id) => {
    setBusy(id);
    try {
      await switchAccount(id);
      // Alle Seiten bauen sich mit dem neuen Konto frisch auf (kein Neuladen).
      navigate('/dashboard');
    } catch (err) {
      toast.push(err.message, 'error');
      setBusy(null);
    }
  };

  return (
    <Section title="Weitere Rollen" className="mb-7">
      <ListGroup>
        {accounts.map((a) => (
          <ListRow
            key={a.id}
            onClick={() => go(a.id)}
            icon={UserRoundCog}
            title={a.roleLabel}
            subtitle={busy === a.id ? 'Wechsle …' : a.unread > 0 ? `${a.unread} ungelesen` : 'Nichts Neues'}
            badge={a.unread}
            chevron
          />
        ))}
      </ListGroup>
    </Section>
  );
}

function NotificationPeek({ items }) {
  const navigate = useNavigate();
  if (!items?.length) return null;
  return (
    <Section title="Benachrichtigungen" action={<Link to="/benachrichtigungen" className="text-subhead text-mint-light dark:text-mint font-medium">Alle</Link>}>
      <ListGroup>
        {inboxDays(items).flatMap(d=>d.groups.map(group=>({n:group.find(item => !item.read) || group[0],label:d.label}))).slice(0,4).map(({n,label}) => (
          <button
            key={n.id}
            type="button"
            onClick={() => openNotification(n, navigate)}
            className="w-full text-left px-4 py-3 flex items-start gap-3 active:bg-hover hover:bg-hover/60 transition-colors"
          >
            <span className={`mt-[0.45rem] h-2 w-2 rounded-full shrink-0 ${n.read ? 'bg-transparent' : 'bg-mint-light dark:bg-mint'}`} />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <time className="block text-caption text-sage-muted tabular-nums mb-0.5">{label} · {schoolTime(n.createdAt)}</time>
              <span className={`block text-body text-ivory ${n.read ? '' : 'font-semibold'}`}>{n.title}</span>
              <span className="block text-subhead text-sage-muted line-clamp-2">{n.body}</span>
            </span>
          </button>
        ))}
      </ListGroup>
    </Section>
  );
}

// Kurze Wege zur jeweils passenden Funktion. Die Tab-Leiste bleibt für die Navigation verfügbar.
const actions = {
  schueler: [['/checkin', QrCode, 'Einchecken'], ['/hifz', BookOpen, 'Hifz'], ['/abwesenheit', CalendarX, 'Abwesenheit']],
  klassensprecher: [['/checkin', QrCode, 'Einchecken'], ['/hifz', BookOpen, 'Hifz'], ['/anwesenheit', ClipboardCheck, 'Klasse']],
  klassenlehrer: [['/klassenliste', Users2, 'Klassen'], ['/anwesenheit', ClipboardCheck, 'Anwesenheit'], ['/kalender', CalendarDays, 'Kalender']],
  vertretung: [['/klassenliste', Users2, 'Klassenliste'], ['/protokolle', ClipboardList, 'Protokolle'], ['/nachrichten', MessagesSquare, 'Postfach']],
  eltern: [['/aufgaben', CheckSquare, 'Aufgaben'], ['/berichte', GraduationCap, 'Zeugnisse'], ['/kalender', CalendarDays, 'Kalender']],
  leitung: [['/admin?tab=classes', Users2, 'Klassen'], ['/berichte', ClipboardList, 'Zeugnisse'], ['/kalender', CalendarDays, 'Kalender']],
  super_admin: [['/admin?tab=users', Users2, 'Konten'], ['/admin?tab=invites', UserPlus, 'Einladen'], ['/admin?tab=audit', ClipboardList, 'Protokoll']],
};

function QuickActions({ role, childId }) {
  if (!actions[role]) return null;
  return (
    <nav aria-label="Schnellzugriff" className="home-actions">
      {[...actions[role], ["/schulplan", CalendarClock, "Schulplan"]].map(([to, Icon, label]) => (
        <Link key={to} to={to === '/aufgaben' && childId ? familyTasks(childId) : to}
          state={to==='/schulplan' && childId ? {studentId:childId} : undefined}><Icon size={23} strokeWidth={1.8} aria-hidden="true" /><span>{label}</span></Link>
      ))}
    </nav>
  );
}
