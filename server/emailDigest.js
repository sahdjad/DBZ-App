// Tägliche E-Mail-Zusammenfassung ungelesener Mitteilungen.
//
// Grundsätze:
// - Läuft nur, wenn ein echter E-Mail-Dienst eingerichtet ist (EMAIL_API_URL).
// - Höchstens EINE E-Mail pro Adresse und Tag, nur wenn es Ungelesenes gibt.
// - Die E-Mail nennt nur Anzahlen je Bereich – keine Namen, keine Inhalte
//   (Datenschutz: Inhalte bleiben in der App).
// - Jede E-Mail hat einen Abmeldelink (ohne Anmeldung) und den Kopf
//   "List-Unsubscribe"; im Konto gibt es denselben Schalter.
// - Platzhalter- und Demo-Adressen bekommen nie eine E-Mail.
// - „Passwort vergessen“ ist davon unabhängig und wird immer zugestellt.

import crypto from 'node:crypto';
import { db, isSupabaseDegraded } from './store.js';
import { JWT_SECRET } from './auth.js';
import { sendEmail, emailMode } from './providers/emailProvider.js';

const DEFAULT_SKIP_DOMAINS = ['dbz.de', 'dbz-intern.de', 'example.com', 'example.org', 'example.net', 'localhost'];
const SKIP_TLDS = ['test', 'invalid', 'local', 'example', 'localhost'];
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Ob an diese Adresse überhaupt eine Benachrichtigungs-E-Mail gehen darf. */
export function isDeliverableEmail(email, extraSkip = process.env.EMAIL_SKIP_DOMAINS || '') {
  const e = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(e)) return false;
  const domain = e.split('@')[1];
  const skip = new Set([...DEFAULT_SKIP_DOMAINS, ...extraSkip.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)]);
  if (skip.has(domain)) return false;
  if ([...skip].some((d) => domain.endsWith(`.${d}`))) return false;
  if (SKIP_TLDS.includes(domain.split('.').pop())) return false;
  return true;
}

/** Ordnet einen Mitteilungstyp einem Bereich zu (für die Anzahl je Bereich). */
export function digestCategory(type) {
  const t = String(type || '');
  if (t === 'message') return 'Nachrichten';
  if (t === 'announcement') return 'Ankündigungen';
  if (t.startsWith('event') || t === 'lesson' || t === 'checkin_open') return 'Termine und Unterricht';
  if (t.startsWith('assignment') || t.startsWith('submission') || t.startsWith('review') || t === 'deadline'
    || t === 'family_review' || t === 'extension_granted' || t === 'material_new') return 'Hausaufgaben';
  if (t.startsWith('exam') || t === 'report_released') return 'Prüfungen und Berichte';
  if (t.startsWith('hifz')) return 'Hifz';
  if (t.startsWith('absence')) return 'Abwesenheit';
  return 'Sonstiges';
}

// --- Abmeldelink ----------------------------------------------------------------

const sign = (email) => crypto.createHmac('sha256', JWT_SECRET).update(`email-digest:${email}`).digest('base64url').slice(0, 32);

export function unsubscribeToken(email) {
  const e = String(email || '').trim().toLowerCase();
  return `${Buffer.from(e).toString('base64url')}.${sign(e)}`;
}

/** Gibt die Adresse zurück, wenn der Abmelde-Schlüssel echt ist, sonst null. */
export function verifyUnsubscribeToken(token) {
  const [b64, sig] = String(token || '').split('.');
  if (!b64 || !sig) return null;
  let email;
  try { email = Buffer.from(b64, 'base64url').toString('utf8'); } catch { return null; }
  const expected = sign(email);
  if (sig.length !== expected.length) return null;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? email : null;
}

/** Schaltet die Zusammenfassung für alle Konten mit dieser Adresse an/aus. */
export function setDigestForEmail(email, on) {
  const e = String(email || '').trim().toLowerCase();
  let n = 0;
  for (const u of db.all('users')) {
    if (u.email && u.email.toLowerCase() === e) { u.emailDigest = !!on; n++; }
  }
  if (n) db.commit();
  return n;
}

// --- Empfänger und Inhalt -------------------------------------------------------

/**
 * Sammelt je E-Mail-Adresse die ungelesenen Mitteilungen seit `since` (rein, testbar).
 * Mehrere Rollenkonten mit derselben Adresse ergeben EINE E-Mail.
 */
