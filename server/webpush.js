// Web-Push (Browser-Benachrichtigungen) OHNE externe Abhängigkeit.
//
// Implementiert die nötigen Standards mit Node-Bordmitteln (node:crypto):
//   - VAPID (RFC 8292): signierter ES256-JWT als Absendernachweis
//   - Nutzlast-Verschlüsselung aes128gcm (RFC 8188/8291): ECDH P-256 + HKDF
//
// Schlüssel werden bei Bedarf einmalig erzeugt und im Store (mit)gesichert, so
// dass sie über Neustarts/Deployments stabil bleiben. Optional per Umgebung
// (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT) vorgebbar.

import crypto from 'node:crypto';
import { db, newId } from './store.js';
import { ROLE_LABELS } from './rbac.js';
import { translateFor } from './i18n.js';
import { apnsConfig, isApnsToken, sendApns, apnsTokenGone } from './apns.js';

const b64url = (buf) =>
  Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (str) => Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

let vapid = null; // { publicB64, privateKey: KeyObject, subject }

function privateKeyFromJwk(jwk) {
  return crypto.createPrivateKey({ key: jwk, format: 'jwk' });
}

function loadOrCreateVapid() {
  if (vapid) return vapid;
  const subject = process.env.VAPID_SUBJECT || 'mailto:info@deenbildungszentrum.de';

  // 1) Aus Umgebung (Public = roher Punkt b64url, Private = d b64url)
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    const rawPub = unb64url(process.env.VAPID_PUBLIC_KEY);
    const jwk = {
      kty: 'EC', crv: 'P-256',
      x: b64url(rawPub.subarray(1, 33)), y: b64url(rawPub.subarray(33, 65)),
      d: b64url(unb64url(process.env.VAPID_PRIVATE_KEY)),
    };
    vapid = { publicB64: process.env.VAPID_PUBLIC_KEY, privateKey: privateKeyFromJwk(jwk), subject };
    return vapid;
  }

  // 2) Aus Store, sonst einmalig erzeugen und persistieren.
  let rec = db.all('push_keys')[0];
  if (!rec) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = privateKey.export({ format: 'jwk' }); // { kty, crv, x, y, d }
    const rawPub = Buffer.concat([Buffer.from([4]), unb64url(jwk.x), unb64url(jwk.y)]);
    rec = { id: 'vapid', jwk, publicB64: b64url(rawPub), createdAt: new Date().toISOString() };
    db.insert('push_keys', rec);
  }
  vapid = { publicB64: rec.publicB64, privateKey: privateKeyFromJwk(rec.jwk), subject };
  return vapid;
}

export function getPublicKeyB64() {
  return loadOrCreateVapid().publicB64;
}
export function pushConfigured() {
  if (process.env.PUSH_DISABLED === '1') return false;
  try { loadOrCreateVapid(); return true; } catch { return false; }
}

// --- VAPID-Autorisierung ------------------------------------------------------
function vapidAuth(endpoint) {
  const { publicB64, privateKey, subject } = loadOrCreateVapid();
  const aud = new URL(endpoint).origin;
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64url(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const signingInput = `${header}.${payload}`;
  const sig = crypto.sign('sha256', Buffer.from(signingInput), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return { authorization: `vapid t=${signingInput}.${b64url(sig)}, k=${publicB64}` };
}

// --- Nutzlast-Verschlüsselung (aes128gcm) ------------------------------------
export function encryptPayload(plaintext, p256dhB64, authB64) {
  const uaPublic = unb64url(p256dhB64); // Client-Public (65 Byte)
  const authSecret = unb64url(authB64); // 16 Byte
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); // Server-Ephemeral-Public (65 Byte)
  const shared = ecdh.computeSecret(uaPublic); // ECDH-Geheimnis (32 Byte)
  const salt = crypto.randomBytes(16);

  // RFC 8291: IKM = HKDF(salt=auth_secret, ikm=shared, info="WebPush: info"||0||ua||as, 32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  // RFC 8188: CEK/NONCE aus IKM + random salt
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const data = Buffer.concat([Buffer.from(plaintext), Buffer.from([0x02])]); // ein Record, Delimiter 0x02
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  // Header (RFC 8188): salt(16) | rs(4) | idlen(1) | keyid(as_public) | ciphertext
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ciphertext]);
}

