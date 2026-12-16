// Eine einzige Einwilligung für alles (Datenschutz, Mikrofon, Kamera,
// Benachrichtigungen) -- einmal bei der Registrierung bestätigt, danach keine
// Einzel-Abfragen mehr in der App. Die Berechtigungen des Handys selbst
// (Mikrofon/Kamera/Mitteilungen) kann nur das Betriebssystem vergeben: sie
// werden deshalb in EINEM Schritt pro Gerät angefragt.
import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { api } from '../lib/api.js';
import { pushSupported, enablePush } from '../lib/push.js';
import { Button } from './ui.jsx';

export const CONSENT_VERSION = 1;
const DEVICE_KEY = 'dbz-device-permissions-v1';

export function ConsentText({ className = '' }) {
  return (
    <span className={`text-caption leading-snug text-sage-muted ${className}`}>
      Ich stimme zu, dass das DBZ meine Angaben für den Schulbetrieb speichert (Anwesenheit, Aufgaben, Nachrichten, Leistungen) und
      dass die App <b>Mikrofon</b> (Sprachnachrichten, Hifz-Erkennung – die Stimme wird nur auf dem Gerät ausgewertet und nicht gespeichert),
      <b> Kamera</b> (QR-Check-in, Fotos von Hausaufgaben) und <b>Benachrichtigungen</b> nutzt. Details regelt die <a href="#/datenschutz" target="_blank" rel="noopener noreferrer" className="underline">Datenschutzerklärung</a> des DBZ; ein Widerruf ist jederzeit über die DBZ-Leitung möglich.
      <span> Die Nachrichten sind ein geschlossener Schul-Chat: Blockieren ist nicht möglich, und Schüler und Eltern können Nachrichten nicht löschen.</span>
    </span>
  );
}

/** Alter in Jahren aus JJJJ-MM-TT (oder null). */
export function ageFrom(birthDate, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(birthDate || ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const before = now.getMonth() + 1 < mo || (now.getMonth() + 1 === mo && now.getDate() < d);
  return now.getFullYear() - y - (before ? 1 : 0);
}
export const CONSENT_AGE = 16;

// Zusätzliches Pflicht-Häkchen bei Kindern unter 16 Jahren (Art. 8 DSGVO).
export function GuardianConsentCheckbox({ checked, onChange, guardianName }) {
  return (
    <label className="flex items-start gap-2 rounded-xl border border-status-late/40 bg-status-late/5 p-2.5">
      <input type="checkbox" className="mt-0.5 shrink-0" checked={checked} onChange={(e) => onChange(e.target.checked)} required />
      <span className="text-caption leading-snug text-sage">
        <b className="text-ivory">Unter {CONSENT_AGE} Jahren:</b> Ich bin erziehungsberechtigt bzw. meine Erziehungsberechtigten
        {guardianName ? <> (<span data-noi18n>{guardianName}</span>)</> : null} sind mit der Anmeldung und der Datenverarbeitung einverstanden.
      </span>
    </label>
  );
}

// Kleines Pflicht-Häkchen für die Registrierung.
export function ConsentCheckbox({ checked, onChange }) {
  return (
    <label className="flex items-start gap-2 rounded-xl border border-line bg-subtle/40 p-2.5">
      <input type="checkbox" className="mt-0.5 shrink-0" checked={checked} onChange={(e) => onChange(e.target.checked)} required />
      <ConsentText />
    </label>
  );
}

export function deviceSetupDone() {
  try { return localStorage.getItem(DEVICE_KEY) === '1'; } catch { return true; }
}
function markDeviceSetup() {
  try { localStorage.setItem(DEVICE_KEY, '1'); } catch { /* egal */ }
}

// Alle Geräte-Berechtigungen in EINEM Tipp anfragen. Muss direkt im
// Klick-Handler starten (Browser verlangen eine Nutzeraktion).
export function requestDevicePermissions({ wantsPush }) {
  const jobs = [];
  // In der iPhone-App gibt es kein „Notification“ (Apple-Push über das Plugin) – dort
  // direkt anmelden; enablePush fragt selbst nach der Erlaubnis.
  const perm = typeof Notification !== 'undefined' ? Notification.permission : 'default';
  if (wantsPush && pushSupported() && (perm === 'default' || perm === 'granted')) jobs.push(enablePush().catch(() => {}));
  if (navigator.mediaDevices?.getUserMedia) {
    jobs.push(
      navigator.mediaDevices.getUserMedia({ audio: true, video: true })
        .catch(() => navigator.mediaDevices.getUserMedia({ audio: true }))
        .then((stream) => stream?.getTracks().forEach((t) => t.stop()))
        .catch(() => {}),
    );
  }
  markDeviceSetup();
  return Promise.all(jobs);
}


// Einmaliger Hinweis nach dem Anmelden: ohne gespeicherte Einwilligung
// (ältere Konten) als Pflicht-Kasten; mit Einwilligung, aber auf diesem Gerät
// noch nicht eingerichtet, als kleiner, überspringbarer Hinweis.
export function ConsentGate({ user, onDone }) {
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(false);
  const needsConsent = !user.consentAt;
  if (hidden || (!needsConsent && deviceSetupDone())) return null;

  const agree = () => {
    setBusy(true);
    // Push für ALLE Rollen (Lehrkräfte brauchen Entschuldigungen/Nachrichten genauso).
    const perms = requestDevicePermissions({ wantsPush: true });
    const save = needsConsent ? api.post('/me/consent', { version: CONSENT_VERSION }) : Promise.resolve();
    Promise.allSettled([perms, save]).then(() => { setHidden(true); onDone?.(); window.dispatchEvent(new Event('dbz:consent-closed')); });
  };

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-3 bg-black/50 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl bg-card dark:bg-elevated border border-line/70 shadow-float p-4 animate-[dbz-rise_.35s_ease-out]">
        <div className="flex items-center gap-2 mb-2 text-ivory">
          <ShieldCheck size={18} className="text-mint" />
          <span className="font-medium">{needsConsent ? 'Einmal bestätigen – dann bist du startklar' : 'Dieses Gerät einrichten'}</span>
        </div>
        {needsConsent ? <ConsentText /> : (
          <p className="text-xs text-sage-muted">Einmal tippen: Mikrofon, Kamera und Benachrichtigungen für die App erlauben. Dein Handy fragt dafür einmal kurz nach.</p>
        )}
        <div className="mt-3 flex gap-2">
          <Button className="flex-1" onClick={agree} loading={busy}>{needsConsent ? 'Zustimmen' : 'Erlauben'}</Button>
          {!needsConsent && <Button variant="ghost" onClick={() => { markDeviceSetup(); setHidden(true); window.dispatchEvent(new Event('dbz:consent-closed')); }}>Später</Button>}
        </div>
      </div>
    </div>
  );
}
