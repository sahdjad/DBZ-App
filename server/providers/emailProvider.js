// EmailProvider – austauschbare E-Mail-Anbindung (docs/INTEGRATIONS.md §5).
//
// Ohne Konfiguration läuft der "log"-Modus: E-Mails werden protokolliert, nicht
// versendet (Pilot/Dev). Wird EMAIL_API_URL gesetzt, werden E-Mails per HTTP-API
// versendet – kein zusätzliches npm-Paket.
//
// Unterstützte Formate (automatisch an der Adresse erkannt):
//   - Brevo   (https://api.brevo.com/v3/smtp/email, Schlüssel im Kopf "api-key";
//              Gratis-Tarif 300 E-Mails/Tag, Absender-Adresse ohne eigene Domain möglich)
//   - Resend und eigene Webhooks: { from, to, subject, text, html, headers } als JSON,
//              Schlüssel als Bearer-Token
//
// ENV:
//   EMAIL_API_URL   HTTP-Endpunkt des Dienstes
//   EMAIL_API_KEY   Zugangsschlüssel des Dienstes
//   EMAIL_FROM      Absender, z. B. "DBZ <info@example.org>"

export const emailMode = () => (process.env.EMAIL_API_URL ? 'http' : 'log');

/** "DBZ <info@example.org>" -> { name: 'DBZ', email: 'info@example.org' } */
export function parseAddress(value) {
  const s = String(value || '').trim();
  const m = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(s);
  if (m) return { name: m[1].replace(/^"|"$/g, '').trim() || undefined, email: m[2] };
  return { email: s };
}

/** Baut die Anfrage passend zum Dienst (rein, testbar). */
export function buildRequest({ url, key, from, to, subject, text, html, headers }) {
  const isBrevo = /(^|\.)brevo\.com$/i.test((() => { try { return new URL(url).hostname; } catch { return ''; } })());
  if (isBrevo) {
    const sender = parseAddress(from);
    return {
      headers: { 'content-type': 'application/json', accept: 'application/json', ...(key ? { 'api-key': key } : {}) },
      body: {
        sender,
        to: [{ email: to }],
        subject,
        textContent: text,
        ...(html ? { htmlContent: html } : {}),
        ...(headers ? { headers } : {}),
      },
    };
  }
  return {
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: { from, to, subject, text, html: html || undefined, ...(headers ? { headers } : {}) },
  };
}

export async function sendEmail({ to, subject, text, html, headers }) {
  const from = process.env.EMAIL_FROM || 'DBZ <no-reply@deen-bildungszentrum>';
  if (emailMode() === 'http') {
    try {
      const req = buildRequest({ url: process.env.EMAIL_API_URL, key: process.env.EMAIL_API_KEY, from, to, subject, text, html, headers });
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(process.env.EMAIL_API_URL, {
        method: 'POST',
        signal: ctrl.signal,
        headers: req.headers,
        body: JSON.stringify(req.body),
      });
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { ok: true, provider: 'http' };
    } catch (err) {
      console.error('[email] Versand fehlgeschlagen:', err.message);
      return { ok: false, error: err.message, provider: 'http' };
    }
  }
  // log-Modus: nicht versenden, nur protokollieren (die DBZ kann z. B. einen
  // Passwort-Link aus dem Server-Log manuell weitergeben).
  console.log(`[email:log] an=${to} betreff="${subject}"\n${text}`);
  return { ok: true, provider: 'log' };
}
