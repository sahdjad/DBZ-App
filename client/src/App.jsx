import { Suspense, lazy, useEffect, useState } from 'react';
import { useRefreshVersion } from './lib/refresh.js';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './lib/AuthContext.jsx';
import { api } from './lib/api.js';
import { calendarUrl, monthGrid } from './lib/calendarRange.js';
import { Spinner } from './components/ui.jsx';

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

// Markenstart-Bildschirm: DBZ-Logo mit kreisendem Goldring und sanfter
// Einblendung -- nahtlos im Anschluss an den HTML-Start-Bildschirm
// (index.html), damit es sich wie eine echte App anfühlt.
function Splash() {
  const [logoOk, setLogoOk] = useState(true);
  return (
    <div className="app-splash min-h-screen min-h-svh grid place-items-center">
      <div className="flex flex-col items-center">
        <div className="splash-mark relative grid place-items-center h-28 w-28">
          <svg className="splash-ring absolute inset-0" viewBox="0 0 112 112" aria-hidden="true"><circle cx="56" cy="56" r="52" /></svg>
          {logoOk ? (
            <img src="/logo.png" alt="DBZ" className="splash-logo" onError={() => setLogoOk(false)} />
          ) : (
            <span className="font-display text-2xl text-[#f7f4e8]">DBZ</span>
          )}
        </div>
        <div className="splash-text text-center">
          <div className="splash-title">Deen Bildungszentrum</div>
          <div className="splash-dots mt-2.5 flex justify-center gap-1.5" aria-label="wird geladen"><i /><i /><i /></div>
        </div>
      </div>
    </div>
  );
}

function Protected({ children, roles }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Splash />;
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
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

// Häufig genutzte Seiten nach dem Start im Leerlauf vorladen: der erste
// Wechsel dorthin braucht dann auf dem Handy keinen Ladebildschirm mehr.
if (typeof window !== 'undefined') {
  const preload = () => [
    // Startseite zuerst: wird direkt nach dem Anmelden gebraucht (lädt, während man das Passwort tippt).
    () => import('./pages/Dashboard.jsx'), () => import('./pages/Mehr.jsx'),
    () => import('./pages/Nachrichten.jsx'), () => import('./pages/Aufgaben.jsx'), () => import('./pages/Kalender.jsx'),
    () => import('./pages/Benachrichtigungen.jsx'), () => import('./pages/Ankuendigungen.jsx'), () => import('./pages/Materialien.jsx'),
    () => import('./pages/Unterricht.jsx'), () => import('./pages/Klassenliste.jsx'), () => import('./pages/AufgabeDetail.jsx'),
    () => import('./pages/QuranReader.jsx'),
  ].forEach((load, i) => setTimeout(() => load().catch(() => {}), 200 * i));
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 2500));
  window.addEventListener('load', () => idle(preload), { once: true });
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
    if (!user) return undefined;
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
    const cancel = window.cancelIdleCallback || clearTimeout;
    let n = 0;
    const id = idle(() => {
      (WARM[user.role] || []).map((p) => (p === CAL ? calendarUrl(monthGrid(new Date())) : p)).forEach((p) => setTimeout(() => {
        api.get(p).then((d) => {
          // Unterricht: auch die Anwesenheit der ersten Sitzung, damit die Seite komplett sofort steht.
          if (p === '/sessions/today' && d?.sessions?.[0]) api.get(`/sessions/${d.sessions[0].id}/attendance`).catch(() => {});
        }).catch(() => {});
      }, 250 * n++));
    }, { timeout: 1500 });
    return () => cancel(id);
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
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
        <Route path="/korrektur" element={<Protected roles={MANAGERS}><Korrektur /></Protected>} />
        <Route path="/abgaben" element={<Protected roles={ADMINS}><Abgaben /></Protected>} />
        <Route path="/verhalten" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Verhalten /></Protected>} />
        <Route path="/strafen" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Strafen /></Protected>} />
        <Route path="/regeln" element={<Protected roles={['klassenlehrer', 'vertretung', 'super_admin', 'leitung', 'schueler', 'klassensprecher', 'eltern']}><Regeln /></Protected>} />
        <Route path="/klassenliste" element={<Protected roles={MANAGERS}><Klassenliste /></Protected>} />
        <Route path="/leitung" element={<Protected roles={ADMINS}><Leitung /></Protected>} />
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
