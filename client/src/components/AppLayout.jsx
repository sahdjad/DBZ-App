import { useSimpleMode, useTabFallback, setTabFallback, usingWebTabs } from '../lib/simpleMode.js';
import { useState, useEffect, useRef, createContext, useContext } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { startUpdateWatcher, applyUpdate } from '../lib/update.js';
import { attachScrollFeel } from '../lib/scroll.js';
import { pushOptedOut, getPushState, enablePush, iosNeedsInstall } from '../lib/push.js';
import {
  House,
  CircleEllipsis,
  BookOpen,
  QrCode,
  CalendarCheck,
  CalendarX,
  CalendarDays,
  ClipboardList,
  ClipboardCheck,
  CheckSquare,
  Users2,
  Bell,
  UserCog,
  Menu,
  X,
  LogOut,
  BookMarked,
  Share2,
  Sparkles,
  FileText,
  GraduationCap,
  Star,
  Megaphone,
  FolderOpen,
  Book,
  MessagesSquare,
  Scale,
  Gauge,
  ChevronsUpDown,
  Check,
  Info,
  LifeBuoy,
  ChevronLeft,
  ChevronRight,
  Settings,
  ScrollText,
  Trophy,
  Presentation,
  BellOff,
  PanelLeft,
  Pin,
  PinOff,
} from 'lucide-react';
import { useAuth } from '../lib/AuthContext.jsx';
import { api } from '../lib/api.js';
import { Avatar, Spinner, CountBadge, useToast } from './ui.jsx';
import PullToRefresh from './PullToRefresh.jsx';
import { requestRefresh } from '../lib/refresh.js';
import { springStep, springAtRest, project, clampRubber, stretch, nearestIndex } from '../lib/liquid.js';
import { haptic } from '../lib/haptics.js';
import { isNativeShell, nativeTabsPayload, setNativeTabs, hideNativeTabs, activeTabIndex } from '../lib/nativeTabBar.js';
import { menuMatches } from '../lib/menuSearch.js';
import { GuideGate } from './GuideTour.jsx';

// Rollen-abhängige Navigation (docs/INFORMATION_ARCHITECTURE.md).
const ITEMS = {
  dashboard: { to: '/dashboard', label: 'Start', icon: House },
  ankuendigungen: { to: '/ankuendigungen', label: 'Ankündigungen', icon: Megaphone },
  nachrichten: { to: '/nachrichten', label: 'Nachrichten', icon: MessagesSquare },
  aufgaben: { to: '/aufgaben', label: 'Aufgaben', icon: BookOpen },
  checkin: { to: '/checkin', label: 'Einchecken', icon: QrCode },
  unterricht: { to: '/unterricht', label: 'Unterricht', icon: Presentation },
  klassenliste: { to: '/klassenliste', label: 'Klassenliste', icon: Users2 },
  schulbetrieb: {to:'/schulbetrieb',label:'Schulbetrieb',icon:Gauge},
  leitung: { to: '/leitung', label: 'Leitung', icon: Gauge },
  kalender: { to: '/kalender', label: 'Kalender', icon: CalendarDays },
  schulplan: { to: '/schulplan', label: 'Schulplan', icon: CalendarCheck },
  anwesenheit: { to: '/anwesenheit', label: 'Anwesenheit', icon: CalendarCheck },
  abwesenheit: { to: '/abwesenheit', label: 'Abwesenheit melden', icon: CalendarX },
  entschuldigungen: { to: '/entschuldigungen', label: 'Entschuldigungen', icon: ClipboardCheck },
  korrektur: { to: '/korrektur', label: 'Korrektur', icon: CheckSquare },
  abgaben: { to: '/abgaben', label: 'Abgaben', icon: CheckSquare },
  verhalten: { to: '/verhalten', label: 'Verhalten', icon: Sparkles },
  strafen: { to: '/strafen', label: 'Strafen', icon: Scale },
  regeln: { to: '/regeln', label: 'Regeln & Katalog', icon: ScrollText },
  quran: { to: '/quran', label: "Qur'an", icon: Book },
  hifz: { to: '/hifz', label: "Hifz & Muraja'ah", icon: Star },
  materialien: { to: '/materialien', label: 'Materialien', icon: FolderOpen },
  pruefungen: { to: '/pruefungen', label: 'Prüfungen', icon: GraduationCap },
  berichte: { to: '/berichte', label: 'Zeugnisse', icon: FileText },
  quiz:{to:'/quiz',label:'Klassenquiz',icon:Trophy},
  aktivitaeten: { to: '/aktivitaeten', label: 'Aktivitäten', icon: Trophy },
  protokolle: { to: '/protokolle', label: 'Protokolle', icon: ClipboardList },
  admin: { to: '/admin', label: 'Verwaltung', icon: UserCog },
  benachrichtigungen: { to: '/benachrichtigungen', label: 'Benachrichtigungen', icon: Bell },
  dbzonline: { to: '/dbz-online', label: 'DBZ Online', icon: Share2 },
  konto: { to: '/konto', label: 'Konto & Einstellungen', icon: Settings },
  hilfe: { to: '/hilfe', label: 'Hilfe & Anleitung', icon: LifeBuoy },
  mehr: { to: '/mehr', label: 'Mehr', icon: CircleEllipsis },
};

// Gruppen für „Mehr“ und die Seitenleiste am Computer.
const GROUP_ORDER = ['Kommunikation', 'Unterricht', 'Lernen', 'Verhalten & Regeln', 'Verwaltung', 'App'];
const NAV_GROUPS = {
  '/ankuendigungen': 'Kommunikation', '/nachrichten': 'Kommunikation', '/benachrichtigungen': 'Kommunikation',
  '/unterricht': 'Unterricht', '/klassenliste': 'Unterricht', '/checkin': 'Unterricht',
  '/anwesenheit': 'Unterricht', '/abwesenheit': 'Unterricht', '/kalender': 'Unterricht',
  '/korrektur': 'Unterricht', '/abgaben': 'Unterricht', '/entschuldigungen': 'Unterricht', '/protokolle': 'Unterricht',
  '/aufgaben': 'Unterricht', '/schulplan':'Unterricht',
  '/quran': 'Lernen', '/hifz': 'Lernen', '/pruefungen': 'Lernen',
  '/quiz':'Lernen','/materialien': 'Lernen', '/berichte': 'Lernen', '/aktivitaeten': 'Lernen',
  '/verhalten': 'Verhalten & Regeln', '/strafen': 'Verhalten & Regeln', '/regeln': 'Verhalten & Regeln',
  '/admin': 'Verwaltung', '/leitung': 'Verwaltung','/schulbetrieb':'Verwaltung', '/dbz-online': 'Verwaltung',
  '/konto': 'App', '/hilfe': 'App',
};

