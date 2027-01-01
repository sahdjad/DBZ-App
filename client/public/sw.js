/* Service Worker der DBZ-App – schlanke Offline-Strategie.
 *
 * - Qur'an-Leseinhalte (/api/quran/... GET: Suren, Seiten, Audio-Zeitmarken,
 *   Tadschwid, Tafsir/Übersetzung) werden zwischengespeichert:
 *   online immer frisch, offline aus dem letzten Stand – ohne Fehlermeldung.
 *   Beim erneuten Verbinden aktualisiert sich alles automatisch im Hintergrund.
 * - Alle anderen /api/-Aufrufe laufen immer über das Netzwerk (Auth, aktuelle,
 *   veränderliche Daten – nie cachen).
 * - Navigationen (HTML) network-first, nach 2,5 s bzw. offline die gespeicherte
 *   App-Shell (schneller Start auch beim Server-Kaltstart).
 * - Statische Assets inkl. Qur'an-Schrift cache-first (schnell, offline da).
 *
 * WICHTIG bei jedem spürbaren App-Update: CACHE-Versionsnummer hochzählen.
 * Nur so erkennt der Browser diese Datei als "geändert" und lädt die neue
 * Version -- sonst bleibt eine schon offene Registerkarte (kein erneutes
 * Laden = keine echte Navigation) auf unbestimmte Zeit auf dem alten Stand
 * hängen, selbst nach vielen Deploys mit neuen JS-Bundles.
 */
// Versionskennung wird beim Build eingesetzt (vite.config.js) -> jede neue
// Version ist ein neuer Service Worker mit frischem Cache.
const CACHE = 'dbz-cache-__BUILD_ID__'; // App-Shell + statische Assets (wird bei Updates ersetzt)
const DATA = 'dbz-quran-v3'; // Qur'an-Leseinhalte (bleibt bestehen -> offline verfügbar); v3: neue Muṣḥaf-Seiten, alte Seiten verwerfen
const APP_SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/fonts/UthmanicHafs.woff2'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(APP_SHELL).catch(() => {})).then(() => self.skipWaiting()),
  );
});

// Die App kann einen wartenden neuen Service Worker sofort aktivieren.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  // Unveränderliches lokales Modell und Lautreferenz über Updates erhalten.
  // Alte kontounabhängige Lesezeichen aus dem gemeinsamen Speicher entfernen.
  event.waitUntil(caches.open(DATA).then(c=>c.delete('/api/quran/me',{ignoreSearch:true})).catch(()=>{}));
  const keep = [CACHE, DATA, 'dbz-asr-live-v3'];
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => !keep.includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// Qur'an-Leseinhalte, die offline nützlich sind. Persönliche Marken bleiben kontogebunden. Mutationen sind POST/DELETE und werden nie gecacht.
function isQuranReadPath(pathname) {
  return (
    pathname.startsWith('/api/quran/surahs') ||
    pathname.startsWith('/api/quran/surah/') ||
    pathname.startsWith('/api/quran/page/') ||
    pathname.startsWith('/api/quran/surah-page/') ||
    pathname.startsWith('/api/quran/audio/') ||
    pathname.startsWith('/api/quran/tajweed/') ||
    pathname.startsWith('/api/quran/tafsir/') ||
    pathname.startsWith('/api/quran/tafsir-editions') ||
    pathname.startsWith('/api/quran/reciters')
  );
}

// --- Push-Benachrichtigungen -------------------------------------------------
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: 'DBZ', body: event.data && event.data.text() }; }
  const title = data.title || 'DBZ – Deen Bildungszentrum';
  const options = {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    data: { url: data.url || null, as: data.as || null },
  };
  event.waitUntil((async () => {
    await self.registration.showNotification(title, options);
    // App-Symbol-Badge (Home-Bildschirm) direkt aktualisieren.
    if (typeof data.badge === 'number') {
      try { if (data.badge > 0) await self.navigator.setAppBadge?.(data.badge); else await self.navigator.clearAppBadge?.(); } catch { /* egal */ }
    }
    // Offene App-Fenster informieren -> Zähler live neu berechnen.
    const clientsArr = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of clientsArr) c.postMessage({ type: 'dbz:push' });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rel = event.notification.data && event.notification.data.url;
  const as = event.notification.data && event.notification.data.as;
  // as = Rolle, an die die Meldung ging (z. B. Klassenlehrer) -> App wechselt dorthin.
  const path = rel || '/dashboard';
  const target = as ? `/#${path}${path.includes('?') ? '&' : '?'}as=${encodeURIComponent(as)}` : (rel ? `/#${rel}` : '/');
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) {
        await c.focus();
        if ((rel || as) && 'navigate' in c) { try { await c.navigate(target); } catch { /* egal */ } }
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // Fremd-Hosts (z. B. Audio-CDN) unangetastet

  // Muṣḥaf al-Madīnah (Seiten + Seitenschriften) und Qur'an-Index: unveränderlich
  // (Ausgabe im Pfad) -> aus dem Speicher, sonst einmal laden und behalten.
  if (url.pathname.startsWith('/mushaf/qpc-v2/') || url.pathname === '/quran/index-v2.json') {
    event.respondWith((async () => {
      const cached = request.cache === 'reload' ? null : await caches.match(request, { cacheName: DATA });
      if (cached) return cached;
      const res = await fetch(request);
      if (res && res.status === 200) { const copy = res.clone(); caches.open(DATA).then((c) => c.put(request, copy)); }
      return res;
    })());
    return;
  }

  // Mushaf-Seiten ändern sich nie: sofort aus dem Speicher (kein Warten beim
  // Blättern/Auswendig-Üben), im Hintergrund still aktualisieren.
  if (url.pathname.startsWith('/api/quran/page/') || url.pathname.startsWith('/api/quran/surah-page/')) {
    event.respondWith((async () => {
      const cached = await caches.match(request, { cacheName: DATA });
      const network = fetch(request).then((res) => {
        if (res && res.status === 200) { const copy = res.clone(); caches.open(DATA).then((c) => c.put(request, copy)); }
        return res;
      });
      if (cached) { network.catch(() => {}); return cached; }
      return network.catch(() => Response.error());
    })());
    return;
  }

  // Qur'an-Leseinhalte: network-first (frisch, wenn online), Fallback auf Cache.
  if (url.pathname.startsWith('/api/quran/') && isQuranReadPath(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.status === 200) { const copy = res.clone(); caches.open(DATA).then((c) => c.put(request, copy)); }
          return res;
        })
        .catch(() => caches.match(request, { cacheName: DATA }).then((c) => c || caches.match(request))),
    );
    return;
  }

  // Übrige API: immer Netzwerk (nie cachen).
  if (url.pathname.startsWith('/api/')) return;

  // Navigationen: network-first, aber höchstens ~2,5 s warten -- danach die
  // gespeicherte App-Shell. So startet die App sofort, auch wenn der kostenlose
  // Server gerade erst aufwacht (Kaltstart dauert sonst bis zu einer Minute).
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const network = fetch(request).then((res) => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('/index.html', copy)).catch(() => {}); }
        return res;
      });
      const cached = await caches.match('/index.html');
      if (!cached) return network.catch(() => Response.error());
      const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 2500));
      try {
        const first = await Promise.race([network, timeout]);
        return first || cached;
      } catch {
        return cached;
      }
    })());
    return;
  }

  // Statische Assets (JS/CSS/Icons/Schrift): cache-first, sonst laden und cachen.
  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(request, copy));
          return res;
        }),
    ),
  );
});
