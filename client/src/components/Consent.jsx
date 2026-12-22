// Die Zustimmung zum Schulbetrieb und die Berechtigungen einzelner
// Gerätefunktionen sind getrennt. Sensoren erst bei tatsächlicher Nutzung anfragen.
import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/AuthContext.jsx';
import { Button } from './ui.jsx';

export const CONSENT_VERSION = 1;

export function ConsentText({ className = '' }) {
  return (
    <span className={`text-caption leading-snug text-sage-muted ${className}`}>
      Ich stimme zu, dass das DBZ meine Angaben für den Schulbetrieb speichert (Anwesenheit, Aufgaben, Nachrichten und Leistungen).
      {' '}Die App fragt nach Mikrofon und Kamera, wenn ich die jeweilige Funktion nutze. Mitteilungen kann ich im Konto ein- und ausschalten.
      {' '}Details stehen in der <a href="#/datenschutz" target="_blank" rel="noopener noreferrer" className="underline">Datenschutzerklärung</a> des DBZ. Ich kann meine Einwilligung über die DBZ-Leitung widerrufen.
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

// Ältere Konten erst nach erfolgreicher Speicherung weiterleiten.
export function ConsentGate() {
  const { acceptConsent, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(action) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (err) { setError(err.message || 'Bitte erneut versuchen.'); }
    finally { setBusy(false); }
  }
  return (
    <main className="min-h-svh bg-bg grid place-items-center px-4 py-12">
      <section className="w-full max-w-md rounded-2xl bg-card border border-line p-5 space-y-4">
        <h1 className="flex items-center gap-2 font-semibold text-ivory">
          <ShieldCheck size={18} className="text-mint" /> Einwilligung zum Schulbetrieb
        </h1>
        <ConsentText />
        {error && <p role="alert" className="text-status-absent text-sm">{error}</p>}
        <div className="flex gap-2 flex-wrap">
          <Button className="flex-1" onClick={() => submit(() => acceptConsent(CONSENT_VERSION))} disabled={busy}>Zustimmen</Button>
          <Button variant="ghost" onClick={() => submit(logout)} disabled={busy}>Abmelden</Button>
        </div>
      </section>
    </main>
  );
}
