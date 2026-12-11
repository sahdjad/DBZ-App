// Vor dem ersten Bild: gewähltes Farbschema setzen (Hell/Dunkel/System), damit
// der Start-Bildschirm gleich in der richtigen Farbe erscheint. Externe Datei,
// weil die Sicherheitsrichtlinie keine eingebetteten Skripte erlaubt.
(function () {
  try {
    var p = localStorage.getItem('dbz-theme');
    var dark = p === 'dark' || (p !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) document.documentElement.classList.add('dark');
  } catch (e) { /* ohne Speicher: hell */ }
})();
