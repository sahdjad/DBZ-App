import { deviceHealth } from '../lib/deviceHealth.js';
import SimpleModeButton from '../components/SimpleModeButton.jsx';
import { setTabFallback, useTabFallback } from '../lib/simpleMode.js';
import { useEffect, useState } from 'react';
import { Download, UserCog, Save, KeyRound, Users, Link2, Unlink, RefreshCw, Copy, Monitor, Sun, Moon, Bell, BellOff, Trash2, Languages, Contact as IdCard } from 'lucide-react';
import AppLayout from '../components/AppLayout.jsx';
import { canShareFile, shareFile, downloadFile, downloadIsSafe } from '../lib/pdf.js';
import { api } from '../lib/api.js';
import { Card, CardHeader, Button, Avatar, Spinner, Segmented, Switch, useToast } from '../components/ui.jsx';
import { TEXT_SIZES, FONTS, getTextSize, getFont, setTextSize, setFont } from '../lib/display.js';
import { useAuth } from '../lib/AuthContext.jsx';
import LanguageSwitch from '../components/LanguageSwitch.jsx';
import { getLang } from '../i18n/index.js';
import { getThemePref, setThemePref } from '../lib/theme.js';
import { hapticsEnabled, setHapticsEnabled, haptic } from '../lib/haptics.js';
import { pushOptedOut, getPushState, testCurrentDevice, enablePush, disablePush, iosNeedsInstall } from '../lib/push.js';
import { BUILD, buildLabel, fetchLatestBuild, applyUpdate } from '../lib/update.js';

const LINKABLE = ['schueler', 'klassensprecher'];

function LanguageCard() {
  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Sprache / Language" subtitle="Deutsch · English · Français" icon={Languages} />
      <div><LanguageSwitch /></div>
    </Card>
  );
}

export default function Konto() {
  const { user, updateName } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(user.name);
  const [busy, setBusy] = useState(false);

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await updateName(name.trim());
      toast.push('Gespeichert', 'success');
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppLayout title="Konto & Einstellungen">
      {/* Handy: eine Spalte (kompakt, untereinander). Tablet/Desktop: zwei
          Spalten, damit die Breite genutzt wird und keine überlange Seite entsteht. */}
      <div className="dbz-account max-w-4xl mx-auto grid grid-cols-1 gap-4 sm:grid-cols-2 items-start">
        <Card className="p-5 sm:col-span-2">
          <div className="flex flex-col sm:flex-row items-center sm:items-center gap-4 text-center sm:text-left">
            <Avatar name={user.name} size={72} />
            <div className="min-w-0 flex-1">
              <div className="text-title2 font-bold text-ivory truncate" data-noi18n>{user.name}</div>
              <div className="text-subhead text-sage-muted [overflow-wrap:anywhere]">{user.roleLabel} · {user.email}</div>
              {user.studentNumber && <div className="text-footnote text-sage-muted">Schülernummer <span className="font-mono" data-noi18n>{user.studentNumber}</span></div>}
            </div>
            {['schueler', 'klassensprecher'].includes(user.role) && (
              <a href="#/ausweis" className="inline-flex items-center gap-2 rounded-full bg-mint/10 px-4 h-10 text-subhead font-semibold text-mint-light dark:text-mint"><IdCard size={17} /> Schülerausweis</a>
            )}
          </div>
          <form onSubmit={save} className="mt-5 flex flex-col sm:flex-row gap-2 sm:items-end">
            <label className="block flex-1">
              <span className="text-footnote font-medium text-sage-muted">Anzeigename</span>
              <input className="input mt-1" value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <Button type="submit" disabled={busy || name.trim() === user.name}><Save size={17} /> Speichern</Button>
          </form>
        </Card>

        <h2 className="sm:col-span-2 mt-3 px-1 text-lg font-semibold text-ivory">App und Darstellung</h2>
        <LanguageCard />
        <ThemeCard />
        <NotificationsCard />
        <AppVersionCard />

        <h2 className="sm:col-span-2 mt-3 px-1 text-lg font-semibold text-ivory">Konten und Verknüpfungen</h2>
        {user.role === 'eltern' && <ParentChildrenCard />}
        {LINKABLE.includes(user.role) && <FamilyCodeCard />}

        <LinkedAccountsCard />
        <h2 className="sm:col-span-2 mt-3 px-1 text-lg font-semibold text-ivory">Sicherheit und Datenschutz</h2>
        <PasswordCard />
        <DataCopy key={user.id} />
        {!user.isDemo && !user.demo && <DeleteAccountCard />}
      </div>
    </AppLayout>
  );
}

