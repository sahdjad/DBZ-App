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
  // Sobald ein neuer Service Worker die Kontrolle übernimmt, einmalig neu laden,
  // damit die Nutzer nie auf einer veralteten (gecachten) Version festhängen.
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  });
  // Push-Meldung vom Service Worker -> Zähler/Badges in der App live erneuern.
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'dbz:push') window.dispatchEvent(new Event('dbz:notifications'));
  });
}