async function sendPush(sub, payloadObj) {
  const { authorization } = vapidAuth(sub.endpoint);
  const body = encryptPayload(Buffer.from(JSON.stringify(payloadObj), 'utf8'), sub.p256dh, sub.auth);
  return fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      TTL: '86400',
      // "high": sofort zustellen, auch auf den Sperrbildschirm (Apple/Google
      // halten "normal" sonst gern zurück, wenn das Handy im Stromsparmodus ist).
      Urgency: 'high',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: authorization,
    },
    body,
  });
}

// --- Abo-Verwaltung -----------------------------------------------------------
// Push-Nachrichten gehen ausschließlich an die Zustelldienste der Browser-
// Hersteller. Die Zieladresse kommt vom Gerät des Nutzers -- ohne diese Prüfung
// könnte ein angemeldetes Konto den Server beliebige (auch interne) Adressen
// aufrufen lassen. PUSH_ALLOWED_HOSTS (kommagetrennt) erlaubt zusätzliche Hosts.
const PUSH_HOSTS = [
  'fcm.googleapis.com', 'android.googleapis.com', // Chrome, Edge (Android), Android
  '.push.apple.com', // Safari, iOS
  'updates.push.services.mozilla.com', '.push.services.mozilla.com', // Firefox
  '.notify.windows.com', // Edge (Windows)
];
export function isAllowedPushEndpoint(endpoint) {
  let url;
  try { url = new URL(String(endpoint)); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  const host = url.hostname.toLowerCase();
  const extra = String(process.env.PUSH_ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  return [...PUSH_HOSTS, ...extra].some((h) => (h.startsWith('.') ? host.endsWith(h) : host === h));
}

export function saveSubscription(userId, subscription) {
  const endpoint = subscription?.endpoint;
  const keys = subscription?.keys;
  if (typeof endpoint !== 'string' || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string') return null;
  if (!isAllowedPushEndpoint(endpoint)) return null;
  const arr = db.all('push_subscriptions');
  const existing = arr.find((s) => s.endpoint === endpoint);
  if (existing) {
    existing.userId = userId; existing.p256dh = keys.p256dh; existing.auth = keys.auth; existing.updatedAt = new Date().toISOString();
    db.commit();
    return existing;
  }
  const rec = { id: newId('push'), userId, endpoint, p256dh: keys.p256dh, auth: keys.auth, createdAt: new Date().toISOString() };
  db.insert('push_subscriptions', rec);
  return rec;
}
export function removeSubscription(userId, endpoint) {
  const ids = personIds(userId);
  const arr = db.all('push_subscriptions');
  const i = arr.findIndex((s) => ids.has(s.userId) && s.endpoint === endpoint);
  if (i >= 0) { arr.splice(i, 1); db.commit(); return true; }
  return false;
}
// --- Native iPhone-App (Apple-Push, server/apns.js) ---------------------------
// Geräte-Token liegen mit in push_subscriptions (kind 'apns'), damit Konto-Löschen
// und Sicherungen (ohne Geheimnisse) sie wie Web-Push-Abos behandeln.
export function saveApnsToken(userId, token) {
  if (!isApnsToken(token)) return null;
  const t = token.toLowerCase();
  const arr = db.all('push_subscriptions');
  const existing = arr.find((s) => s.kind === 'apns' && s.token === t);
  if (existing) {
    existing.userId = userId; existing.updatedAt = new Date().toISOString();
    db.commit();
    return existing;
  }
  const rec = { id: newId('push'), userId, kind: 'apns', token: t, endpoint: `apns:${t}`, createdAt: new Date().toISOString() };
  db.insert('push_subscriptions', rec);
  return rec;
}
export function removeApnsToken(userId, token) {
  if (!isApnsToken(token)) return false;
  return removeSubscription(userId, `apns:${token.toLowerCase()}`);
}
export const apnsEnabled = () => process.env.PUSH_DISABLED !== '1' && Boolean(apnsConfig());

export function hasDeviceSubscription(userId, { token, endpoint } = {}) {
  const native = isApnsToken(token);
  if (!native && (typeof endpoint !== 'string' || !endpoint)) return false;
  const ids = personIds(userId);
  return db.all('push_subscriptions').some((s) => ids.has(s.userId) && (native
    ? s.kind === 'apns' && s.token === token.toLowerCase()
    : s.kind !== 'apns' && s.endpoint === endpoint));
}

export function hasSubscription(userId) {
  return db.all('push_subscriptions').some((s) => s.userId === userId);
}

// Alle Konten derselben Person (verknüpfte Rollen: Schüler + Lehrkraft + …).
function personIds(userId) {
  const users = db.all('users');
  const ids = new Set([userId]);
  const queue = [userId];
  while (queue.length) {
    const id = queue.shift();
    const u = users.find((x) => x.id === id);
    (u?.linkedAccountIds || []).forEach((l) => { if (!ids.has(l)) { ids.add(l); queue.push(l); } });
  }
  return ids;
}

// Best-effort-Versand an ALLE Geräte der Person -- egal, in welcher Rolle das
// Gerät gerade angemeldet ist (sonst kamen Meldungen an die Lehrer-Rolle nie
// an, wenn das Handy zuletzt als Schüler Push eingeschaltet hatte). Nie werfen;
// abgelaufene Abos (404/410) werden entfernt. Rückgabe: { sent, ok, failed }.
export async function pushToUser(userId, payload, device = null) {
  if (process.env.PUSH_DISABLED === '1') return { sent: 0, ok: 0, failed: [] };
  const ids = personIds(userId);
  // Auch früher gespeicherte Abos mit unzulässiger Adresse werden nie angesprochen.
  const targets = db.all('push_subscriptions').filter(s => ids.has(s.userId) && (!device ||
    (s.kind === 'apns' ? isApnsToken(device.token) && s.token === device.token.toLowerCase()
      : !device.token && s.endpoint === device.endpoint)));
  const web = targets.filter(s => s.kind !== 'apns' && isAllowedPushEndpoint(s.endpoint));
  const subs = web.length && pushConfigured() ? web : [];
  const apnsSubs = targets.filter(s => s.kind === 'apns' && isApnsToken(s.token));
  const cfg = apnsSubs.length ? apnsConfig() : null;
  if (!subs.length && !(cfg && apnsSubs.length)) return { sent: 0, ok: 0, failed: [] };
  const target = db.all('users').find((u) => u.id === userId);
  const gone = [];
  const failed = [];
  let ok = 0;
  // Meldung für eine andere Rolle als die, mit der das Gerät angemeldet ist:
  // Rolle voranstellen und beim Antippen dorthin wechseln.
  const bodyFor = (s) => {
    const other = s.userId !== userId;
    // Sprache der Person (am Konto gespeichert) -> Push ggf. auf Englisch.
    const lang = db.all('users').find((u) => u.id === s.userId)?.lang || target?.lang;
    const local = { ...payload, title: translateFor(lang, payload.title), body: translateFor(lang, payload.body) };
    return other
      // Überschrift bleibt „wer“, die Rolle steht klein vor dem Text.
      ? { ...local, body: `${translateFor(lang, ROLE_LABELS[target?.role]) || 'DBZ'} · ${local.body || ''}`.replace(/ · $/, ''), as: userId }
      : local;
  };
  if (cfg) await Promise.all(apnsSubs.map(async (s) => {
    const r = await sendApns(cfg, s.token, bodyFor(s)).catch((err) => ({ status: 0, reason: err.message }));
    if (r.status === 200) ok++;
    else {
      failed.push(r.status || 'netz');
      if (apnsTokenGone(r)) gone.push(s.id);
      console.warn('[push] Apple lehnt ab', r.status, r.reason || '');
    }
  }));
  await Promise.all(subs.map(async (s) => {
    const body = bodyFor(s);
    try {
      const res = await sendPush(s, body);
      if (res.status === 404 || res.status === 410) gone.push(s.id);
      if (res.ok) ok++;
      else {
        failed.push(res.status);
        console.warn('[push] Zustellung abgelehnt', res.status, new URL(s.endpoint).host, await res.text().catch(() => ''));
      }
    } catch (err) {
      failed.push('netz');
      console.warn('[push] Zustellung fehlgeschlagen', err.message);
    }
  }));
  if (gone.length) {
    const arr = db.all('push_subscriptions');
    for (const id of gone) { const i = arr.findIndex((x) => x.id === id); if (i >= 0) arr.splice(i, 1); }
    db.commit();
  }
  return { sent: subs.length + (cfg ? apnsSubs.length : 0), ok, failed };
}