function DataCopy() {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  // Für das iOS-Teilen-Menü braucht es nach dem Abruf eine eigene Tipp-Geste.
  useEffect(() => {
    if (!file) return undefined;
    const timer = setTimeout(() => setFile(null), 120000);
    return () => clearTimeout(timer);
  }, [file]);
  const prepare = async e => {
    e.preventDefault();
    const form = e.currentTarget;
    const password = new FormData(form).get('password');
    form.reset();
    setBusy(true);
    try {
      const result = await api.post('/me/export', { password });
      setFile(new File([JSON.stringify(result, null, 2)], 'Meine-DBZ-Daten.json', { type:'application/json' }));
    } catch (err) { toast.push(err.message, 'error'); }
    finally { setBusy(false); }
  };
  const save = async () => {
    try {
      if (downloadIsSafe()) downloadFile(file);
      else if (!await shareFile(file)) throw Error('Bitte im Browser herunterladen.');
      setFile(null);
    } catch (err) { toast.push(err.message, 'error'); }
  };
  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Meine Daten" icon={Download} />
      <p className="text-sm text-sage mb-3">Die JSON-Datei enthält Kontodaten, Anwesenheit, Abgabestatus und Tartil-Übungen deiner aktuellen Rolle. Nachrichten und Anhänge sind ausgenommen.</p>
      {!file ? <form onSubmit={prepare} className="space-y-3">
        <label className="block text-sm text-sage">Passwort für den Export
          <input className="input mt-1" name="password" type="password" autoComplete="current-password" required />
        </label>
        <Button type="submit" disabled={busy}>Datei vorbereiten</Button>
      </form> : <div className="space-y-2">
        <p role="status" className="text-sm text-sage">Für zwei Minuten bereit. Bewahre die Datei geschützt auf.</p>
        {downloadIsSafe() || canShareFile(file)
          ? <Button onClick={save}>{downloadIsSafe() ? 'Herunterladen' : 'In Dateien sichern'}</Button>
          : <p className="text-sm text-sage">Das Teilen-Menü ist hier nicht verfügbar. Öffne dein Konto in Safari oder am Computer.</p>}
        <Button variant="ghost" onClick={() => setFile(null)}>Verwerfen</Button>
      </div>}
    </Card>
  );
}