export function digestRecipients(users, notifications, since) {
  const sinceMs = new Date(since).getTime();
  const byUser = new Map();
  for (const n of notifications) {
    if (n.read || new Date(n.createdAt).getTime() <= sinceMs) continue;
    const list = byUser.get(n.userId) || [];
    list.push(n);
    byUser.set(n.userId, list);
  }
  const byEmail = new Map();
  for (const u of users) {
    if (u.status === 'disabled' || u.status === 'pending' || u.emailDigest === false) continue;
    if (!isDeliverableEmail(u.email)) continue;
    const notes = byUser.get(u.id);
    if (!notes?.length) continue;
    const key = u.email.trim().toLowerCase();
    const entry = byEmail.get(key) || { email: key, name: u.name || '', lang: u.lang || 'de', counts: {}, total: 0 };
    for (const n of notes) {
      const c = digestCategory(n.type);
      entry.counts[c] = (entry.counts[c] || 0) + 1;
      entry.total++;
    }
    byEmail.set(key, entry);
  }
  // Konten mit derselben Adresse, die abbestellt haben, gelten für die Adresse.
  for (const u of users) {
    if (u.emailDigest === false && u.email) byEmail.delete(u.email.trim().toLowerCase());
  }
  return [...byEmail.values()];
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Baut Betreff, Text und HTML der Zusammenfassung (rein, testbar). */
export function buildDigest({ counts, total, appUrl, unsubscribeUrl }) {
  const lines = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const subject = total === 1 ? 'DBZ: 1 neue Mitteilung' : `DBZ: ${total} neue Mitteilungen`;
  const text = [
    'As-salāmu ʿalaykum,',
    '',
    `in der DBZ-App ${total === 1 ? 'wartet 1 neue Mitteilung' : `warten ${total} neue Mitteilungen`} auf dich:`,
    '',
    ...lines.map(([c, n]) => `• ${c}: ${n}`),
    '',
    `Zur App: ${appUrl}`,
    '',
    '—',
    'Diese Zusammenfassung kommt höchstens einmal am Tag.',
    `Abbestellen: ${unsubscribeUrl}`,
    '(Oder in der App unter Konto → Benachrichtigungen.)',
  ].join('\n');
  const html = `<!doctype html><html lang="de"><body style="margin:0;background:#F7F6F2;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1B2B26">
<div style="max-width:480px;margin:0 auto;padding:24px 16px">
<div style="background:#fff;border-radius:16px;padding:24px;border:1px solid #E6E3DA">
<p style="margin:0 0 12px">As-salāmu ʿalaykum,</p>
<p style="margin:0 0 16px">in der DBZ-App ${total === 1 ? 'wartet <b>1 neue Mitteilung</b>' : `warten <b>${total} neue Mitteilungen</b>`} auf dich:</p>
<table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 20px">
${lines.map(([c, n]) => `<tr><td style="padding:6px 0;border-bottom:1px solid #EFEDE6">${esc(c)}</td><td style="padding:6px 0;border-bottom:1px solid #EFEDE6;text-align:right;font-weight:600">${n}</td></tr>`).join('\n')}
</table>
<a href="${esc(appUrl)}" style="display:inline-block;background:#07382E;color:#fff;text-decoration:none;padding:12px 20px;border-radius:999px;font-weight:600">DBZ-App öffnen</a>
</div>
<p style="font-size:12px;color:#6B7A74;margin:16px 4px 0">Diese Zusammenfassung kommt höchstens einmal am Tag. <a href="${esc(unsubscribeUrl)}" style="color:#6B7A74">Abbestellen</a> – oder in der App unter Konto → Benachrichtigungen.</p>
</div></body></html>`;
  return { subject, text, html };
}

export const appBaseUrl = () => (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');

/**
 * Versendet die Zusammenfassung (einmal pro Kalendertag, ab DIGEST_HOUR Uhr Schulzeit).
 * Gibt zurück, was passiert ist – für Tests und Protokoll.
 */
export async function runEmailDigest({ now = new Date(), force = false } = {}) {
  if (emailMode() !== 'http' && !force) return { ok: true, skipped: 'kein E-Mail-Dienst' };
  if (isSupabaseDegraded()) return { ok: true, skipped: 'Datenbank nicht erreichbar' };
  const appUrl = appBaseUrl();
  if (!appUrl) return { ok: true, skipped: 'APP_URL fehlt' };
  const org = db.all('organizations')[0];
  if (!org) return { ok: true, skipped: 'keine Organisation' };
  const hour = Number(process.env.EMAIL_DIGEST_HOUR || 17);
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (!force && (now.getHours() < hour || org.emailDigestLastDay === day)) return { ok: true, skipped: 'nicht fällig' };
  // Höchstens die letzten 48 Stunden (falls der Server lange schlief).
  const floor = now.getTime() - 48 * 3600000;
  const since = new Date(Math.max(floor, new Date(org.emailDigestLastAt || 0).getTime() || floor));
  // Vor dem Versand merken -> bei Neustart mitten im Versand nie doppelt.
  org.emailDigestLastDay = day;
  org.emailDigestLastAt = now.toISOString();
  db.commit();
  const limit = Number(process.env.EMAIL_DAILY_LIMIT || 250);
  const recipients = digestRecipients(db.all('users'), db.all('notifications'), since).slice(0, limit);
  let sent = 0;
  let failed = 0;
  for (const r of recipients) {
    const unsubscribeUrl = `${appUrl}/api/email/abmelden?t=${unsubscribeToken(r.email)}`;
    const mail = buildDigest({ ...r, appUrl, unsubscribeUrl });
    const res = await sendEmail({
      to: r.email,
      ...mail,
      headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    });
    if (res.ok) sent++; else failed++;
  }
  if (recipients.length) console.log(`[email] Zusammenfassung: ${sent} gesendet, ${failed} fehlgeschlagen`);
  return { ok: true, sent, failed };
}
