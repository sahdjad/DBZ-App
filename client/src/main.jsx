import { watchDevice } from './lib/deviceHealth.js';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './lib/AuthContext.jsx';
import { RecorderProvider } from './lib/RecorderContext.jsx';
import { ToastProvider } from './components/ui.jsx';
import ServerWakeNotice from './components/ServerWakeNotice.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { initTheme } from './lib/theme.js';
import { initDisplay } from './lib/display.js';
import { installHaptics } from './lib/haptics.js';
import { installSingleAudio } from './lib/singleAudio.js';
import { initNativePush } from './lib/push.js';
import './index.css';
import { initI18n } from './i18n/index.js';

// Theme (System/Hell/Dunkel) vor dem Rendern anwenden – kein Aufblitzen.
const stopWatching = watchDevice();
if (import.meta.hot) import.meta.hot.dispose(stopWatching);
initTheme();
initDisplay();
installHaptics();
installSingleAudio();
initNativePush(); // iPhone-App: Antippen einer Apple-Mitteilung öffnet die Seite

// Sprache zuerst laden (bei Englisch das Wörterbuch), dann rendern.
initI18n().finally(() => {
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <HashRouter>
        <AuthProvider>
          <ToastProvider>
            <ErrorBoundary>
              <RecorderProvider>
                <App />
              </RecorderProvider>
            </ErrorBoundary>
            <ServerWakeNotice />
          </ToastProvider>
        </AuthProvider>
      </HashRouter>
    </React.StrictMode>,
  );
});

// Service Worker nur im Produktions-Build registrieren (installierbare PWA,
// Offline-Shell). Im Dev-Modus deaktiviert, damit HMR nicht gestört wird.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      // Regelmäßig nach einer neueren Version schauen.
      reg.update?.();
      setInterval(() => reg.update?.(), 60 * 60 * 1000);
    }).catch(() => {});
  });
  // Bei der Erstinstallation bleibt das geladene Dokument aktuell. Weitere
  // Versionen prüft der Update-Watcher, der laufende Aufnahmen schützt.
  // Push-Meldung vom Service Worker -> Zähler/Badges in der App live erneuern.
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'dbz:push') window.dispatchEvent(new Event('dbz:notifications'));
  });
}