function navForRole(role) {
  const k = (...keys) => keys.map((key) => ITEMS[key]);
  switch (role) {
    case 'schueler':
    case 'klassensprecher':
      return k(
        'dashboard',
        'ankuendigungen', 'nachrichten', 'benachrichtigungen',
        'aufgaben', 'checkin', 'kalender', 'anwesenheit', 'abwesenheit', 'protokolle',
        'quran', 'hifz', 'pruefungen', 'materialien', 'berichte', 'aktivitaeten','quiz',
        'verhalten', 'strafen', 'regeln',
        'dbzonline', 'hilfe', 'konto',
      );
    case 'klassenlehrer':
    case 'vertretung':
      return k(
        'dashboard',
        'ankuendigungen', 'nachrichten', 'benachrichtigungen',
        'unterricht', 'schulbetrieb', 'klassenliste', 'aufgaben', 'korrektur', 'entschuldigungen', 'kalender', 'anwesenheit', 'protokolle',
        'quran', 'hifz', 'pruefungen', 'materialien', 'berichte', 'aktivitaeten','quiz',
        'verhalten', 'strafen', 'regeln',
        'dbzonline', 'hilfe', 'konto',
      );
    case 'eltern':
      return k(
        'dashboard',
        'ankuendigungen', 'nachrichten', 'benachrichtigungen',
        'aufgaben', 'kalender', 'abwesenheit',
        'quran', 'hifz', 'pruefungen', 'materialien', 'berichte', 'aktivitaeten',
        'verhalten', 'strafen', 'regeln',
        'dbzonline', 'hilfe', 'konto',
      );
    case 'super_admin':
    case 'leitung':
      // Leitung/Admin unterrichten nicht selbst: statt "Korrektur" nur
      // "Abgaben" (ansehen), Entschuldigungen nur einsehen, alles nach Klassen
      // geordnet. "Unterricht" = Tagesüberblick + gemeinsamer Schultag.
      return k(
        'dashboard', 'leitung',
        'ankuendigungen', 'nachrichten', 'benachrichtigungen',
        'unterricht', 'schulbetrieb', 'klassenliste', 'anwesenheit', 'kalender', 'abgaben', 'entschuldigungen', 'protokolle', 'aktivitaeten','quiz','berichte',
        'strafen', 'regeln',
        'admin', 'dbzonline',
        'hilfe', 'konto',
      );
    default:
      return k('dashboard', 'benachrichtigungen', 'hilfe', 'konto');
  }
}

// Untere Leiste: die täglich gebrauchten Bereiche der Rolle, Rest unter „Mehr“.
function tabsForRole(role) {
  const t = (...keys) => keys.map((key) => ITEMS[key]);
  switch (role) {
    case 'schueler':
    case 'klassensprecher':
      return t('dashboard', 'aufgaben', 'quran', 'nachrichten', 'mehr');
    case 'klassenlehrer':
    case 'vertretung':
      return t('dashboard', 'unterricht', 'aufgaben', 'nachrichten', 'mehr');
    case 'eltern':
      return t('dashboard', 'kalender', 'nachrichten', 'mehr');
    case 'super_admin':
    case 'leitung':
      return t('dashboard', 'leitung', 'admin', 'nachrichten', 'mehr');
    default:
      return t('dashboard', 'benachrichtigungen', 'mehr');
  }
}
const SHORT_TAB_LABEL = { '/admin': 'Admin', '/nachrichten': 'Post', '/unterricht': 'Stunden' };
const TAB_LABEL = { '/admin': 'Verwaltung', '/quran': "Qur'an" };

// Gruppierte Navigation (für „Mehr“ und Seitenleiste).
export function searchNav(items, query) {
  return menuMatches(items, query, NAV_GROUPS);
}

export function groupNav(items) {
  const map = new Map();
  for (const it of items) {
    const g = NAV_GROUPS[it.to];
    if (!g) continue;
    if (!map.has(g)) map.set(g, []);
    map.get(g).push(it);
  }
  return GROUP_ORDER.filter((g) => map.has(g)).map((g) => ({ group: g, items: map.get(g) }));
}

// Navigationsdaten für Seiten innerhalb des Layouts (z. B. „Mehr“).
const NavContext = createContext({ items: [], tabs: [], badges: {}, openAccounts: () => {} });
export const useNav = () => useContext(NavContext);

