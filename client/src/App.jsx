import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useRefreshVersion } from './lib/refresh.js';
import { Routes, Route, Navigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from './lib/AuthContext.jsx';
import { api, peek } from './lib/api.js';
import { calendarUrl, monthGrid } from './lib/calendarRange.js';
import { Spinner } from './components/ui.jsx';
import { ConsentGate } from './components/Consent.jsx';

// Login bleibt eager geladen (erste, unangemeldete Ansicht -> schnellster Start).
import Login from './pages/Login.jsx';

// Alle übrigen Seiten werden erst bei Bedarf nachgeladen (Code-Splitting).
// Das verkleinert das Start-Bündel deutlich -> spürbar schnellerer App-Start,
// besonders auf dem Handy und im umfangreichen Lehrer-Bereich.
const Registrieren = lazy(() => import('./pages/Registrieren.jsx'));
const Ausweis = lazy(() => import('./pages/Ausweis.jsx'));
const Impressum = lazy(() => import('./pages/Rechtliches.jsx').then((m) => ({ default: m.Impressum })));
const Datenschutz = lazy(() => import('./pages/Rechtliches.jsx').then((m) => ({ default: m.Datenschutz })));
const AusweisPruefen = lazy(() => import('./pages/Ausweis.jsx').then((m) => ({ default: m.AusweisPruefen })));
const PasswortVergessen = lazy(() => import('./pages/PasswortVergessen.jsx'));
const PasswortNeu = lazy(() => import('./pages/PasswortNeu.jsx'));
const NotFound = lazy(() => import('./pages/NotFound.jsx'));
const KeinZugriff = lazy(() => import('./pages/KeinZugriff.jsx'));
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const Aufgaben = lazy(() => import('./pages/Aufgaben.jsx'));
const AufgabeDetail = lazy(() => import('./pages/AufgabeDetail.jsx'));
const Checkin = lazy(() => import('./pages/Checkin.jsx'));
const Unterricht = lazy(() => import('./pages/Unterricht.jsx'));
const Anwesenheit = lazy(() => import('./pages/Anwesenheit.jsx'));
const Abwesenheit = lazy(() => import('./pages/Abwesenheit.jsx'));
const Entschuldigungen = lazy(() => import('./pages/Entschuldigungen.jsx'));
const Korrektur = lazy(() => import('./pages/Korrektur.jsx'));
const Abgaben = lazy(() => import('./pages/Abgaben.jsx'));
const Verhalten = lazy(() => import('./pages/Verhalten.jsx'));
const Strafen = lazy(() => import('./pages/Strafen.jsx'));
const Regeln = lazy(() => import('./pages/Regeln.jsx'));
const Klassenliste = lazy(() => import('./pages/Klassenliste.jsx'));
const Quiz = lazy(()=>import('./pages/Quiz.jsx'));
const Schulplan = lazy(()=>import('./pages/Schulplan.jsx'));
const Schulbetrieb = lazy(()=>import('./pages/Schulbetrieb.jsx'));
const Leitung = lazy(() => import('./pages/Leitung.jsx'));
const StudentProfil = lazy(() => import('./pages/StudentProfil.jsx'));
const PersonPage = lazy(() => import('./pages/PersonPage.jsx'));
const Kalender = lazy(() => import('./pages/Kalender.jsx'));
const Berichte = lazy(() => import('./pages/Berichte.jsx'));
const Aktivitaeten = lazy(() => import('./pages/Aktivitaeten.jsx'));
const BerichtDruck = lazy(() => import('./pages/BerichtDruck.jsx'));
const Pruefungen = lazy(() => import('./pages/Pruefungen.jsx'));
const Pruefung = lazy(() => import('./pages/Pruefung.jsx'));
const PruefungDruck = lazy(() => import('./pages/PruefungDruck.jsx'));
const Hifz = lazy(() => import('./pages/Hifz.jsx'));
const QuranReader = lazy(() => import('./pages/QuranReader.jsx'));
const Tadschwid = lazy(() => import('./pages/Tadschwid.jsx'));
const Protokolle = lazy(() => import('./pages/Protokolle.jsx'));
const Ankuendigungen = lazy(() => import('./pages/Ankuendigungen.jsx'));
const Materialien = lazy(() => import('./pages/Materialien.jsx'));
const Nachrichten = lazy(() => import('./pages/Nachrichten.jsx'));
const Benachrichtigungen = lazy(() => import('./pages/Benachrichtigungen.jsx'));
const DbzOnline = lazy(() => import('./pages/DbzOnline.jsx'));
const Konto = lazy(() => import('./pages/Konto.jsx'));
const Hilfe = lazy(() => import('./pages/Hilfe.jsx'));
const Admin = lazy(() => import('./pages/Admin.jsx'));
const Mehr = lazy(() => import('./pages/Mehr.jsx'));

const MANAGERS = ['klassenlehrer', 'vertretung', 'super_admin', 'leitung'];
const ADMINS = ['super_admin', 'leitung'];

// Start-Bildschirm: gleiche Gestaltung wie der HTML-Start in index.html
// (Klassen .dbz-splash dort), damit beim Übergang nichts springt.
function Splash() {
  return (
    <div className="dbz-splash" role="status" aria-label="DBZ wird geladen">
      <div className="sx">
        <div className="glass"><div className="tile"><img src="/logo.png" alt="" /></div></div>
        <div className="track"><i /></div>
      </div>
      <div className="nm">Deen Bildungszentrum</div>
    </div>
  );
}

function expiredSubstitute(user) {
  return user.role === 'vertretung' && user.validUntil &&
    user.validUntil < new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
}

// Erst die Zielrolle laden, dann deren Seite öffnen. So kann weder die falsche
// Klasse kurz angezeigt werden noch ein Parameter wie ?antrag=… verloren gehen.
function SwitchForNotification({ account }) {
  const { switchAccount } = useAuth();
  const task = useRef(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    task.current ??= switchAccount(account);
    task.current.catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [account]);
  return failed ? <Navigate to="/benachrichtigungen" replace /> : <Splash />;
}

function Protected({ children, roles }) {
  const { user, loading, unreachable, checkSession } = useAuth();
  const location = useLocation();
  if (loading) return <Splash />;
  if (!user && unreachable) return <main className="min-h-svh grid place-content-center px-6 text-center bg-bg">
    <img alt="" src="/logo.png" className="mx-auto w-16 mb-5"/>
    <h1 className="text-title2 font-semibold">Verbindung unterbrochen</h1>
    <p className="text-sage text-subhead mt-2">Wir versuchen es gleich noch einmal.</p>
    <button type="button" className="mt-4 min-h-12 text-mint-light font-semibold" onClick={checkSession}>Jetzt erneut verbinden</button>
  </main>;
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  if (!user.consentAt) return <ConsentGate />;
  const params = new URLSearchParams(location.search);
  const account = params.get('as');
  if (account && account !== user.id) return <SwitchForNotification key={account} account={account} />;
  if (params.has('as')) {
    params.delete('as');
    return <Navigate to={{ pathname: location.pathname, search: params.toString(), hash: location.hash }} replace />;
  }
  if (expiredSubstitute(user) && !['/konto', '/mehr', '/benachrichtigungen'].includes(location.pathname)) {
    return <main className="min-h-svh grid place-content-center px-6 text-center bg-bg">
      <h1 className="text-title2 font-semibold">Vertretung abgelaufen</h1>
      <p className="text-sage mt-2">Bitte wende dich an die Leitung. Du kannst im Konto die Rolle wechseln oder dich abmelden.</p>
      <Link to="/konto" className="mt-4 py-3 text-mint-light font-semibold">Zum Konto</Link>
    </main>;
  }
  if (roles && !roles.includes(user.role)) return <KeinZugriff />;
  return children;
}

// Beim Nachladen einer Seite: dünner, laufender Balken oben (wie in nativen
// Apps) statt eines leeren Bildschirms mit "Lädt …".
function PageFallback() {
  return (
    <div className="min-h-screen min-h-svh bg-bg">
      <div className="page-progress" role="progressbar" aria-label="Seite wird geladen" />
      <div className="grid place-items-center pt-40"><Spinner label="" /></div>
    </div>
  );
}

// Nur die häufigsten Ziele der aktiven Rolle im Leerlauf vorladen.
// Auf dem Anmeldebildschirm bleibt es beim Dashboard.
const skipWarmup = () => document.hidden || !navigator.onLine || navigator.connection?.saveData ||
  ['slow-2g', '2g'].includes(navigator.connection?.effectiveType) ||
  document.documentElement.classList.contains('dbz-simple-ios') ||
  (navigator.deviceMemory && navigator.deviceMemory <= 2);

function warmPages(role) {
  if (!role) return [() => import('./pages/Dashboard.jsx')];
  const pages = [() => import('./pages/Mehr.jsx'), () => import('./pages/Nachrichten.jsx')];
  if (['schueler', 'klassensprecher'].includes(role)) pages.push(() => import('./pages/Aufgaben.jsx'));
  if (['klassenlehrer', 'vertretung'].includes(role)) pages.push(() => import('./pages/Unterricht.jsx'));
  return pages;
}

// Daten der Haupt-Reiter (untere Leiste) nach dem Start im Leerlauf holen --
// der erste Wechsel dorthin zeigt dann sofort Inhalt (Daten-Speicher je Person,
// siehe lib/api.js). Nur wenige, kleine Anfragen; nichts davon blockiert.
// CAL = Termine des aktuellen Monats (gleiche Adresse wie im Kalender).
const CAL = 'cal';
const WARM = {
  klassenlehrer: ['/sessions/today', '/school-days', '/assignments', '/threads', CAL],
  vertretung: ['/sessions/today', '/school-days', '/assignments', '/threads', CAL],
  schueler: ['/assignments', '/quran/surahs', '/quran/me', '/threads', CAL],
  klassensprecher: ['/assignments', '/quran/surahs', '/quran/me', '/threads', CAL],
  eltern: ['/threads', CAL],
  leitung: ['/leadership/overview', '/threads', CAL],
  super_admin: ['/leadership/overview', '/threads', CAL],
};
function useWarmTabs(user) {
  useEffect(() => {
    if ((user && (!user.consentAt || expiredSubstitute(user))) || skipWarmup()) return undefined;
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
    const cancel = window.cancelIdleCallback || clearTimeout;
    let n = 0;
    const timers=[];
    let cancelled=false;
    const id = idle(() => {
      warmPages(user?.role).forEach((load, index) => timers.push(setTimeout(() => {
        if (!cancelled && !skipWarmup()) load().catch(() => {});
      }, 400 * index)));
      (WARM[user?.role] || []).map((p) => (p === CAL ? calendarUrl(monthGrid(new Date())) : p)).forEach((p) => timers.push(setTimeout(() => {
        if (cancelled || skipWarmup() || peek(p)) return;
        api.get(p).then((d) => {
          // Unterricht: auch die Anwesenheit der ersten Sitzung, damit die Seite komplett sofort steht.
          if (!cancelled && !skipWarmup() && p === '/sessions/today' && d?.sessions?.[0]) api.get(`/sessions/${d.sessions[0].id}/attendance`).catch(() => {});
        }).catch(() => {});
      }, 350 * n++)));
    }, { timeout: 1500 });
    return () => { cancelled=true; cancel(id); timers.forEach(clearTimeout); };
  }, [user?.id, user?.consentAt]); // eslint-disable-line react-hooks/exhaustive-deps
}

export default function App() {
  // Herunterziehen zum Neuladen baut die aktuelle Seite neu auf (lib/refresh.js).
  const refreshVersion = useRefreshVersion();
  // Bei Rollenwechsel (anderes Konto) alle Seiten frisch aufbauen – keine
  // Daten der vorherigen Rolle bleiben stehen, ohne die ganze App neu zu laden.
  const { user } = useAuth();
  useWarmTabs(user);
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes key={`${user?.id || 'anon'}:${refreshVersion}`}>
        <Route path="/login" element={<Login />} />
        <Route path="/registrieren" element={<Registrieren />} />
        <Route path="/ausweis/pruefen/:token" element={<AusweisPruefen />} />
        <Route path="/impressum" element={<Impressum />} />
        <Route path="/datenschutz" element={<Datenschutz />} />
        <Route path="/passwort-vergessen" element={<PasswortVergessen />} />
        <Route path="/passwort-neu" element={<PasswortNeu />} />
        <Route path="/" element={<Navigate to="/dashboard" replace />} />

        <Route path="/dashboard" element={<Protected><Dashboard /></Protected>} />
        <Route path="/aufgaben" element={<Protected><Aufgaben /></Protected>} />
        <Route path="/aufgaben/:id" element={<Protected><AufgabeDetail /></Protected>} />
        <Route path="/checkin" element={<Protected roles={['schueler', 'klassensprecher']}><Checkin /></Protected>} />
        <Route path="/unterricht" element={<Protected roles={MANAGERS}><Unterricht /></Protected>} />
        <Route path="/anwesenheit" element={<Protected><Anwesenheit /></Protected>} />
        <Route path="/abwesenheit" element={<Protected roles={['schueler', 'klassensprecher', 'eltern']}><Abwesenheit /></Protected>} />
        <Route path="/entschuldigungen" element={<Protected roles={MANAGERS}><Entschuldigungen /></Protected>} />
        <Route path="/korrektur" element={<Protected roles={['klassenlehrer', 'vertretung']}><Korrektur /></Protected>} />
        <Route path="/abgaben" element={<Protected roles={ADMINS}><Abgaben /></Protected>} />
        <Route path="/verhalten" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Verhalten /></Protected>} />
        <Route path="/strafen" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Strafen /></Protected>} />
        <Route path="/regeln" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Regeln /></Protected>} />
        <Route path="/klassenliste" element={<Protected roles={MANAGERS}><Klassenliste /></Protected>} />
        <Route path="/quiz" element={<Protected roles={[...MANAGERS,"schueler","klassensprecher"]}><Quiz /></Protected>} />
        <Route path="/schulplan" element={<Protected><Schulplan /></Protected>} />
        <Route path="/schulbetrieb" element={<Protected roles={MANAGERS}><Schulbetrieb /></Protected>} />
        <Route path="/leitung"  element={<Protected roles={ADMINS}><Leitung /></Protected>} />
        <Route path="/profil/:id" element={<Protected><StudentProfil /></Protected>} />
        <Route path="/person/:id" element={<Protected roles={['super_admin', 'leitung']}><PersonPage /></Protected>} />
        <Route path="/kalender" element={<Protected><Kalender /></Protected>} />
        <Route path="/berichte" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Berichte /></Protected>} />
        <Route path="/aktivitaeten" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Aktivitaeten /></Protected>} />
        <Route path="/bericht/:id/druck" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><BerichtDruck /></Protected>} />
        <Route path="/pruefungen" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Pruefungen /></Protected>} />
        <Route path="/pruefung/:id" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher']}><Pruefung /></Protected>} />
        <Route path="/pruefung/:id/druck" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher']}><PruefungDruck /></Protected>} />
        <Route path="/hifz" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Hifz /></Protected>} />
        <Route path="/quran" element={<Protected><QuranReader /></Protected>} />
        <Route path="/tadschwid" element={<Protected><Tadschwid /></Protected>} />
        <Route path="/protokolle" element={<Protected><Protokolle /></Protected>} />
        <Route path="/ankuendigungen" element={<Protected><Ankuendigungen /></Protected>} />
        <Route path="/materialien" element={<Protected><Materialien /></Protected>} />
        <Route path="/nachrichten" element={<Protected><Nachrichten /></Protected>} />
        <Route path="/nachrichten/:threadId" element={<Protected><Nachrichten /></Protected>} />
        <Route path="/benachrichtigungen" element={<Protected><Benachrichtigungen /></Protected>} />
        <Route path="/mehr" element={<Protected><Mehr /></Protected>} />
        <Route path="/dbz-online" element={<Protected><DbzOnline /></Protected>} />
        <Route path="/konto" element={<Protected><Konto /></Protected>} />
        <Route path="/ausweis" element={<Protected roles={['schueler', 'klassensprecher']}><Ausweis /></Protected>} />
        <Route path="/hilfe" element={<Protected><Hilfe /></Protected>} />
        <Route path="/admin" element={<Protected roles={ADMINS}><Admin /></Protected>} />

        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}
