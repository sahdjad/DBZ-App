import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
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
  Presentation,
  BookOpen,
  CalendarDays,
  CalendarX,
  Plus,
  Settings,
} from 'lucide-react';
import AppLayout from '../components/AppLayout.jsx';
import { api, peek } from '../lib/api.js';
import { useAuth } from '../lib/AuthContext.jsx';
import { Card, Segmented, Button, Badge, StatusBadge, Spinner, Ring, Section, ListGroup, ListRow, Stat, EmptyState, CountBadge, useToast } from '../components/ui.jsx';
import { openNotification } from '../lib/notify.js';
import DayHero from '../components/DayCard.jsx';

const fmtDue = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'ohne Frist');
const hm = (iso) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

export default function Dashboard() {
  const [data, setData] = useState(() => peek('/dashboard'));
  const [error, setError] = useState(null);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    api.get('/dashboard').then(result => { if (active) setData(result); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [attempt]);
  const retry = () => { setError(null); setAttempt(n => n + 1); };
  const problem = error && <Card className="p-4 mb-4" role="alert">
    <p className="text-status-absent">{error}</p>
    {data && <p className="text-sage-muted text-footnote">Die angezeigten Daten sind möglicherweise veraltet.</p>}
    <Button className="mt-3" onClick={retry}>Erneut laden</Button>
  </Card>;

  if (error && !data) return <AppLayout title="Start">{problem}</AppLayout>;
  if (!data) return <AppLayout title="Start"><Spinner /></AppLayout>;

  const context = data.role === 'eltern'
    ? data.children?.map(child => child.name).join(', ')
    : data.classLabels?.join(' · ');
  const until = data.user.role === 'vertretung' && data.user.validUntil
    ? 'bis ' + data.user.validUntil.split('-').reverse().join('.') : '';
  return (
    <AppLayout title="Start" wide>
      {problem}
      {data.storageWarning && <p role="alert" className="mb-4 p-4 bg-card rounded-xl border border-status-absent text-ivory">Der letzte Speicherversuch ist fehlgeschlagen. Der Server versucht es erneut. Änderungen sind möglicherweise noch nicht dauerhaft gespeichert.</p>}
      <DayHero name={data.user.name} subtitle={[data.user.roleLabel, context || data.org?.name, until].filter(Boolean).join(' · ')} />
      <QuickTiles role={data.role} unread={data.unreadMessages} />

      <div className="mt-6 md:mt-7 grid grid-cols-1 gap-x-8 md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] items-start">
        <div>
          {data.unreadMessages > 0 && (
            <ListGroup className="mb-6">
              <ListRow
                to="/nachrichten"
                icon={MessagesSquare}
                title={`${data.unreadMessages} ungelesene Nachricht${data.unreadMessages === 1 ? '' : 'en'}`}
                badge={data.unreadMessages}
              />
            </ListGroup>
          )}

          {data.role === 'schueler' && <StudentHome d={data} />}
          {data.role === 'klassensprecher' && <StudentHome d={data} rep />}
          {data.role === 'lehrer' && <TeacherHome d={data} />}
          {data.role === 'eltern' && <ParentHome d={data} />}
          {data.role === 'admin' && <AdminHome d={data} />}
        </div>

        <aside className="mt-7 md:mt-0">
          <LinkedAccountsHome />
          <Upcoming items={data.upcoming} />
          <Announcements items={data.announcements} />
          <NotificationPeek items={data.notifications} />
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
      <Link
        to="/checkin"
        className="dbz-checkin flex items-center gap-4 rounded-2xl bg-mint text-onaccent px-5 py-4 shadow-card active:scale-[0.99] transition-transform"
      >
        <span className="grid place-items-center h-11 w-11 rounded-xl bg-white/15 shrink-0"><QrCode size={22} /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-body font-semibold">Einchecken</span>
          <span className="block text-footnote opacity-80">QR-Code an der Tür scannen</span>
        </span>
        <ChevronRight size={20} className="opacity-70 shrink-0" />
      </Link>

      <Reminders data={d.reminders} />
      <Section title="Offene Aufgaben" className="mt-7" action={<Link to="/aufgaben" className="text-subhead text-mint-light dark:text-mint font-medium">Alle</Link>}>
        {open.length === 0 ? (
          <Card><EmptyState icon={CheckCircle2} title="Alles erledigt" text="Keine offenen Aufgaben – bāraka llāhu fīk!" /></Card>
        ) : (
          <ListGroup>
            {open.map((x) => (
              <ListRow key={x.id} to={`/aufgaben/${x.id}`} title={x.title} subtitle={`${x.subjectName || 'Aufgabe'} · Frist ${fmtDue(x.dueAt)}`} chevron>
                <span className="mt-1.5 block"><StatusBadge status={x.studentStatus} /></span>
              </ListRow>
            ))}
          </ListGroup>
        )}
      </Section>

      {rep && (
        <Section title="Klassensprecher">
          <ListGroup>
            <ListRow to="/protokolle" icon={ClipboardList} title="Protokoll schreiben" subtitle="Für die heutige Sitzung" />
            <ListRow to="/aufgaben" icon={CheckSquare} title="Hausaufgabe vorschlagen" subtitle="Die Lehrkraft gibt sie frei" />
          </ListGroup>
        </Section>
      )}

      <Section title="Anwesenheit" action={<Link to="/anwesenheit" className="text-subhead text-mint-light dark:text-mint font-medium">Details</Link>}>
        <Card className="dbz-attendance p-4 sm:p-5 flex items-center gap-5">
          <Ring value={rate} size={76} stroke={7} label={`${rate}%`} />
          <div className="grid grid-cols-3 gap-4 flex-1 min-w-0">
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
          <Card key={s.classId} className="p-4">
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
  const todo = [
    { to: '/korrektur', icon: CheckSquare, label: 'Abgaben korrigieren', n: p.reviews },
    { to: '/entschuldigungen', icon: ClipboardCheck, label: 'Entschuldigungen prüfen', n: p.absences },
    { to: '/protokolle', icon: ClipboardList, label: 'Protokolle freigeben', n: p.protocols },
  ];
  const openCount = todo.reduce((s, t) => s + (t.n || 0), 0);
  return (
    <>
      <Section title="Heute" className="mt-0" action={<Link to="/unterricht" className="text-subhead text-mint-light dark:text-mint font-medium">Unterricht</Link>}>
        {d.todaySessions.length === 0 ? (
          <Card><EmptyState icon={Users2} title="Heute kein Unterricht" text="Geplante Stunden erscheinen hier mit Uhrzeit." /></Card>
        ) : (
          <ListGroup>
            {d.todaySessions.map((s) => (
              <Link key={s.id} to="/unterricht" className="flex items-center gap-4 px-4 py-3.5 active:bg-hover hover:bg-hover/60 transition-colors">
                <span className="w-14 shrink-0 text-right leading-tight">
                  <span className="block text-body font-semibold text-ivory font-mono">{hm(s.scheduledStart)}</span>
                  <span className="block text-footnote text-sage-muted font-mono">{hm(s.scheduledEnd)}</span>
                </span>
                <span className={`w-1 self-stretch rounded-full ${s.status === 'active' ? 'bg-status-present' : 'bg-mint/25'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-body font-semibold text-ivory truncate">{s.className}</span>
                  <span className="block text-footnote text-sage-muted">{s.status === 'active' ? 'Läuft gerade' : s.status === 'ended' ? 'Beendet' : 'Geplant'}</span>
                </span>
                {s.status === 'active' ? <Badge tone="present">Aktiv</Badge> : <ChevronRight size={18} className="text-sage-muted/60" />}
              </Link>
            ))}
          </ListGroup>
        )}
      </Section>

      <Suggestions />

      <Section title="Zu erledigen" footer={openCount === 0 ? 'Alles erledigt – nichts wartet auf dich.' : null}>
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
    </>
  );
}

// --- Eltern ---------------------------------------------------------------------
const schoolDay = iso => new Date(iso).toLocaleDateString(document.documentElement.lang || 'de-DE', { timeZone: 'Europe/Berlin', day: 'numeric', month: 'short' });
function Reminders({ data, studentId }) {
  if (!data || !(data.today || data.tomorrow || data.absences.length)) return null;
  return (
    <div className="mt-3 text-sm text-mint-light dark:text-mint">
      {(data.today > 0 || data.tomorrow > 0) && <Link to="/aufgaben" className="flex items-center gap-2 min-h-11">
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

function FamilyWeek({ students }) {
  const [offset, setOffset] = useState(1);
  const range = students[0]?.weeks?.[offset];
  if (!range) return null;
  return (
    <Section title="Wochenübersicht" className="mt-7" action={<Link to="/aufgaben" className="text-sm text-mint-light dark:text-mint">Aufgaben</Link>}>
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
            <Card key={child.id} className="px-4 py-3">
              <h3 className="font-semibold text-ivory break-words" data-noi18n>{child.name}</h3>
              {offset !== 2 && <p className="mt-1 text-sm text-sage">{summary.length ? summary.map(([n, label], index) => <span key={label}>{index > 0 && ' · '}{n} <span>{label}</span></span>) : 'Keine Anwesenheit erfasst'}</p>}
              {week.assignments.length ? <ul className="mt-2 divide-y divide-line/70">
                {week.assignments.map(task => <li key={task.id} className="flex flex-wrap gap-2 items-center justify-between py-2">
                  <div className="flex-1 min-w-[8rem]">
                    <div className="text-sm font-medium text-ivory break-words" data-noi18n>{task.title}</div>
                    <time className="text-caption text-sage-muted" dateTime={task.dueAt}>{schoolDay(task.dueAt)} · {new Date(task.dueAt).toLocaleTimeString('de-DE',{ timeZone:'Europe/Berlin', hour:'2-digit', minute:'2-digit' })}</time>
                  </div>
                  <StatusBadge status={task.studentStatus} />
                </li>)}
              </ul> : <p className="mt-2 text-sm text-sage-muted">Keine Abgabefrist in dieser Woche.</p>}
            </Card>
          );
        })}
      </div>
    </Section>
  );
}

function ParentHome({ d }) {
  return (
    <>
    <Section title="Meine Kinder" className="mt-0">
      {d.children.length === 0 ? (
        <Card><EmptyState icon={Users2} title="Keine verknüpften Kinder" text="Die DBZ-Leitung verknüpft dein Konto mit deinen Kindern." /></Card>
      ) : (
        // Spalten nach verfügbarer Breite (nicht nach Bildschirm): auf dem iPad steht der
        // Abschnitt in einer halben Spalte – zwei Karten nebeneinander wären dort zu schmal.
        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))]">
          {d.children.map((c) => {
            const a = c.attendance;
            const rate = a.sessions ? Math.round(((a.present + a.late) / a.sessions) * 100) : 0;
            return (
              <div key={c.id}>
              <Link to={`/profil/${c.id}`} className="block active:scale-[0.99] transition-transform">
                <Card className="p-4 flex items-center gap-4">
                  <Ring value={rate} size={64} stroke={6} label={`${rate}%`} />
                  <div className="min-w-0 flex-1">
                    <div className="text-body font-semibold text-ivory truncate" data-noi18n>{c.name}</div>
                    <div className="text-footnote text-sage-muted mt-0.5">{`${a.present} anwesend · ${a.late} verspätet · ${a.excused} entschuldigt`}</div>
                  </div>
                  <ChevronRight size={18} className="text-sage-muted/60 shrink-0" />
                </Card>
              </Link>
              <Reminders data={c.reminders} studentId={c.id} />
              </div>
            );
          })}
        </div>
      )}
    </Section>
    <FamilyWeek students={d.children} />
    </>
  );
}

// --- Leitung / Admin -----------------------------------------------------------
function AdminHome({ d }) {
  const s = d.stats;
  return (
    <>
      {s.pendingUsers > 0 && (
        <ListGroup className="mb-6">
          <ListRow to="/admin?tab=pending" icon={UserPlus} iconTone="late" title="Registrierungen freigeben" subtitle="Neue Konten warten auf Bestätigung" badge={s.pendingUsers} />
        </ListGroup>
      )}
      <Section title="Überblick" className="mt-0">
        <Card className="p-5 grid grid-cols-2 sm:grid-cols-4 gap-y-5 gap-x-4">
          <Stat label="Nutzer" value={s.users} />
          <Stat label="Schüler" value={s.students} />
          <Stat label="Klassen" value={s.classes} />
          <Stat label="Warten auf Freigabe" value={s.pendingUsers} tone={s.pendingUsers ? 'late' : undefined} />
        </Card>
      </Section>
      <Section title="Schnellzugriff">
        <ListGroup>
          <ListRow to="/leitung" icon={GraduationCap} title="Leitung" subtitle="Kennzahlen aller Klassen" />
          <ListRow to="/admin" icon={Users2} title="Verwaltung" subtitle="Personen, Klassen, Rollen" />
          <ListRow to="/unterricht" icon={CalendarClock} title="Unterricht heute" />
        </ListGroup>
      </Section>
    </>
  );
}

// --- Gemeinsam -------------------------------------------------------------------
function Upcoming({ items }) {
  if (!items?.length) return null;
  return (
    <Section title="Anstehend" action={<Link to="/kalender" className="text-subhead text-mint-light dark:text-mint font-medium">Kalender</Link>}>
      <ListGroup>
        {items.map((e, i) => {
          const d = new Date(`${e.date}T12:00:00`);
          return (
            <div key={i} className="flex items-center gap-3.5 px-4 py-3">
              <span className="w-11 shrink-0 text-center leading-none">
                <span className="block text-caption font-semibold uppercase text-status-absent">{d.toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '')}</span>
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
        {items.slice(0, 4).map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => openNotification(n, navigate)}
            className="w-full text-left px-4 py-3 flex items-start gap-3 active:bg-hover hover:bg-hover/60 transition-colors"
          >
            <span className={`mt-[0.45rem] h-2 w-2 rounded-full shrink-0 ${n.read ? 'bg-transparent' : 'bg-mint-light dark:bg-mint'}`} />
            <span className="min-w-0">
              <span className={`block text-body text-ivory ${n.read ? '' : 'font-semibold'}`}>{n.title}</span>
              <span className="block text-subhead text-sage-muted line-clamp-2">{n.body}</span>
            </span>
          </button>
        ))}
      </ListGroup>
    </Section>
  );
}

// Schnellzugriff (iPad/Mac): die vier häufigsten Wege als große Kacheln – füllt
// die breite Ansicht sinnvoll, wenn die Seitenleiste ausgeblendet ist. Auf dem
// Handy übernimmt das die untere Leiste.
const TILES = {
  lehrer: [['/unterricht', Presentation, 'Unterricht', 'Starten und Anwesenheit'], ['/aufgaben', Plus, 'Hausaufgaben', 'Neue Aufgabe stellen'], ['/korrektur', CheckSquare, 'Korrektur', 'Abgaben bewerten'], ['/nachrichten', MessagesSquare, 'Nachrichten', 'Schüler und Eltern']],
  schueler: [['/checkin', QrCode, 'Einchecken', 'QR-Code an der Tür'], ['/aufgaben', CheckSquare, 'Aufgaben', 'Offen und abgegeben'], ['/quran', BookOpen, "Qur'an", 'Lesen und üben'], ['/nachrichten', MessagesSquare, 'Nachrichten', 'An deine Lehrkräfte']],
  klassensprecher: [['/checkin', QrCode, 'Einchecken', 'QR-Code an der Tür'], ['/protokolle', ClipboardList, 'Protokoll', 'Für die heutige Sitzung'], ['/aufgaben', CheckSquare, 'Aufgaben', 'Offen und abgegeben'], ['/nachrichten', MessagesSquare, 'Nachrichten', 'An deine Lehrkräfte']],
  eltern: [['/abwesenheit', CalendarX, 'Abwesenheit', 'Kind entschuldigen'], ['/aufgaben', CheckSquare, 'Aufgaben', 'Was ansteht'], ['/kalender', CalendarDays, 'Kalender', 'Termine und Unterricht'], ['/nachrichten', MessagesSquare, 'Nachrichten', 'An die Lehrkräfte']],
  admin: [['/leitung', Users2, 'Leitung', 'Überblick und Anfragen'], ['/admin', Settings, 'Verwaltung', 'Personen und Klassen'], ['/kalender', CalendarDays, 'Kalender', 'Termine planen'], ['/nachrichten', MessagesSquare, 'Nachrichten', 'Postfächer']],
};
function QuickTiles({ role, unread = 0 }) {
  const tiles = TILES[role];
  if (!tiles) return null;
  return (
    <nav aria-label="Schnellzugriff" className="hidden md:grid grid-cols-4 gap-3 lg:gap-4 mt-5">
      {tiles.map(([to, Icon, title, text]) => (
        <Link key={to} to={to}
          className="group relative flex flex-col gap-3 rounded-2xl bg-card border border-line/70 shadow-card p-4 lg:p-5 transition active:scale-[0.98] hover:border-mint/40 hover:shadow-float">
          <span className="grid place-items-center h-11 w-11 rounded-xl bg-mint/10 text-mint-light dark:text-mint transition group-hover:bg-mint group-hover:text-onaccent"><Icon size={22} /></span>
          <span className="min-w-0">
            <span className="block text-body font-semibold text-ivory">{title}</span>
            <span className="block text-footnote text-sage-muted truncate">{text}</span>
          </span>
          {to === '/nachrichten' && unread > 0 && (
            <span className="absolute top-4 right-4 min-w-[1.5rem] h-6 px-1.5 grid place-items-center rounded-full bg-mint text-onaccent text-caption font-semibold tabular-nums">{unread}</span>
          )}
        </Link>
      ))}
    </nav>
  );
}
