// Vor dem ersten Bild: gewähltes Farbschema setzen (Hell/Dunkel/System), damit
// der Start-Bildschirm gleich in der richtigen Farbe erscheint. Externe Datei,
// weil die Sicherheitsrichtlinie keine eingebetteten Skripte erlaubt.
// Sitzungsprüfung parallel zum Laden des JS-Bundles beginnen.
if (window.fetch && window.AbortController) {
  window.dbzStartup = (function () {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 15000);
    return fetch('/api/auth/me', { credentials: 'include', cache: 'no-store', signal: controller.signal })
      .catch(function () { return controller.signal.aborted ? { status: 504, timedOut: true } : null; }).finally(function () { clearTimeout(timer); });
  })();
}
(function () {
  try {
    var p = localStorage.getItem('dbz-theme');
    var dark = p === 'dark' || (p !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) document.documentElement.classList.add('dark');
  } catch (e) { /* ohne Speicher: hell */ }
})();
