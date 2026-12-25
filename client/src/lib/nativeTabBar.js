// Echte iOS-Tab-Leiste in der iPhone-App (mobile/ios/App/App/DBZNative.swift).
// In der App zeigt Apples UITabBar die Bereiche – mit dem originalen Liquid
// Glass ab iOS 26. Die Web-Oberfläche liefert nur Titel, SF-Symbol, Pfad und
// Zähler und navigiert, wenn die native Leiste „dbzTabSelect“ meldet.
// Im Browser und als Home-Bildschirm-Web-App bleibt die Web-Leiste.

const SYMBOLS = {
  '/dashboard': 'house',
  '/unterricht': 'person.3',
  '/aufgaben': 'book',
  '/quran': 'book.closed',
  '/nachrichten': 'bubble.left.and.bubble.right',
  '/mehr': 'ellipsis.circle',
  '/checkin': 'qrcode.viewfinder',
  '/kalender': 'calendar',
  '/leitung': 'chart.bar',
  '/admin': 'gearshape',
  '/abwesenheit': 'calendar.badge.minus',
  '/protokolle': 'list.clipboard',
  '/korrektur': 'checkmark.square',
  '/klassenliste': 'person.2',
  '/ankuendigungen': 'megaphone',
};

/** SF-Symbol für einen Bereich (Apple-Symbole; „.fill“ hängt die App beim aktiven Tab an). */
export const sfSymbol = (path) => SYMBOLS[path] || 'circle';

/** Läuft die Seite in der nativen iPhone-App? */
export function isNativeShell(win = typeof window !== 'undefined' ? window : undefined) {
  return Boolean(win?.Capacitor?.isNativePlatform?.() && win.Capacitor.getPlatform?.() === 'ios');
}

/** Index des aktiven Tabs: der Bereich selbst, sonst „Mehr“ (Seiten ohne eigenen Tab), sonst 0. */
export function activeTabIndex(tabs, section, inTabs = tabs.some((t) => t.to === section)) {
  const own = tabs.findIndex((t) => t.to === section);
  if (own >= 0) return own;
  const more = tabs.findIndex((t) => t.to === '/mehr');
  return !inTabs && more >= 0 ? more : 0;
}

/** Daten für die native Leiste (rein, testbar). */
export function nativeTabsPayload(tabs, activeIndex, countFor, labelFor = (t) => t.label) {
  return {
    active: activeIndex,
    tabs: tabs.map((t) => ({ title: labelFor(t), symbol: sfSymbol(t.to), path: t.to, badge: Math.max(0, Number(countFor(t)) || 0) })),
  };
}

async function call(method, options = {}) {
  const cap = window.Capacitor;
  if (cap?.nativePromise) return cap.nativePromise('DBZTabBar', method, options);
  const plugin = cap?.Plugins?.DBZTabBar;
  return plugin?.[method] ? plugin[method](options) : Promise.reject(new Error('DBZTabBar fehlt'));
}

/** Bereiche an die native Leiste geben; liefert die belegte Höhe (Punkte). */
export const setNativeTabs = (payload) => call('setTabs', payload);
export const hideNativeTabs = () => call('hide');

// Nur die native App auf älteren iPhones. Persönliche Wahl übersteht auch ein iOS-Update.
export function preferSimpleMode(win, saved) {
  if (!isNativeShell(win)) return false;
  if (saved === '0' || saved === '1') return saved === '1';
  const major = /iPhone OS (\d+)(?:[_.]|\b)/i.exec(win.navigator?.userAgent || '')?.[1];
  return Number(major) > 0 && Number(major) <= 16;
}