// Eltern: mit Kindern per Familien-Code verknüpfen und verwalten.
function ParentChildrenCard() {
  const toast = useToast();
  const [children, setChildren] = useState(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => api.get('/family/children').then((d) => setChildren(d.children));
  useEffect(() => { load(); }, []);

  const link = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { child } = await api.post('/family/link', { code: code.trim() });
      toast.push(`${child.name} verknüpft`, 'success');
      setCode('');
      load();
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const unlink = async (childId, name) => {
    if (!window.confirm(`Verknüpfung zu ${name} wirklich lösen?`)) return;
    try {
      await api.post('/family/unlink', { childId });
      toast.push('Verknüpfung gelöst', 'success');
      load();
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Meine Kinder" subtitle="Mit dem Familien-Code des Kindes verknüpfen" icon={Users} />
      <div className="space-y-4">
        {!children ? (
          <Spinner />
        ) : children.length === 0 ? (
          <p className="text-sm text-sage-muted">Noch kein Kind verknüpft. Gib unten den Familien-Code ein, den dein Kind (oder die Lehrkraft) dir gibt.</p>
        ) : (
          <ul className="divide-y divide-line">
            {children.map((c) => (
              <li key={c.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar name={c.name} size={36} />
                  <div className="min-w-0">
                    <div className="text-ivory truncate">{c.name}</div>
                    {c.className && <div className="text-xs text-sage-muted">{c.className}</div>}
                  </div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => unlink(c.id, c.name)} aria-label="Verknüpfung lösen">
                  <Unlink size={16} />
                </Button>
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={link} className="flex items-end gap-2">
          <label className="block flex-1">
            <span className="text-sm text-sage">Familien-Code</span>
            <input
              className="input mt-1 font-mono tracking-widest uppercase"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="z. B. K7F9QT"
              maxLength={8}
              required
            />
          </label>
          <Button type="submit" disabled={busy}><Link2 size={18} /> Verknüpfen</Button>
        </form>
      </div>
    </Card>
  );
}

// Schüler: eigener Familien-Code für die Eltern.
function FamilyCodeCard() {
  const toast = useToast();
  const [code, setCode] = useState(null);

  useEffect(() => { api.get('/me/family-code').then((d) => setCode(d.code)); }, []);

  const rotate = async () => {
    if (!window.confirm('Neuen Code erzeugen? Der alte Code funktioniert dann nicht mehr.')) return;
    try {
      const d = await api.post('/me/family-code/rotate');
      setCode(d.code);
      toast.push('Neuer Code erzeugt', 'success');
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast.push('Code kopiert', 'success');
    } catch {
      toast.push('Kopieren nicht möglich', 'error');
    }
  };

  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Familien-Code" subtitle="Gib diesen Code deinen Eltern, damit sie dich verknüpfen können" icon={Users} />
      <div>
        {!code ? (
          <Spinner />
        ) : (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono text-2xl tracking-[0.3em] text-ivory bg-subtle rounded-lg px-4 py-2">{code}</span>
            <Button size="sm" variant="outline" onClick={copy}><Copy size={16} /> Kopieren</Button>
            <Button size="sm" variant="ghost" onClick={rotate}><RefreshCw size={16} /> Neu</Button>
          </div>
        )}
        <p className="text-caption text-sage-muted mt-3">Nur an deine eigenen Eltern weitergeben. Bei Missbrauch einfach „Neu" drücken – der alte Code wird ungültig.</p>
      </div>
    </Card>
  );
}

// Darstellung: Hell/Dunkel, Textgröße, Schriftart, Haptik (pro Gerät).
function ThemeCard() {
  const [pref, setPref] = useState(getThemePref());
  const [haptics, setHaptics] = useState(hapticsEnabled());
  const [text, setText] = useState(getTextSize());
  const [font, setFontState] = useState(getFont());
  const choose = (k) => { setPref(k); setThemePref(k); };
  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Darstellung" subtitle="Gilt für dieses Gerät" icon={Sun} />
      <div className="space-y-5">
        <div>
          <div className="text-footnote font-medium text-sage-muted mb-2">Erscheinungsbild</div>
          <Segmented className="w-full" options={[['system', 'System'], ['light', 'Hell'], ['dark', 'Dunkel']]} value={pref} onChange={choose} />
        </div>

        <div>
          <div className="text-footnote font-medium text-sage-muted mb-2">Textgröße</div>
          <div className="flex items-end gap-3">
            <span className="text-footnote text-sage-muted pb-2">A</span>
            <Segmented className="flex-1" options={TEXT_SIZES.map((t) => [t.id, <span key={t.id} title={t.label}><span aria-hidden="true">{t.short}</span><span className="sr-only">{t.label}</span></span>])} value={text} onChange={(v) => { setText(v); setTextSize(v); }} size="sm" />
            <span className="text-title3 text-sage-muted pb-1">A</span>
          </div>
        </div>

        <div>
          <div className="text-footnote font-medium text-sage-muted mb-2">Schriftart</div>
          <div className="grid grid-cols-3 gap-2">
            {FONTS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => { setFontState(f.id); setFont(f.id); }}
                aria-pressed={font === f.id}
                className={['rounded-2xl px-2 py-3 text-center transition border',
                  font === f.id ? 'border-mint bg-mint/[0.06]' : 'border-line/70 bg-subtle/60 hover:bg-hover'].join(' ')}
              >
                <span className="block text-title2 text-ivory" style={{ fontFamily: f.css }}>{f.sample}</span>
                <span className="block text-footnote text-sage-muted mt-0.5">{f.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-2xl bg-subtle/70 border border-line/60 p-4">
          <div className="text-caption font-semibold text-sage-muted mb-1">Vorschau</div>
          <p className="text-body text-ivory font-semibold">Hausaufgabe: Sure al-Mulk 1–5</p>
          <p className="text-subhead text-sage">Bis Samstag, 12:00 · Audio aufnehmen und abgeben.</p>
        </div>

        <label className="flex items-center justify-between gap-3 text-body text-ivory">
          <span>Haptisches Feedback<span className="block text-footnote text-sage-muted">Kurzes Ticken beim Tippen (Android; iPhone ab iOS 18)</span></span>
          <Switch label="Haptisches Feedback" checked={haptics} onChange={(v) => { setHapticsEnabled(v); setHaptics(v); if (v) haptic(); }} />
        </label>
      </div>
    </Card>
  );
}

// Push-Benachrichtigungen für dieses Gerät.
function NotificationsCard() {
  const toast = useToast();
  const [state, setState] = useState(null); // { supported, subscribed, permission }
  const [busy, setBusy] = useState(false);
  const iosHint = iosNeedsInstall();

  useEffect(() => {
    let alive = true;
    (async () => {
      let s = await getPushState().catch(() => ({ supported: false }));
      // Standard: Benachrichtigungen AN. Ist die Erlaubnis bereits erteilt, aber
      // noch kein Abo aktiv, wird still automatisch angemeldet.
      if (alive && !pushOptedOut() && s.supported && !s.unavailable && s.permission === 'granted' && !s.subscribed) {
        try { await enablePush(); s = await getPushState(); } catch { /* egal */ }
      }
      if (alive) setState(s);
    })();
    return () => { alive = false; };
  }, []);

  const enable = async () => {
    setBusy(true);
    try { await enablePush(); try { localStorage.removeItem('dbz-push-optout'); } catch { /* egal */ } toast.push('Benachrichtigungen aktiviert'); setState(await getPushState()); }
    catch (err) { toast.push(err.message, 'error'); }
    finally { setBusy(false); }
  };
  const sendTest = async () => {
    setBusy(true);
    try {
      const r = await testCurrentDevice();
      toast.push(r.ok > 0 ? 'Der Dienst hat den Test für dieses Gerät angenommen. Prüfe, ob die Mitteilung angekommen ist.' : 'Test fehlgeschlagen. Prüfe die Mitteilungen auf diesem Gerät.', r.ok > 0 ? 'success' : 'error');
    } catch (err) { toast.push(err.message, 'error'); } finally { setBusy(false); }
  };
  const disable = async () => {
    setBusy(true);
    try { await disablePush(); try { localStorage.setItem('dbz-push-optout', '1'); } catch { /* egal */ } toast.push('Benachrichtigungen ausgeschaltet'); setState(await getPushState()); }
    catch (err) { toast.push(err.message, 'error'); }
    finally { setBusy(false); }
  };

  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Benachrichtigungen" subtitle="Neue Nachrichten, Ankündigungen, Hausaufgaben & Termine" icon={Bell} />
      <div>
        {!state ? (
          <p className="text-sm text-sage-muted">Wird geprüft …</p>
        ) : !state.supported ? (
          <p className="text-sm text-sage-muted">
            {window.Capacitor?.isNativePlatform?.()
              ? 'Diese App-Version kann iOS-Mitteilungen gerade nicht aktivieren. Prüfe, ob in TestFlight ein Update verfügbar ist.'
              : iosHint
              ? 'Auf iPhone/iPad: Öffne die App über „Teilen → Zum Home-Bildschirm", dann sind Benachrichtigungen möglich.'
              : 'Dieses Gerät bzw. dieser Browser unterstützt keine Push-Benachrichtigungen.'}
          </p>
        ) : state.permission === 'denied' ? (
          <p className="text-sm text-status-absent">
            {state.native ? 'Öffne Einstellungen → Mitteilungen → DBZ und aktiviere „Mitteilungen erlauben“.' : 'Benachrichtigungen sind im Browser blockiert. Bitte in den Website-Einstellungen wieder erlauben.'}
          </p>
        ) : state.unavailable && !state.subscribed ? (
          <p role="status" className="text-sm text-sage-muted">Die Anmeldung dieses Geräts konnte nicht geprüft werden.
            <button type="button" className="block min-h-11 font-medium text-mint-light" disabled={busy} onClick={async () => {
              setBusy(true);
              try { setState(await getPushState()); } finally { setBusy(false); }
            }}>Erneut prüfen</button></p>
        ) : state.subscribed ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-ivory text-sm">{state.unavailable ? 'Gerät registriert · Versand derzeit nicht verfügbar' : 'Aktiviert auf diesem Gerät'}</div>
              <div className="text-xs text-sage-muted">Mitteilungen lassen sich hier jederzeit ausschalten.</div>
            </div>
            <div className="flex gap-2 flex-wrap justify-end">
              <Button size="sm" variant="outline" onClick={sendTest} disabled={busy || state.unavailable}><Bell size={16} /> Test</Button>
              <Button size="sm" variant="outline" onClick={disable} disabled={busy}><BellOff size={16} /> Aus</Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-ivory text-sm">Auf diesem Gerät aktivieren</div>
              <div className="text-xs text-sage-muted">Einmalig erlauben – danach bleibst du auf dem Laufenden.</div>
            </div>
            <Button size="sm" onClick={enable} disabled={busy}><Bell size={16} /> An</Button>
          </div>
        )}
        <EmailDigestRow />
      </div>
    </Card>
  );
}

// Tägliche E-Mail-Zusammenfassung (nur Anzahlen, höchstens einmal am Tag).
// Nur sichtbar, wenn das Konto eine echte E-Mail-Adresse hat.
function EmailDigestRow() {
  const toast = useToast();
  const [st, setSt] = useState(null);
  useEffect(() => { api.get('/me/email-digest').then(setSt).catch(() => setSt(null)); }, []);
  if (!st?.deliverable) return null;
  const toggle = async (on) => {
    setSt({ ...st, on });
    try { setSt(await api.post('/me/email-digest', { on })); toast.push(on ? 'E-Mail-Zusammenfassung eingeschaltet' : 'E-Mail-Zusammenfassung ausgeschaltet'); }
    catch (err) { setSt({ ...st }); toast.push(err.message, 'error'); }
  };
  return (
    <div className="mt-4 pt-4 border-t border-line flex items-center justify-between gap-3">
      <div>
        <div className="text-ivory text-sm">Tägliche Zusammenfassung per E-Mail</div>
        <div className="text-xs text-sage-muted">
          {st.service ? 'Höchstens einmal am Tag, nur wenn etwas Neues da ist. Ohne Inhalte, nur die Anzahl.' : 'Höchstens einmal am Tag, nur wenn etwas Neues da ist. Der E-Mail-Versand wird gerade eingerichtet.'}
        </div>
      </div>
      <Switch label="Tägliche Zusammenfassung per E-Mail" checked={st.on} onChange={toggle} />
    </div>
  );
}

// Mehrere eigene Konten (z. B. Lehrkraft UND Schüler) verknüpfen. Danach werden
// die Benachrichtigungen aller Konten auf der Startseite gebündelt und man kann
// ohne erneutes Passwort wechseln.
function LinkedAccountsCard() {
  const toast = useToast();
  const { user } = useAuth();
  const isAdmin = user.role === 'super_admin' || user.role === 'leitung';
  const [accounts, setAccounts] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => api.get('/me/linked-accounts').then((d) => setAccounts(d.accounts)).catch(() => setAccounts([]));
  useEffect(() => { load(); }, []);

  const link = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { account } = await api.post('/me/link-account', { email: email.trim(), password });
      toast.push(`${account.name} verknüpft`, 'success');
      setEmail(''); setPassword('');
      load();
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const unlink = async (id, name) => {
    if (!window.confirm(`Verknüpfung zu ${name} wirklich lösen?`)) return;
    try {
      await api.post('/me/unlink-account', { id });
      toast.push('Verknüpfung gelöst', 'success');
      load();
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  return (
    <Card className="p-4 sm:p-5 sm:col-span-2">
      <CardHeader title="Verknüpfte Konten" subtitle="Mehrere eigene Konten (z. B. als Lehrkraft und als Schüler) zusammenführen" icon={Users} />
      <div className="space-y-4">
        {!accounts ? (
          <Spinner />
        ) : accounts.length === 0 ? (
          <p className="text-sm text-sage-muted">Noch keine weiteren Konten verknüpft. Hast du z. B. ein zweites Konto als Schüler, kannst du es unten hinzufügen – danach siehst du alle Benachrichtigungen auf der Startseite und kannst schnell wechseln.</p>
        ) : (
          <ul className="divide-y divide-line">
            {accounts.map((a) => (
              <li key={a.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar name={a.name} size={36} />
                  <div className="min-w-0">
                    <div className="text-ivory truncate">{a.name}</div>
                    <div className="text-xs text-sage-muted">{a.roleLabel}{a.unread > 0 ? ` · ${a.unread} ungelesen` : ''}</div>
                  </div>
                </div>
                {isAdmin && (
                  <Button size="sm" variant="ghost" onClick={() => unlink(a.id, a.name)} aria-label="Verknüpfung lösen">
                    <Unlink size={16} />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        {isAdmin ? (
          <form onSubmit={link} className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="block">
                <span className="text-sm text-sage">E-Mail des anderen Kontos</span>
                <input type="email" autoComplete="off" className="input mt-1" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="z. B. name@dbz.de" required />
              </label>
              <label className="block">
                <span className="text-sm text-sage">Passwort des anderen Kontos</span>
                <input type="password" autoComplete="off" className="input mt-1" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </label>
            </div>
            <Button type="submit" disabled={busy}><Link2 size={18} /> Konto verknüpfen</Button>
            <p className="text-caption text-sage-muted">
              Das verknüpft <strong>dein aktuelles</strong> Konto mit dem oben angegebenen (du musst dessen Passwort kennen).
              Um zwei <strong>fremde</strong> Konten miteinander zu verknüpfen – ohne deren Passwort zu kennen –, nutze
              stattdessen „Verwaltung → Nutzer → Konten verknüpfen".
            </p>
          </form>
        ) : (
          <p className="text-caption text-sage-muted">Nur Administrator/Leitung können Konten verknüpfen. Wende dich an sie, wenn du mehrere Rollen (z. B. Schüler- und Lehrerkonto) zusammenführen möchtest.</p>
        )}
      </div>
    </Card>
  );
}

function PasswordCard() {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);

  const change = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.patch('/me/password', { currentPassword: current, newPassword: next });
      toast.push('Passwort geändert – andere Geräte wurden abgemeldet', 'success');
      setCurrent('');
      setNext('');
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  // Verlorenes Handy o. Ä.: alle anderen Anmeldungen sofort beenden.
  const logoutEverywhere = async () => {
    setBusy(true);
    try {
      await api.post('/me/logout-everywhere', {});
      toast.push('Alle anderen Geräte wurden abgemeldet', 'success');
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="Passwort ändern" icon={KeyRound} />
      <form onSubmit={change} className="space-y-3">
        <label className="block">
          <span className="text-sm text-sage">Aktuelles Passwort</span>
          <input type="password" autoComplete="current-password" className="input mt-1" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </label>
        <label className="block">
          <span className="text-sm text-sage">Neues Passwort (mind. 8 Zeichen)</span>
          <input type="password" autoComplete="new-password" className="input mt-1" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} />
        </label>
        <Button type="submit" disabled={busy}><KeyRound size={18} /> Passwort ändern</Button>
      </form>
      <div className="mt-4 pt-4 border-t border-line/70 space-y-2">
        <p className="text-sm text-sage">Gerät verloren oder an einem fremden Gerät angemeldet? Hier beendest du alle anderen Anmeldungen. Auf diesem Gerät bleibst du angemeldet.</p>
        <Button type="button" variant="outline" disabled={busy} onClick={logoutEverywhere}>Auf allen anderen Geräten abmelden</Button>
      </div>
    </Card>
  );
}

// Eigenes Konto endgültig löschen (DSGVO / App-Store-Pflicht).
function DeleteAccountCard() {
  const { logout } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  // Bestätigungswort je Sprache (beide werden akzeptiert).
  const word = { en: 'DELETE', fr: 'SUPPRIMER' }[getLang()] || 'LÖSCHEN';
  const ready = password && ['LÖSCHEN', 'DELETE', 'SUPPRIMER'].includes(confirm.trim().toUpperCase());

  const remove = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      await api.del('/me', { password });
      toast.push('Dein Konto wurde gelöscht', 'success');
      await logout().catch(() => {});
    } catch (err) {
      toast.push(err.message, 'error');
      setBusy(false);
    }
  };

  return (
    <Card className="p-4 sm:p-5 border-status-absent/40">
      <CardHeader title="Konto löschen" subtitle="Endgültig – kann nicht rückgängig gemacht werden" icon={Trash2} />
      <div className="space-y-3">
        {!open ? (
          <Button variant="outline" onClick={() => setOpen(true)} className="text-status-absent border-status-absent/50">
            <Trash2 size={18} /> Mein Konto löschen …
          </Button>
        ) : (
          <form onSubmit={remove} className="space-y-3">
            <div className="rounded-lg border border-status-absent/40 bg-status-absent/10 p-3 text-sm text-sage space-y-1">
              <p className="text-ivory font-medium">Was passiert beim Löschen?</p>
              <p>Gelöscht werden: deine Anmeldung, Name und E-Mail, deine Rollenkonten, Push-Geräte und deine hochgeladenen Abgaben (Audios, Fotos, Dateien).</p>
              <p>Bleibt für die Schule erhalten: Anwesenheit und Bewertungen (Schulunterlagen).</p>
              <p>Deine Lehrkraft wird informiert. Möchtest du später wieder dabei sein, musst du dich neu registrieren.</p>
            </div>
            <label className="block">
              <span className="text-sm text-sage">Passwort zur Bestätigung</span>
              <input type="password" autoComplete="current-password" className="input mt-1" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </label>
            <label className="block">
              <span data-noi18n className="text-sm text-sage">{word === 'DELETE' ? <>Type <b className="text-ivory">DELETE</b></> : word === 'SUPPRIMER' ? <>Tape <b className="text-ivory">SUPPRIMER</b></> : <>Tippe <b className="text-ivory">LÖSCHEN</b> ein</>}</span>
              <input className="input mt-1" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoCapitalize="characters" />
            </label>
            <div className="flex gap-2 flex-wrap">
              <Button type="submit" variant="danger" disabled={!ready || busy}><Trash2 size={18} /> {busy ? 'Löscht …' : 'Endgültig löschen'}</Button>
              <Button type="button" variant="ghost" onClick={() => { setOpen(false); setPassword(''); setConfirm(''); }}>Abbrechen</Button>
            </div>
          </form>
        )}
      </div>
    </Card>
  );
}

// App-Version + manuell nach Updates suchen (die App aktualisiert sich sonst
// beim Öffnen automatisch).
function AppVersionCard() {
  const toast = useToast();
  const fallback = useTabFallback();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    const latest = await fetchLatestBuild();
    setBusy(false);
    if (latest && latest !== BUILD && BUILD !== 'dev') { applyUpdate(latest, true); return; }
    toast.push(latest ? 'Du hast bereits die neueste Version.' : 'Gerade keine Verbindung zum Server.', latest ? 'success' : 'error');
  };
  return (
    <Card className="p-4 sm:p-5">
      <CardHeader title="App-Version" subtitle="Die App aktualisiert sich beim Öffnen automatisch" icon={RefreshCw} />
      <details className="text-footnote mb-3" onToggle={e=>{
        if(e.currentTarget.open) e.currentTarget.querySelector('output').textContent = deviceHealth.errors + ' / ' + deviceHealth.stalls + ' · Bildpausen nach Tippen ab 100 ms · '+deviceHealth.slowFrames+' (max. '+deviceHealth.longest+' ms)';
      }}>
        <summary className="min-h-11 py-3 font-medium">Gerätediagnose</summary>
        <FrameTest/>
        <p>Fehler / Verzögerungen <output className="font-semibold tabular-nums" /></p>
        <p className="text-sage-muted">Nur auf diesem Gerät seit dem letzten Laden. Verzögerungen über 1,5 Sekunden können auch durch das Betriebssystem entstehen.</p>
      </details>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="text-sm text-sage">Stand: <span className="text-ivory">{buildLabel()}</span></div>
        <Button size="sm" variant="outline" onClick={check} loading={busy}><RefreshCw size={16} /> Nach Updates suchen</Button>
      </div>
      {fallback && (
        <div className="mt-3 border-t border-line pt-3">
          <p role="status" className="mb-2 text-sm text-sage">Die iOS-Leiste hat nicht reagiert. Du kannst mit der Web-Leiste weiterarbeiten.</p>
          <Button size="sm" variant="outline" onClick={() => setTabFallback(false)}>iOS-Leiste erneut versuchen</Button>
        </div>
      )}
      <SimpleModeButton />
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-footnote text-sage-muted">
        <a href="#/impressum" className="hover:underline">Impressum</a><a href="#/datenschutz" className="hover:underline">Datenschutz</a>
      </p>
    </Card>
  );
}

function FrameTest(){
  const [running,run]=useState(false);
  const [result,setResult]=useState('');
  useEffect(()=>{
    if(!running)return;
    let id,first,last,count=0,stalls=0,max=0;
    function frame(t){
      if(first===undefined)first=t;
      if(last!==undefined){
        count++;
        const gap=t-last;
        max=Math.max(max,gap);
        if(gap>50)stalls++;
      }
      last=t;
      if(t-first<4000)id=requestAnimationFrame(frame);
      else {
        setResult(Math.round(count*1000/(t-first))+' Bilder/s · '+stalls+' Pausen über 50 ms · längste Pause '+Math.round(max)+' ms.'+(stalls?' Probiere den einfachen Modus und vergleiche erneut.':''));
        run(false);
      }
    }
    const stop=()=>{if(document.hidden){cancelAnimationFrame(id);setResult('Messung unterbrochen. Bitte App geöffnet lassen.');run(false);}};
    document.addEventListener('visibilitychange',stop);
    id=requestAnimationFrame(frame);
    return ()=>{cancelAnimationFrame(id);document.removeEventListener('visibilitychange',stop);};
  },[running]);
  return <div className="mb-4">
    <Button size="sm" variant="outline" disabled={running} onClick={()=>run(true)}>Bildfluss testen</Button>
    <p role="status" className="mt-2 text-sm">{running?'Vier Sekunden lang hier scrollen …':result||'Lokale Messung der Bildintervalle. Es werden keine Daten gesendet.'}</p>
  </div>;
}
