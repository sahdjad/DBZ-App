// Apple-Push (APNs) für die native iPhone-App – OHNE externe Abhängigkeit.
//
// Die App (mobile/, Capacitor) meldet beim Start ein Geräte-Token an
// (POST /api/push/apns). Der Server schickt dieselben Meldungen wie beim
// Web-Push zusätzlich über Apple: HTTP/2 an api.push.apple.com, angemeldet mit
// einem ES256-JWT aus dem APNs-Schlüssel (.p8) des Apple-Developer-Kontos.
//
// Umgebung (Render):
//   APNS_KEY_P8     Inhalt der .p8-Datei (mit BEGIN/END-Zeilen)
//   APNS_KEY_ID     Key ID des Schlüssels (10 Zeichen)
//   APNS_TEAM_ID    Team-ID des Apple-Developer-Kontos (10 Zeichen)
//   APNS_BUNDLE_ID  optional, Standard org.deenbildungszentrum.dbz
//   APNS_SANDBOX=1  optional: Entwicklungs-Server (nur für direkt aus Xcode
//                   installierte Builds; TestFlight/App Store = Produktion)
// Ohne diese Variablen ist APNs einfach aus – nichts bricht.

import crypto from 'node:crypto';
import http2 from 'node:http2';

const b64url = (buf) =>
  Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Beim Einfügen ins Render-Feld gehen leicht Zeilenumbrüche verloren: Schlüssel
// aus dem Base64-Teil neu zusammensetzen.
export function normalizeP8(raw) {
  const body = String(raw || '')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\\n/g, '')
    .replace(/\s+/g, '');
  if (!body) return '';
  const lines = body.match(/.{1,64}/g) || [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
}

export function apnsConfig(env = process.env) {
  const keyId = String(env.APNS_KEY_ID || '').trim();
  const teamId = String(env.APNS_TEAM_ID || '').trim();
  const p8 = normalizeP8(env.APNS_KEY_P8);
  if (!keyId || !teamId || !p8) return null;
  let key;
  try { key = crypto.createPrivateKey(p8); } catch { return null; }
  return {
    keyId, teamId, key,
    bundleId: String(env.APNS_BUNDLE_ID || 'org.deenbildungszentrum.dbz').trim(),
    host: env.APNS_SANDBOX === '1' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com',
  };
}

let cached = null; // { token, at, keyId }
// Apple: Token höchstens alle 20 Minuten neu, spätestens nach 60 Minuten ungültig.
export function apnsJwt(cfg, now = Date.now()) {
  if (cached && cached.keyId === cfg.keyId && now - cached.at < 40 * 60 * 1000) return cached.token;
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: cfg.keyId }));
  const payload = b64url(JSON.stringify({ iss: cfg.teamId, iat: Math.floor(now / 1000) }));
  const input = `${header}.${payload}`;
  const sig = crypto.sign('sha256', Buffer.from(input), { key: cfg.key, dsaEncoding: 'ieee-p1363' });
  cached = { token: `${input}.${b64url(sig)}`, at: now, keyId: cfg.keyId };
  return cached.token;
}

// Geräte-Token von Apple: Hex, 64 Zeichen (künftig evtl. länger).
export const isApnsToken = (t) => typeof t === 'string' && /^[0-9a-f]{64,200}$/i.test(t);

// Meldung im Format von Apple. url/as wie beim Web-Push (Antippen öffnet die Seite).
export function apnsPayload({ title, body, url, as, tag }) {
  const out = { aps: { alert: { title: String(title || 'DBZ'), body: String(body || '') }, sound: 'default' } };
  if (tag) out.aps['thread-id'] = String(tag);
  if (url) out.url = String(url);
  if (as) out.as = String(as);
  return out;
}

// Ein Versand (HTTP/2). Rückgabe { status, reason }. Austauschbar für Tests.
let transport = (cfg, token, payload) => new Promise((resolve) => {
  let client;
  try { client = http2.connect(cfg.host); } catch (err) { resolve({ status: 0, reason: err.message }); return; }
  client.on('error', (err) => resolve({ status: 0, reason: err.message }));
  const req = client.request({
    ':method': 'POST',
    ':path': `/3/device/${token}`,
    authorization: `bearer ${apnsJwt(cfg)}`,
    'apns-topic': cfg.bundleId,
    'apns-push-type': 'alert',
    'apns-priority': '10',
    'apns-expiration': String(Math.floor(Date.now() / 1000) + 86400),
    'content-type': 'application/json',
  });
  let status = 0; let data = '';
  req.setTimeout(15000, () => { req.close(); });
  req.on('response', (h) => { status = Number(h[':status']) || 0; });
  req.setEncoding('utf8');
  req.on('data', (c) => { data += c; });
  req.on('end', () => {
    client.close();
    let reason = '';
    try { reason = JSON.parse(data || '{}').reason || ''; } catch { /* egal */ }
    resolve({ status, reason });
  });
  req.on('error', (err) => { client.close(); resolve({ status: 0, reason: err.message }); });
  req.end(JSON.stringify(payload));
});
export function setApnsTransport(fn) { transport = fn; }

// Token nicht (mehr) gültig -> Eintrag löschen.
export const apnsTokenGone = (r) => r.status === 410 || (r.status === 400 && /BadDeviceToken|DeviceTokenNotForTopic/.test(r.reason || ''));

export async function sendApns(cfg, token, payloadObj) {
  return transport(cfg, token, apnsPayload(payloadObj));
}
