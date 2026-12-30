import { archiveRunning, archiveFinished } from './archiveStatus.js';
import {fileURLToPath} from 'node:url';
// Express-Einstiegspunkt der DBZ-App. In Produktion liefert der Server
// zusätzlich das gebaute Frontend (client/dist) und die API auf einem Port aus.

import './tz.js';
import {warmPasswordWorkers} from './passwordCheck.js';
import { schoolTick } from './api.js';
import { createApp } from './app.js';
import { seed, removeLegacyDemoAccounts } from './seed.js';
import { scheduleMaintenance } from './maintenance.js';
import { initStore, flushStore } from './store.js';
import { ensureFileBucket } from './files.js';

const PORT = process.env.PORT || 4000;

// Produktions-Fail-Safe: niemals mit fehlendem/schwachem JWT-Schlüssel starten.
if (process.env.NODE_ENV === 'production') {
  const s = process.env.JWT_SECRET || '';
  if (s.length < 16 || s.includes('dev-secret')) {
    console.error(
      'FATAL: JWT_SECRET fehlt oder ist zu schwach. In Produktion einen langen, ' +
        'zufälligen Wert setzen (z. B. `openssl rand -base64 48`).',
    );
    process.exit(1);
  }
}

// Letztes Netz: ein vergessenes Promise oder ein Fehler in einem Hintergrund-
// Job darf den Server nicht beenden (alle Nutzer wären abgemeldet, ungespeicherte
// Änderungen verloren). Protokollieren und weiterlaufen.
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err?.stack || err));
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err?.stack || err));

// Datenbestand aus dem aktiven Backend (Supabase oder lokale Datei) laden,
// bevor irgendein Code darauf zugreift.
warmPasswordWorkers();
await initStore();
await ensureFileBucket(); // Datei-Bucket (Supabase Storage) sicherstellen
await seed();
removeLegacyDemoAccounts();
const app = createApp();

const server = app.listen(PORT, () => {
  console.log(`DBZ-App läuft auf Port ${PORT} (${process.env.NODE_ENV || 'development'})`);
  scheduleMaintenance();
  const tick=()=>{try{schoolTick();}catch(e){console.error('[Schulbetrieb]',e.message);}};
  tick();
  setInterval(tick,60000).unref();
  // Optionaler separater Prozess. Ziel muss außerhalb der Anwendung liegen.
  if(process.env.DBZ_ARCHIVE_AUTO==='1'){
    import('node:child_process').then(({spawn})=>{
      let running=false,lastDay;
      const attempt=()=>{
        const day=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Berlin'});
        if(running||lastDay===day)return;
        const task=spawn(process.execPath,[fileURLToPath(new URL('../scripts/archive.mjs',import.meta.url)),'daily'],{stdio:'inherit'});
        running=true; archiveRunning();
        task.once('error',()=>{running=false;archiveFinished(day,false);console.error('Archivprozess konnte nicht starten.');});
        task.once('close',code=>{running=false;archiveFinished(day,code===0);if(code===0)lastDay=day;});
      };
      setTimeout(attempt,30000).unref();
      setInterval(attempt,3600000).unref();
    });
  }
  scheduleKeepAwake();
});

// OPTIONAL (standardmäßig AUS): Der kostenlose Render-Tarif legt den Server
// nach ~15 Minuten ohne Aufrufe schlafen; der erste Aufruf danach dauert bis
// zu einer Minute. Mit KEEP_AWAKE=1 ruft sich der Server alle 10 Minuten
// selbst über seine öffentliche Adresse auf und bleibt wach.
// KEEP_AWAKE_HOURS=6-23 begrenzt das auf diese Uhrzeiten (Europe/Berlin),
// damit nachts Ruhe ist und Freistunden gespart werden.
function scheduleKeepAwake() {
  const base = process.env.KEEP_AWAKE_URL || process.env.RENDER_EXTERNAL_URL;
  if (process.env.KEEP_AWAKE !== '1' || !base) return;
  const [from, to] = String(process.env.KEEP_AWAKE_HOURS || '0-24').split('-').map(Number);
  const ping = () => {
    const h = new Date().getHours();
    if (Number.isFinite(from) && Number.isFinite(to) && !(h >= from && h < to)) return;
    fetch(`${base.replace(/\/$/, '')}/api/health`).catch(() => {});
  };
  setInterval(ping, 10 * 60 * 1000).unref?.();
  console.log(`[keep-awake] aktiv (${from}-${to} Uhr)`);
}

// Sauberes Herunterfahren (z. B. Render-Redeploy sendet SIGTERM): letzte
// Änderungen noch dauerhaft speichern, dann beenden.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal} empfangen – speichere und beende…`);
  try {
    await flushStore();
  } catch (err) {
    console.error('[shutdown] Speichern fehlgeschlagen:', err.message);
  }
  server.close(() => process.exit(0));
  // Notausstieg, falls offene Verbindungen das Schließen blockieren.
  setTimeout(() => process.exit(0), 5000).unref?.();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