function Brand({ compact = false }) {
  const [logoOk, setLogoOk] = useState(true);
  const logo = logoOk ? (
    <img
      src="/logo.png"
      alt="DBZ"
      className={`${compact ? 'h-10 w-10' : 'h-10 w-10'} shrink-0 rounded-xl object-contain bg-[#fbf8ee] p-1`}
      onError={() => setLogoOk(false)}
    />
  ) : (
    <span className="grid place-items-center h-10 w-10 rounded-xl bg-white/10 text-white">
      <BookMarked size={20} strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
  if (compact) return <div className="grid place-items-center pt-4 pb-3">{logo}</div>;
  return (
    <div className="flex items-center gap-3 px-4 pt-5 pb-4">
      {logo}
      <div className="leading-tight min-w-0">
        <div className="text-[1.0625rem] font-semibold text-ivory">DBZ</div>
        <div className="text-caption text-sage-muted truncate">Deen Bildungszentrum</div>
      </div>
    </div>
  );
}

// Ungelesen-Zähler je Navigationspunkt.
export function badgeFor(to, badges) {
  if (to === '/nachrichten') return badges.messages;
  if (to === '/ankuendigungen') return badges.announcements;
  if (to === '/benachrichtigungen') return badges.total;
  // Alle anderen Bereiche (Korrektur, Aufgaben, Protokolle, Entschuldigungen …):
  // ungelesene Benachrichtigungen, die dorthin führen.
  return badges.byRoute?.[to] || 0;
}

const SideCount = ({ n }) => (n > 0
  ? <span className="min-w-[1.25rem] h-5 px-1.5 grid place-items-center rounded-full bg-white/90 text-[#07382E] text-caption font-semibold font-mono">{n > 99 ? '99+' : n}</span>
  : null);

// Volle Seitenleiste (iPad quer, Mac): gruppiert, ruhig, aktive Zeile hell.
function SideNav({ items, badges, onNavigate }) {
  const [query, setQuery] = useState('');
  const matches = searchNav(items, query);
  const groups = groupNav(matches);
  const top = matches.filter((i) => !NAV_GROUPS[i.to]);
  const row = ({ to, label, icon: Icon }) => (
    <NavLink
      key={to}
      to={to}
      onClick={onNavigate}
      className={({ isActive }) =>
        [
          'flex items-center gap-3 px-3 min-h-11 rounded-lg text-subhead transition-colors duration-150 focus-visible:ring-offset-0',
          isActive ? 'bg-white/[0.13] text-ivory font-semibold' : 'text-sage hover:text-ivory hover:bg-white/[0.06]',
        ].join(' ')
      }
    >
      <Icon size={18} strokeWidth={1.9} aria-hidden="true" className="shrink-0 opacity-90" />
      <span className="flex-1 truncate">{label}</span>
      <SideCount n={badgeFor(to, badges)} />
    </NavLink>
  );
  return (
    <nav className="dbz-scroll flex-1 px-3 pb-6 overflow-y-auto overscroll-contain" aria-label="Hauptmenü">
      <input type="search" aria-label="Menü durchsuchen" placeholder="Menü durchsuchen" value={query} onChange={e=>setQuery(e.target.value)}
        className="w-full min-h-11 bg-white/10 rounded-xl px-3 mb-3 text-white placeholder:text-white/70 focus-visible:outline-white"/>
      {!matches.length && <p role="status" className="px-3 text-sm">Kein Menüpunkt gefunden.</p>}
      <div className="space-y-0.5">{top.map(row)}</div>
      {groups.map((g) => (
        <div key={g.group} className="mt-5">
          <div className="px-3 pb-1.5 text-caption font-semibold text-sage-muted" role="presentation">{g.group}</div>
          <div className="space-y-0.5">{g.items.map(row)}</div>
        </div>
      ))}
    </nav>
  );
}

// Schmale Leiste (iPad hochkant, eingeklappte Seitenleiste am Mac): die
// Hauptbereiche der Rolle untereinander mit Beschriftung, „Mehr“ öffnet die
// vollständige Navigation.
function Rail({ tabs, badges, pathname, onMore }) {
  const section = `/${pathname.split('/')[1] || ''}`;
  const inTabs = tabs.some((t) => t.to === section);
  return (
    <nav className="flex-1 flex flex-col items-stretch gap-1 px-2 overflow-y-auto" aria-label="Bereiche">
      {tabs.map(({ to, label, icon: Icon }) => {
        const isMore = to === '/mehr';
        const active = isMore ? !inTabs : section === to;
        const count = isMore ? badges.linkedTotal || 0 : badgeFor(to, badges);
        const cls = [
          'relative flex flex-col items-center gap-1 rounded-xl py-2.5 px-1 transition-colors duration-150 focus-visible:ring-offset-0',
          active ? 'bg-white/[0.13] text-ivory' : 'text-sage hover:text-ivory hover:bg-white/[0.06]',
        ].join(' ');
        const inner = (
          <>
            <span className="relative">
              <Icon size={22} strokeWidth={active ? 2.1 : 1.8} aria-hidden="true" />
              {count > 0 && <span className="absolute -top-1.5 -right-2.5 min-w-[18px] h-[18px] px-1 grid place-items-center rounded-full bg-[#BB3036] text-white text-[11px] font-semibold font-mono">{count > 99 ? '99+' : count}</span>}
            </span>
            <span className={`text-[11px] leading-tight text-center ${active ? 'font-semibold' : 'font-medium'}`}>{TAB_LABEL[to] || label}</span>
          </>
        );
        return isMore
          ? <button key={to} type="button" onClick={onMore} className={cls} aria-label="Alle Bereiche">{inner}</button>
          : <NavLink key={to} to={to} className={cls} aria-current={active ? 'page' : undefined}>{inner}</NavLink>;
      })}
    </nav>
  );
}

// App-Symbol-Badge (Home-Bildschirm) setzen/entfernen – best-effort.
function setAppBadge(n) {
  try {
    if (n > 0) navigator.setAppBadge?.(n);
    else navigator.clearAppBadge?.();
  } catch { /* nicht unterstützt */ }
}

// Seitenleiste am Mac/iPad: Standard „automatisch“ – sie ist ausgeblendet,
// damit der Inhalt (Qur'an, Chat …) den ganzen Platz bekommt, und gleitet per
// Knopf oben links herein. Wer sie dauerhaft möchte, heftet sie an (pro Gerät).
const readSideMode = () => { try { return localStorage.getItem('dbz-sidebar-mode') || (window.matchMedia('(min-width: 1200px)').matches ? 'pinned' : 'auto'); } catch { return 'auto'; } };

export default function AppLayout({ children, title, back, actions, mobileTitleAction, wide = false }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [accountOpen, setAccountOpen] = useState(false);
  const [drawer, setDrawer] = useState(false); // volle Navigation als Overlay (iPad/Mac)
  const [drawerOut, setDrawerOut] = useState(false); // gleitet gerade hinaus
  const closeDrawer = () => { setDrawerOut(true); setTimeout(() => { setDrawer(false); setDrawerOut(false); }, 220); };
  const [sideMode, setSideModeState] = useState(readSideMode);
  const setSideMode = (v) => { setSideModeState(v); try { localStorage.setItem('dbz-sidebar-mode', v); } catch { /* egal */ } };
  const pinned = sideMode === 'pinned';
  const collapsed = false; // angeheftet: volle Leiste (Mac/iPad quer), schmale Leiste (iPad hochkant)
  // Breite der Seitenleiste für schwebende Leisten (Auswahl, Aufnahme) bereitstellen.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--dbz-side-md', pinned ? '5.5rem' : '0px');
    root.style.setProperty('--dbz-side-lg', pinned ? '17rem' : '0px');
  }, [pinned]);
  // Esc schließt die eingeblendete Seitenleiste.
  useEffect(() => {
    if (!drawer) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') closeDrawer(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer]);
  const [badges, setBadges] = useState({ messages: 0, announcements: 0, total: 0 });
  const scrollRef = useRef(null);
  const pageRef = useRef(null);
  const headerRef = useRef(null);
  // Großer Titel (iOS): oben steht der Titel groß über dem Inhalt; erst beim
  // Scrollen erscheint er klein in der Glas-Kopfzeile.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const on = () => setScrolled(el.scrollTop > 36);
    on();
    el.addEventListener('scroll', on, { passive: true });
    return () => el.removeEventListener('scroll', on);
  }, []);
  // Höhe der schwebenden Kopfzeile für den Abstand oben im Inhalt.
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return undefined;
    const root = document.documentElement;
    const set = () => root.style.setProperty('--dbz-header-h', `${Math.ceil(el.getBoundingClientRect().height)}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Eigener Scroll-Bereich für den Hauptinhalt (unabhängig von der Seitenleiste)
  // mit weichem Verhalten & Rand-Abfedern.
  useEffect(() => attachScrollFeel(scrollRef.current), []);

  useEffect(() => {
    let alive = true;
    const refresh = () =>
      api
        .get('/badges')
        .then((d) => {
          if (!alive) return;
          const b = { messages: d.messages || 0, announcements: d.announcements || 0, total: d.total || 0, byRoute: d.byRoute || {}, linkedTotal: d.linkedTotal || 0, grandTotal: d.grandTotal ?? (d.total || 0) };
          setBadges(b);
          // App-Symbol-Badge zählt ALLE Konten der Person (auch verknüpfte).
          setAppBadge(b.grandTotal);
        })
        .catch(() => {});
    // Bereich geöffnet -> seine Meldungen gelten als gelesen, danach Zahlen holen.
    const section = `/${pathname.split('/')[1] || ''}`;
    api.post('/notifications/read-route', { route: section }).catch(() => {}).finally(refresh);
    // Neu berechnen bei: Lesen/Änderung, Fensterfokus, Sichtbarkeit, Push, Intervall.
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('dbz:notifications', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    const iv = setInterval(refresh, 45000);
    return () => {
      alive = false;
      window.removeEventListener('dbz:notifications', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(iv);
    };
  }, []);
  const unread = badges.total;

  useEffect(() => {
    if (!drawer) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') closeDrawer(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawer]);

  const items = [...navForRole(user?.role), ITEMS.schulplan];
  const tabs = tabsForRole(user?.role);
  const section = `/${pathname.split('/')[1] || ''}`;
  const isTabRoot = tabs.some((t) => t.to === pathname) || pathname === '/mehr';
  // Unterseiten (alles, was nicht direkt ein Reiter ist) bekommen „Zurück“.
  const showBack = back !== false && (Boolean(back) || !isTabRoot);
  // Ab iPad ist die Navigation immer sichtbar: „Zurück“ dort nur auf
  // Detailseiten (z. B. /aufgaben/123) oder wenn die Seite es ausdrücklich will.
  const deep = pathname.split('/').filter(Boolean).length > 1;
  const backOnlyPhone = showBack && !deep && !back;
  const goBack = () => {
    if (typeof back === 'function') return back();
    if (typeof back === 'string') return navigate(back);
    if (window.history.state?.idx > 0) return navigate(-1);
    const tab = tabs.find((t) => t.to === section);
    return navigate(tab ? tab.to : '/mehr');
  };

  // Safari übernimmt seine eigene Randgeste. In der App entspricht sie der sichtbaren Zurück-Taste.
  const edge=useRef(null);
  const beginEdge=e=>{
    edge.current=null;
    if(!isNativeShell()||!showBack||drawer||accountOpen||window.innerWidth>=768||e.touches.length!==1||
       e.target.closest('button,a,input,select,textarea,canvas,video,[role="dialog"],[contenteditable]')||
       document.querySelector('[aria-modal="true"]'))return;
    const t=e.touches[0];
    if(t.clientX<22)edge.current={x:t.clientX,y:t.clientY,at:Date.now(),path:pathname};
  };
  const endEdge=e=>{
    const a=edge.current,t=e.changedTouches[0];edge.current=null;
    if(!a||!t||e.touches.length||a.path!==pathname||Date.now()-a.at>750||e.defaultPrevented)return;
    if(t.clientX-a.x>90&&Math.abs(t.clientY-a.y)<40)goBack();
  };
  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const nav = { items, tabs, badges, openAccounts: () => setAccountOpen(true), logout: handleLogout };

  const accountButton = (compact) => (
    <button
      type="button"
      onClick={() => setAccountOpen((v) => !v)}
      className={`w-full flex items-center gap-3 rounded-xl hover:bg-white/[0.06] transition-colors focus-visible:ring-offset-0 ${compact ? 'justify-center p-2' : 'px-2 py-2'}`}
      aria-label="Konto und Rolle"
      aria-expanded={accountOpen}
    >
      <span className="relative">
        <Avatar name={user?.name} size={compact ? 38 : 36} light />
        {badges.linkedTotal > 0 && <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[#BB3036] ring-2 ring-[rgb(var(--header-bg))]" />}
      </span>
      {!compact && (
        <>
          <div className="leading-tight min-w-0 flex-1 text-left">
            <div className="text-subhead text-ivory font-medium truncate" data-noi18n>{user?.name}</div>
            <div className="text-caption text-sage-muted truncate">{user?.roleLabel}</div>
          </div>
          <ChevronsUpDown size={16} className="text-sage-muted shrink-0" aria-hidden="true" />
        </>
      )}
    </button>
  );

  return (
    <NavContext.Provider value={nav}>
    <div className={`app-h flex bg-bg overflow-hidden ${isNativeShell() ? "" : "dbz-web-layout"}`}>
      {/* Angeheftet – iPad hochkant (md): schmale Leiste */}
      {pinned && <aside className="hidden md:flex lg:hidden w-[5.5rem] shrink-0 app-h">
        <div className="nav-surface nav-glass flex flex-col h-full w-full" style={{ paddingTop: 'calc(env(safe-area-inset-top) + var(--dbz-edge, 0px))' }}>
          <Brand compact />
          <Rail tabs={tabs} badges={badges} pathname={pathname} onMore={() => setDrawer(true)} />
          <div className="shrink-0 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] border-t border-white/10">{accountButton(true)}</div>
        </div>
      </aside>}

      {/* Angeheftet – iPad quer / Mac (lg): volle Seitenleiste */}
      {pinned && <aside className="hidden lg:flex shrink-0 app-h w-[17rem]">
        <div className="nav-surface nav-glass flex flex-col h-full w-full" style={{ paddingTop: 'calc(env(safe-area-inset-top) + var(--dbz-edge, 0px))' }}>
          {collapsed ? (
            <>
              <Brand compact />
              <Rail tabs={tabs} badges={badges} pathname={pathname} onMore={() => setDrawer(true)} />
              <div className="shrink-0 p-2 border-t border-white/10">{accountButton(true)}</div>
            </>
          ) : (
            <>
              <Brand />
              <SideNav items={items} badges={badges} />
              <div className="shrink-0 p-2.5 border-t border-white/10">{accountButton(false)}</div>
            </>
          )}
        </div>
      </aside>}

      {/* Vollständige Navigation als Overlay (aus der schmalen Leiste) */}
      {drawer && (
        <div className="fixed inset-0 z-50 hidden md:block" role="dialog" aria-modal="true" aria-label="Alle Bereiche">
          <div className={`dbz-backdrop absolute inset-0 bg-black/25 backdrop-blur-[2px] ${drawerOut ? 'dbz-fade-out' : ''}`} onClick={closeDrawer} />
          <div className={`absolute inset-y-0 left-0 w-[19rem] max-w-[85vw] shadow-float ${drawerOut ? 'dbz-drawer-out' : 'dbz-drawer'}`}>
            <div className="nav-surface nav-glass flex flex-col h-full" style={{ paddingTop: 'calc(env(safe-area-inset-top) + var(--dbz-edge, 0px))' }}>
              <div className="flex items-center justify-between pr-3">
                <Brand />
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => { setSideMode('pinned'); setDrawer(false); }} className="hidden md:grid place-items-center h-9 w-9 rounded-full text-sage hover:bg-white/[0.08]" aria-label="Seitenleiste anheften" title="Seitenleiste anheften"><Pin size={17} /></button>
                  <button type="button" onClick={closeDrawer} className="grid place-items-center h-9 w-9 rounded-full text-sage hover:bg-white/[0.08]" aria-label="Schließen"><X size={18} /></button>
                </div>
              </div>
              <SideNav items={items} badges={badges} onNavigate={closeDrawer} />
              <div className="shrink-0 p-2.5 border-t border-white/10 pb-[max(0.625rem,env(safe-area-inset-bottom))]" onClick={closeDrawer}>{accountButton(false)}</div>
            </div>
          </div>
        </div>
      )}

      <div className="relative flex-1 min-w-0 flex flex-col app-h">
        {/* Kopfzeile: grünes Glas, schwebt über dem Inhalt (der Inhalt gleitet
            darunter durch) und geht nahtlos unter die Statusleiste (Uhrzeit/Akku). */}
        <header ref={headerRef} className="nav-surface nav-glass absolute top-0 inset-x-0 z-20" style={{ paddingTop: 'calc(env(safe-area-inset-top) + var(--dbz-edge, 0px))' }}>
          <div className="flex items-center gap-1 h-[3.25rem] px-2 md:px-4 lg:px-6">
            {pinned ? (
              <button type="button" onClick={() => setSideMode('auto')} className="hidden md:grid place-items-center h-11 w-11 -ml-1 mr-1 rounded-lg text-sage hover:text-ivory hover:bg-white/[0.08]" aria-label="Seitenleiste lösen (automatisch ausblenden)" title="Seitenleiste lösen">
                <PinOff size={18} strokeWidth={1.9} />
              </button>
            ) : (
              <button type="button" onClick={() => setDrawer(true)} className="hidden md:grid place-items-center h-11 w-11 -ml-1 mr-1 rounded-xl text-ivory/90 hover:text-ivory hover:bg-white/[0.08] active:scale-95 transition" aria-label="Seitenleiste einblenden" title="Seitenleiste einblenden">
                <PanelLeft size={20} strokeWidth={1.9} />
              </button>
            )}
            {showBack ? (
              <button onClick={goBack} className={`${backOnlyPhone ? 'flex md:hidden' : 'flex'} items-center h-11 min-w-[44px] pl-1 pr-2 -mr-1 text-ivory/95 active:opacity-50 rounded-lg hover:bg-white/[0.06]`} aria-label="Zurück">
                <ChevronLeft size={28} strokeWidth={2.2} />
              </button>
            ) : <span className="w-2 md:hidden" />}
            {!showBack && !scrolled && <div className="md:hidden flex items-center gap-2 text-white">
              <img src="/logo.png" alt="" className="w-9 h-9 rounded-xl bg-white object-contain p-1" />
              <span className="font-semibold tracking-tight text-[15px]">Deen Bildungszentrum</span>
            </div>}
            <h1 className={`flex-1 min-w-0 truncate text-ivory font-semibold transition-[opacity,transform] duration-300 ease-[cubic-bezier(.32,.72,0,1)] ${showBack ? 'text-[1.0625rem] md:text-title3' : 'text-[1.0625rem] md:text-title3 md:!opacity-100 md:!translate-y-0'} ${!showBack && !scrolled ? 'opacity-0 translate-y-1' : 'opacity-100'} ${backOnlyPhone ? 'md:pl-1' : ''}`}>{title}</h1>
            {actions}
            <NavLink to="/benachrichtigungen" className="relative grid place-items-center h-11 w-11 shrink-0 rounded-full text-ivory/90 hover:bg-white/[0.08] active:opacity-60" aria-label="Benachrichtigungen" title="Benachrichtigungen">
              <Bell size={22} strokeWidth={1.9} />
              {unread > 0 && (
                <span className="absolute top-1.5 right-1 min-w-[18px] h-[18px] px-1 grid place-items-center rounded-full bg-[#BB3036] text-white text-[11px] font-semibold font-mono ring-2 ring-[rgb(var(--header-bg)/0.9)]">
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </NavLink>
            <button type="button" onClick={() => setAccountOpen(true)} className={`${pinned ? 'md:hidden' : ''} relative grid place-items-center h-11 w-11 shrink-0 rounded-full active:opacity-60`} aria-label="Konto und Rolle">
              <Avatar name={user?.name} size={30} light />
              {badges.linkedTotal > 0 && <span className="absolute top-1.5 right-1 h-2.5 w-2.5 rounded-full bg-[#BB3036] ring-2 ring-[rgb(var(--header-bg))]" />}
            </button>
          </div>
        </header>

        {pathname === '/dashboard' && <GuideGate />}
        {/* Eigener Scroll-Container: scrollt unabhängig von der Navigation und
            beginnt unter der schwebenden Kopfzeile (--dbz-header-h). */}
        <main onTouchStart={beginEdge} onTouchCancel={()=>{edge.current=null}} onTouchEnd={endEdge} ref={scrollRef} className="dbz-scroll relative flex-1 overflow-y-auto overscroll-contain" style={{ paddingTop: 'var(--dbz-header-h, 0px)', scrollPaddingTop: 'var(--dbz-header-h, 0px)' }}>
          {/* Hülle ohne eigene Animation: wird beim Herunterziehen verschoben. */}
          <div ref={pageRef}>
            {user && !user.demo && <PushNudge user={user} />}
            <UpdateBanner />
            {user?.demo && (
              <div className="bg-status-late/12 text-status-late text-footnote px-4 py-1.5 text-center" role="note">
                Demo-Modus – nur zum Ausprobieren. Nichts wird gespeichert, es gibt keinen Zugriff auf echte Daten.
              </div>
            )}
            {!showBack && pathname !== '/dashboard' && (
              <div className="md:hidden flex items-center justify-between gap-2 px-4 pt-3 -mb-2">
                <div aria-hidden="true" className="dbz-mobile-title min-w-0 [overflow-wrap:anywhere] text-[2.125rem] leading-[1.1] font-bold tracking-[-0.022em] text-ivory">{title}</div>
                {mobileTitleAction}
              </div>
            )}
            <div key={pathname} data-route={pathname} className={`dbz-page px-4 sm:px-6 lg:px-8 xl:px-10 pt-5 md:pt-7 ${wide ? 'max-w-[90rem]' : 'max-w-6xl'} w-full mx-auto pb-[calc(var(--dbz-tabbar-h,0px)+2rem)] md:pb-14`}>{children}</div>
          </div>
          {/* nach dem Inhalt: attachScrollFeel nutzt das erste Kind */}
          <PullToRefresh scrollRef={scrollRef} contentRef={pageRef} onRefresh={requestRefresh} />
        </main>
      </div>

      <MobileTabBar scrollRef={scrollRef} tabs={tabs} badges={badges} pathname={pathname} />

      <AccountSwitcher open={accountOpen} onClose={() => setAccountOpen(false)} currentUser={user} onLogout={handleLogout} collapsed={collapsed} fromHeader={!pinned} />
    </div>
    </NavContext.Provider>
  );
}

// Untere Leiste – nur auf dem Handy. Fest am unteren Rand (wie WhatsApp),
// mattes Glas, Inhalt scrollt darunter durch; eine Linse gleitet weich zum
// aktiven Bereich (Liquid Touch). Symbole geben beim Drücken sofort nach.
function MobileTabBar({ scrollRef, tabs, badges, pathname }) {
  // Platz, den die Leiste unten belegt (inkl. Abstand zum Rand), als CSS-Variable
  // -- darauf sitzen z. B. die Seitenleiste im Qur'an, die Auswahlleiste und der
  // Aufnahme-Balken. Ab iPad ist die Leiste ausgeblendet (0).
  const simple = useSimpleMode();
  const fallback = useTabFallback();
  const native = isNativeShell() && !fallback && !simple;
  const navRef = useRef(null);
  const innerRef = useRef(null);
  const lensRef = useRef(null);
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    const el = navRef.current;
    if (!el) return undefined;
    const root = document.documentElement;
    const set = () => {
      const r = el.getBoundingClientRect();
      root.style.setProperty('--dbz-tabbar-h', `${r.height ? Math.ceil(r.height + (parseFloat(getComputedStyle(el).bottom) || 0)) : 0}px`);
    };
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    window.addEventListener('resize', set);
    return () => { ro.disconnect(); window.removeEventListener('resize', set); root.style.setProperty('--dbz-tabbar-h', '0px'); };
  }, [native]);
  const section = `/${pathname.split('/')[1] || ''}`;
  const inTabs = tabs.some((t) => t.to === section);
  const moreBadge = badges.linkedTotal || 0;
  // Aktiver Tab: der Bereich selbst; Seiten ohne eigenen Tab gehören zu „Mehr“.
  // (Vorher landete /mehr selbst auf Index 0 → die iOS-Leiste sprang auf „Start“ zurück.)
  const activeIndex = activeTabIndex(tabs, section, inTabs);
  const n = tabs.length || 1;
  const [hover, setHover] = useState(null); // Tab unter dem Finger beim Ziehen

  // Beim Tippen außerhalb der Tastatur darf die Leiste nicht vor dem
  // Loslassen über der soeben angetippten Schaltfläche erscheinen.
  useEffect(() => {
    const root = document.documentElement;
    const release = () => root.removeAttribute('data-dbz-finishing-input');
    // iOS 15.0–15.3 unterstützt :has() noch nicht. Auch nach Rückkehr
    // aus dem Hintergrund den Zustand anhand des aktuellen Fokus bestimmen.
    const focus = () => root.toggleAttribute('data-dbz-typing', !!document.activeElement?.matches(
      'textarea,input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=button],[type=submit]),[contenteditable=true]'
    ));
    const resume = () => { release(); focus(); };
    focus();
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', focus);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    const hold = () => {
      if (document.activeElement?.matches('input:not([type=checkbox],[type=radio],[type=range],[type=file]),textarea,[contenteditable=true]'))
        root.setAttribute('data-dbz-finishing-input', '');
    };
    document.addEventListener('pointerdown', hold, true);
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', release);
    return () => {
      release();
      root.removeAttribute('data-dbz-typing');
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', focus);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('pointerdown', hold, true);
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', release);
    };
  }, []);

  // In der iPhone-App: Apples echte Tab-Leiste (Liquid Glass) statt der Web-Leiste.

  const badgeKey = tabs.map((t) => (t.to === '/mehr' ? moreBadge : badgeFor(t.to, badges))).join(',');
  useEffect(() => {
    if (!native) return undefined;
    const root = document.documentElement;
    // Offene Dialoge/Blätter (aria-modal) und Vollbild-Ansichten wie der Chat (data-dbz-fullscreen) liegen in der Webansicht unter der nativen
    // Leiste – solange einer offen ist, tritt die Leiste zurück (HIG: Modal verdeckt Tabs).
    let timer;
    let request = 0;
    const invalidate = () => { clearTimeout(timer); request += 1; };
    let last = '';
    let sent = '';
    let raf = 0;
    const sync = (force) => {
      // Nur sichtbare Dialoge zählen (z. B. „hidden md:block“ ist auf dem Handy unsichtbar).
      const typing = document.activeElement?.matches('textarea, input:not([type=checkbox],[type=radio],[type=range],[type=file]), [contenteditable=true]');
      const modal = typing || root.hasAttribute('data-dbz-finishing-input') || [...document.querySelectorAll('[aria-modal="true"], [data-dbz-fullscreen]')].some((el) => el.getClientRects().length > 0);
      const dark = root.classList.contains('dark');
      const wide = window.innerWidth >= 768;
      const key = `${modal}|${dark}|${wide}`;
      if (!force && key === last) return;
      last = key;
      if (wide || modal) invalidate();
      if (wide) { sent = null; hideNativeTabs().catch(() => {}); root.style.setProperty('--dbz-tabbar-h', '0px'); return; }
      if (modal) { sent = null; hideNativeTabs().catch(() => {}); return; }
      const payload = { ...nativeTabsPayload(tabs, activeIndex, (t) => (t.to === '/mehr' ? moreBadge : badgeFor(t.to, badges)), (t) => TAB_LABEL[t.to] || t.label), dark };
      // Nichts Neues → nicht erneut an iOS schicken (jede Meldung setzt die Auswahl neu).
      const json = JSON.stringify(payload);
      if (json === sent && root.style.getPropertyValue('--dbz-tabbar-h')) return;
      sent = json;
      // Nur die aktuelle Anfrage darf Höhe oder Navigation verändern.
      invalidate();
      const id = request;
      const fail = () => {
        if (request !== id) return;
        invalidate();
        setTabFallback(true);
      };
      timer = setTimeout(fail, 1800);
      setNativeTabs(payload).then((r) => {
        if (request !== id) {
          // Ein verspäteter iOS-Aufruf kann die Leiste über der Ersatzleiste einblenden.
          if (usingWebTabs()) hideNativeTabs().catch(() => {});
          return;
        }
        clearTimeout(timer);
        const height = Math.ceil(Number(r?.height));
        if (!(height > 0 && height < window.innerHeight / 2)) { fail(); return; }
        root.style.setProperty('--dbz-tabbar-h', `${height}px`);
      }).catch(fail);
    };
    sync(true);
    const onResize = () => sync(true);
    const onFocus = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; sync(false); }); };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onFocus);
    // Höchstens einmal pro Bild prüfen – sonst läuft bei jeder Seitenänderung viel Arbeit
    // genau dann, wenn die Seite wechselt (fühlte sich beim Tippen „hängend“ an).
    const mo = new MutationObserver(() => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; sync(false); }); });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal', 'data-dbz-fullscreen'] });
    mo.observe(root, { attributes: true, attributeFilter: ['class', 'data-dbz-finishing-input'] });
    window.addEventListener('resize', onResize);
    return () => { invalidate(); document.removeEventListener('focusin', onFocus); document.removeEventListener('focusout', onFocus); mo.disconnect(); cancelAnimationFrame(raf); window.removeEventListener('resize', onResize); };
  }, [native, tabs.map((t) => t.to).join(','), activeIndex, badgeKey]);
  // Nach einem Neuladen kann die iOS-Leiste aus der letzten Ansicht noch
  // über den Web-Tasten liegen. Im einfachen Modus immer zuerst ausblenden.
  useEffect(() => {
    if (simple && isNativeShell()) hideNativeTabs().catch(() => {});
  }, [simple]);
  // Verschwindet die Web-Leiste (Abmelden, Anmeldeseite), verschwindet auch die native.
  useEffect(() => (native ? () => { hideNativeTabs().catch(() => {}); document.documentElement.style.setProperty('--dbz-tabbar-h', '0px'); } : undefined), [native]);
  useEffect(() => {
    if (!native) return undefined;
    const onSelect = (e) => {
      // Bei WebKit kann Event.path eine Liste von DOM-Knoten sein.
      const path = typeof e.path === 'string' ? e.path : e.detail?.path;
      if (tabs.some((tab) => tab.to === path)) navigate(path);
    };
    window.addEventListener('dbzTabSelect', onSelect);
    return () => window.removeEventListener('dbzTabSelect', onSelect);
  }, [native, navigate, tabs.map((t) => t.to).join(',')]);

  // --- Liquid Touch: Linse folgt dem Finger, dehnt sich wie ein Tropfen, hebt
  // sich beim Drücken an und schnappt federnd in den nächsten Tab (lib/liquid.js).
  const st = useRef({ x: 0, v: 0, target: 0, slot: 0, scale: 1, pressScale: 1, raf: 0, drag: null, suppress: false, ready: false });
  const reduce = simple || typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const render = () => {
    const s = st.current;
    const lens = lensRef.current;
    if (!lens) return;
    const { sx, sy } = stretch(reduce ? 0 : s.v);
    lens.style.width = `${s.slot}px`;
    lens.style.transform = `translate3d(${s.x}px,0,0) scale(${sx * s.scale},${sy * s.scale})`;
  };
  const animate = (target, opts = {}) => {
    const s = st.current;
    cancelAnimationFrame(s.raf);
    s.target = target;
    if (opts.v != null) s.v = opts.v;
    if (reduce) { s.x = target; s.v = 0; s.scale = s.pressScale; render(); return; }
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      const next = springStep(s, s.target, dt, opts);
      s.x = next.x; s.v = next.v;
      s.scale += (s.pressScale - s.scale) * Math.min(1, dt * 16);
      render();
      if (springAtRest(s, s.target) && Math.abs(s.scale - s.pressScale) < 0.002) { s.x = s.target; s.v = 0; s.scale = s.pressScale; render(); return; }
      s.raf = requestAnimationFrame(step);
    };
    s.raf = requestAnimationFrame(step);
  };
  // Breite eines Tabs messen; beim ersten Mal ohne Animation hinsetzen.
  useEffect(() => {
    const el = innerRef.current;
    if (!el) return undefined;
    const measure = () => {
      const s = st.current;
      s.slot = (el.clientWidth - 16) / n;
      if (!s.drag) { s.x = activeIndex * s.slot; s.target = s.x; }
      render();
      s.ready = true;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(st.current.raf); };
  }, [n, native]);
  // Aktiver Bereich hat gewechselt (Tippen, Zurück, Link) -> federnd hingleiten.
  useEffect(() => {
    const s = st.current;
    if (!s.ready || s.drag) return;
    animate(activeIndex * s.slot);
  }, [activeIndex]);

  const fingerX = (e) => {
    const r = innerRef.current.getBoundingClientRect();
    return e.clientX - r.left - 8 - st.current.slot / 2;
  };
  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const s = st.current;
    s.suppress = false;
    s.drag = { x0: e.clientX, moved: false, hist: [[e.clientX, e.timeStamp]], idx: activeIndex };
    s.pressScale = 1.12; // Tropfen hebt sich
    animate(clampRubber(fingerX(e), 0, (n - 1) * s.slot, s.slot), { response: 0.3, damping: 0.85 });
  };
  const onPointerMove = (e) => {
    const s = st.current;
    const d = s.drag;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientX - d.x0) > 8) {
      d.moved = true;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* egal */ }
    }
    if (!d.moved) return;
    d.hist.push([e.clientX, e.timeStamp]);
    if (d.hist.length > 6) d.hist.shift();
    const [x0, t0] = d.hist[0];
    const v = ((e.clientX - x0) / Math.max(1, e.timeStamp - t0)) * 1000;
    cancelAnimationFrame(s.raf);
    s.x = clampRubber(fingerX(e), 0, (n - 1) * s.slot, s.slot); // 1:1 mit dem Finger
    s.v = v;
    s.scale = s.pressScale;
    render();
    const idx = nearestIndex(s.x, s.slot, n);
    if (idx !== d.idx) { d.idx = idx; setHover(idx); haptic(); }
  };
  const release = (e, cancelled) => {
    const s = st.current;
    const d = s.drag;
    if (!d) return;
    s.drag = null;
    s.pressScale = 1;
    setHover(null);
    if (d.moved && !cancelled) {
      s.suppress = true; // der folgende Klick soll nicht noch einmal navigieren
      const idx = nearestIndex(s.x + project(s.v) * 0.35, s.slot, n);
      animate(idx * s.slot, { v: s.v });
      if (idx !== activeIndex) { haptic(); navigate(tabs[idx].to); }
      return;
    }
    // Tippen: der Link navigiert gleich; die Linse gleitet schon zum angetippten Tab.
    animate((cancelled ? activeIndex : nearestIndex(fingerX(e), s.slot, n)) * s.slot);
  };

  if (native) return null;
  return (
    <nav
      ref={navRef}
      className="dbz-tabbar md:hidden fixed inset-x-0 bottom-0 z-30"
      style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 0.25rem)' }}
      aria-label="Bereiche"
    >
      <div
        ref={innerRef}
        className="relative flex px-[8px] pt-1.5 pb-1 touch-none"
        onPointerDown={simple ? undefined : onPointerDown}
        onPointerMove={simple ? undefined : onPointerMove}
        onPointerUp={(e) => release(e, false)}
        onPointerCancel={(e) => release(e, true)}
      >
        <span ref={lensRef} aria-hidden="true" className="dbz-tab-lens absolute left-[8px] top-1.5 bottom-1 rounded-[1.1rem] origin-center will-change-transform" />
        {tabs.map(({ to, label, icon: Icon }, i) => {
          const active = hover != null ? i === hover : i === activeIndex;
          const count = to === '/mehr' ? moreBadge : badgeFor(to, badges);
          return (
            <NavLink
              key={to}
              to={to}
              draggable={false}
              onClick={(e) => {
                if (!simple && st.current.suppress) { e.preventDefault(); st.current.suppress = false; return; }
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                if (pathname === to && !location.search && !location.hash) {
                  e.preventDefault();
                  if (scrollRef.current) scrollRef.current.scrollTop = 0;
                }
              }}
              aria-current={i === activeIndex ? 'page' : undefined}
              className={[
                'dbz-tab relative z-[1] flex-1 min-w-0 flex flex-col items-center gap-[3px] pt-[6px] pb-[5px] rounded-[1.1rem] transition-colors duration-200',
                active ? 'text-mint dark:text-mint' : 'text-[rgb(var(--tab-inactive))]',
              ].join(' ')}
            >
              <span className={`relative transition-transform duration-300 ease-[cubic-bezier(.32,.72,0,1)] ${hover === i ? 'scale-[1.15]' : ''}`}>
                <Icon size={24} strokeWidth={active ? 2.1 : 1.75} fill={active ? 'currentColor' : 'none'} fillOpacity={active ? 0.16 : 0} aria-hidden="true" />
                {count > 0 && (
                  <span className="dbz-tab-badge absolute -top-1.5 -right-3 min-w-[19px] h-[19px] px-[5px] grid place-items-center rounded-full bg-[#BB3036] text-white text-[11px] font-semibold tabular-nums">
                    {count > 99 ? '99+' : count}
                  </span>
                )}
              </span>
              <span className={`text-[11px] leading-none truncate max-w-full ${active ? 'font-semibold' : 'font-medium'}`}>
                {SHORT_TAB_LABEL[to] ? <>
                  <span className="max-[380px]:hidden">{TAB_LABEL[to] || label}</span>
                  <span className="hidden max-[380px]:inline">{SHORT_TAB_LABEL[to]}</span>
                </> : TAB_LABEL[to] || label}
              </span>
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
}

// Konto & Rolle: Handy = Sheet von unten, iPad/Mac = Menü an der Seitenleiste.
// Rollenwechsel ohne Neuladen der App: Sitzung wird serverseitig gewechselt,
// danach werden alle Seiten neu aufgebaut (App.jsx: Routes mit key = Konto).
function AccountSwitcher({ open, onClose, currentUser, onLogout, collapsed, fromHeader = false }) {
  const { switchAccount } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [accounts, setAccounts] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const panelRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setAccounts(null);
    api.get('/me/linked-accounts').then((d) => setAccounts(d.accounts)).catch(() => setAccounts([]));
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    setTimeout(() => panelRef.current?.querySelector('button')?.focus({ preventScroll: true }), 30);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const go = async (id) => {
    setBusyId(id);
    try {
      await switchAccount(id);
      onClose();
      setBusyId(null);
      navigate('/dashboard');
    } catch (err) {
      toast.push(err.message, 'error');
      setBusyId(null);
    }
  };

  const body = (
    <>
      <div className="rounded-2xl bg-card dark:bg-elevated border border-line/70 p-4 flex items-center gap-3.5">
        <Avatar name={currentUser?.name} size={48} />
        <div className="min-w-0 flex-1">
          <div className="text-body font-semibold text-ivory truncate" data-noi18n>{currentUser?.name}</div>
          <div className="text-footnote text-sage-muted truncate">{currentUser?.email}</div>
          <span className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-mint/10 text-mint-light dark:text-mint px-2 py-0.5 text-caption font-semibold">
            <Check size={12} strokeWidth={3} /> Aktiv: {currentUser?.roleLabel}
          </span>
        </div>
      </div>

      <div className="mt-5 mb-1.5 px-1 text-footnote font-medium text-sage-muted">Rolle wechseln</div>
      {!accounts ? (
        <div className="py-3 grid place-items-center"><span className="h-5 w-5 rounded-full border-2 border-line border-t-mint animate-spin" role="status" aria-label="Lädt" /></div>
      ) : accounts.length === 0 ? (
        <p className="text-footnote text-sage-muted px-1 py-1">
          Du hast nur diese eine Rolle. Weitere Rollen (z. B. Lehrkraft und Schüler) vergibt die DBZ-Leitung.
        </p>
      ) : (
        <div className="rounded-2xl bg-card dark:bg-elevated border border-line/70 overflow-hidden divide-y divide-line/70">
          {accounts.map((a) => (
            <button
              key={a.id}
              type="button"
              disabled={busyId != null}
              onClick={() => go(a.id)}
              className="w-full flex items-center gap-3 px-4 py-3 active:bg-hover hover:bg-hover/70 transition-colors text-left disabled:opacity-50"
            >
              <Avatar name={a.name} size={34} />
              <div className="min-w-0 flex-1">
                <div className="text-body text-ivory truncate">{a.roleLabel}</div>
                <div className="text-footnote text-sage-muted truncate">
                  {[a.name !== currentUser?.name ? a.name : null, a.classNames?.join(', ') || null].filter(Boolean).join(' · ') || ' '}
                </div>
              </div>
              {a.unread > 0 && <CountBadge n={a.unread} />}
              {busyId === a.id
                ? <span className="h-4 w-4 rounded-full border-2 border-line border-t-mint animate-spin shrink-0" role="status" aria-label="Wird gewechselt" />
                : <ChevronRight size={18} className="text-sage-muted/60 shrink-0" />}
            </button>
          ))}
        </div>
      )}

      <div className="mt-5 rounded-2xl bg-card dark:bg-elevated border border-line/70 overflow-hidden divide-y divide-line/70">
        <button type="button" onClick={() => { onClose(); navigate('/konto'); }} className="w-full flex items-center gap-3 px-4 h-12 text-left text-body text-ivory active:bg-hover hover:bg-hover/70">
          <Settings size={19} className="text-sage-muted" /> <span className="flex-1">Konto & Einstellungen</span> <ChevronRight size={18} className="text-sage-muted/60" />
        </button>
        <button type="button" onClick={() => { onClose(); onLogout(); }} className="w-full flex items-center gap-3 px-4 h-12 text-left text-body text-status-absent active:bg-hover hover:bg-hover/70">
          <LogOut size={19} /> Abmelden
        </button>
      </div>
    </>
  );

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Konto und Rolle">
      <div className="dbz-backdrop absolute inset-0 bg-black/40 md:bg-black/10" onClick={onClose} />
      {/* Handy: Sheet */}
      <div ref={panelRef} className="md:hidden dbz-sheet dbz-glass-sheet absolute inset-x-0 bottom-0 rounded-t-[1.5rem] bg-bg dark:bg-card px-4 pt-2 pb-[calc(1rem+env(safe-area-inset-bottom))] max-h-[85vh] overflow-y-auto shadow-float">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-sage-muted/30" aria-hidden="true" />
        <div className="flex items-center justify-between mb-4 px-1">
          <h2 className="text-title3 text-ivory">Konto</h2>
          <button onClick={onClose} aria-label="Schließen" className="grid place-items-center h-8 w-8 rounded-full bg-subtle text-sage-muted hover:text-ivory"><X size={16} strokeWidth={2.5} /></button>
        </div>
        {body}
      </div>
      {/* iPad/Mac: Menü neben der Seitenleiste */}
      <div
        className={`hidden md:block dbz-pop absolute w-[22rem] max-h-[80vh] overflow-y-auto rounded-2xl bg-bg dark:bg-card border border-line/70 p-3 shadow-float ${fromHeader ? 'top-[calc(env(safe-area-inset-top)+3.5rem)] right-4' : `bottom-3 left-[6rem] ${collapsed ? 'lg:left-[6rem]' : 'lg:left-[17.5rem]'}`}`}
      >
        {body}
      </div>
    </div>
  );
}

// Push ist eine Geräteeinstellung. Das Postfach funktioniert unabhängig davon.
const FAMILY_ROLES = ['schueler', 'klassensprecher', 'eltern'];
// Anleitung passend zum Gerät: am Computer gibt es keine "Handy-Einstellungen".
function blockedHint() {
  const ua = navigator.userAgent || '';
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) return 'Benachrichtigungen sind blockiert. Auf dem iPhone: Einstellungen → Mitteilungen → DBZ → „Mitteilungen erlauben“ einschalten.';
  if (/Android/i.test(ua)) return 'Benachrichtigungen sind blockiert. Auf dem Handy: Einstellungen → Apps → DBZ (bzw. Chrome) → Benachrichtigungen erlauben.';
  return 'Benachrichtigungen sind in diesem Browser blockiert. Links neben der Adresse auf das Schloss-/Einstellungs-Symbol klicken, „Benachrichtigungen“ erlauben und die Seite neu laden.';
}
function PushNudge({ user }) {
  const family = FAMILY_ROLES.includes(user.role);
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  // „Später“ gilt für die ganze Sitzung (nicht nur bis zum nächsten Seitenwechsel).
  const [hidden, setHiddenState] = useState(() => { try { return sessionStorage.getItem('dbz-push-later') === '1'; } catch { return false; } });
  const setHidden = (v) => { setHiddenState(v); try { sessionStorage.setItem('dbz-push-later', v ? '1' : '0'); } catch { /* egal */ } };
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (pushOptedOut()) return undefined;
    let alive = true;
    (async () => {
      let s = await getPushState().catch(() => ({ supported: false }));
      // Erlaubnis schon erteilt, aber (noch) kein Abo -> still anmelden.
      if (alive && !pushOptedOut() && s.supported && !s.unavailable && s.permission === 'granted' && !s.subscribed) {
        try { await enablePush(); s = await getPushState(); } catch { /* egal */ }
      }
      if (alive) setState(s);
    })();
    return () => { alive = false; };
  }, [user.role]);
  if ((pushOptedOut()) || !state || state.unavailable || hidden || state.subscribed) return null;
  const ios = iosNeedsInstall();
  if (!state.supported && !ios) return null;
  const enable = async () => {
    setBusy(true);
    try { await enablePush(); setState(await getPushState()); } catch { setState(await getPushState().catch(() => state)); }
    finally { setBusy(false); }
  };
  const denied = state.permission === 'denied';
  const short = ios
    ? 'Für Mitteilungen: Teilen → „Zum Home-Bildschirm“.'
    : denied ? 'Mitteilungen sind blockiert.' : 'Mitteilungen einschalten, damit du nichts verpasst.';
  const long = ios
    ? 'Für Benachrichtigungen auf dem iPhone bitte „Teilen" → „Zum Home-Bildschirm" wählen und die App von dort öffnen.'
    : denied ? blockedHint()
      : family
        ? 'Bitte Benachrichtigungen einschalten, damit du neue Aufgaben, Termine und Nachrichten sofort bekommst.'
        : 'Bitte Benachrichtigungen einschalten, damit du Entschuldigungen und Nachrichten sofort auf dem Sperrbildschirm siehst.';
  return (
    <div className="shrink-0 mx-4 lg:mx-10 mt-3 rounded-2xl border border-line/70 bg-card shadow-card px-3.5 py-2.5" role="note">
      <div className="flex items-center gap-2.5">
        <span className="grid place-items-center h-7 w-7 rounded-full bg-status-late/12 text-status-late shrink-0"><BellOff size={15} aria-hidden="true" /></span>
        <button type="button" onClick={() => setMore((v) => !v)} className="flex-1 min-w-0 text-left text-footnote text-ivory" aria-expanded={more}>
          {short} <span className="text-mint-light dark:text-mint font-medium">{more ? 'Weniger' : 'Wie?'}</span>
        </button>
        {!ios && !denied && (
          <button onClick={enable} disabled={busy} className="rounded-full bg-mint text-onaccent px-3 py-1.5 text-footnote font-semibold disabled:opacity-60 shrink-0">
            {busy ? '…' : 'Einschalten'}
          </button>
        )}
        <button onClick={() => setHidden(true)} className="grid place-items-center h-7 w-7 rounded-full text-sage-muted hover:bg-hover shrink-0" aria-label="Später"><X size={15} /></button>
      </div>
      {more && <p className="mt-2 text-footnote text-sage-muted">{long}</p>}
    </div>
  );
}

// Neue App-Version während der Nutzung: Hinweis mit Knopf. Beim Start und beim
// Zurückholen aus dem Hintergrund aktualisiert sich die App automatisch hinter
// dem DBZ-Logo (lib/update.js).
let watcherStarted = false;
let latestSeen = null;
const updateListeners = new Set();
function UpdateBanner() {
  const [latest, setLatest] = useState(latestSeen);
  useEffect(() => {
    updateListeners.add(setLatest);
    if (!watcherStarted) {
      watcherStarted = true;
      startUpdateWatcher((l) => { latestSeen = l; updateListeners.forEach((fn) => fn(l)); });
    }
    return () => { updateListeners.delete(setLatest); };
  }, []);
  if (!latest) return null;
  return (
    <div className="shrink-0 mx-4 lg:mx-10 mt-3 rounded-2xl bg-mint text-onaccent px-4 py-2.5 text-footnote flex flex-wrap items-center gap-2 shadow-card" role="status">
      <span className="flex-1 min-w-[12rem] font-medium">Eine neue Version der DBZ-App ist da.</span>
      <button onClick={() => applyUpdate(latest, true)} className="rounded-full bg-white/20 px-3.5 py-1.5 text-footnote font-semibold">Aktualisieren</button>
    </div>
  );
}
