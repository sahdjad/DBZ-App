// Cloudflare R2 (S3-kompatibel) als Datei-Ablage – ohne zusätzliches npm-Paket.
//
// Aktiv, sobald alle vier Werte gesetzt sind:
//   R2_ACCOUNT_ID          Konto-ID aus dem Cloudflare-Dashboard
//   R2_ACCESS_KEY_ID       Zugangsschlüssel eines R2-API-Tokens (nur dieser Bucket)
//   R2_SECRET_ACCESS_KEY   zugehöriges Geheimnis
//   R2_BUCKET              Name des privaten Buckets, z. B. "dbz-uploads"
//   R2_JURISDICTION=eu     wenn der Bucket mit Speicherort EU angelegt wurde (empfohlen)
// Optional R2_ENDPOINT (nur für Tests/andere S3-Dienste), sonst
//   https://<R2_ACCOUNT_ID>[.eu].r2.cloudflarestorage.com
//
// Anfragen werden mit AWS Signature Version 4 signiert (Region "auto").
// Der Bucket bleibt privat; Dateien laufen weiter nur über die geprüften
// Routen der App.

import crypto from 'node:crypto';

const env = () => ({
  account: process.env.R2_ACCOUNT_ID || '',
  key: process.env.R2_ACCESS_KEY_ID || '',
  secret: process.env.R2_SECRET_ACCESS_KEY || '',
  bucket: process.env.R2_BUCKET || '',
  // R2_JURISDICTION=eu: Bucket mit EU-Speicherort (empfohlen, DSGVO) hat eine eigene Adresse.
  endpoint: (process.env.R2_ENDPOINT || (process.env.R2_ACCOUNT_ID
    ? `https://${process.env.R2_ACCOUNT_ID}.${process.env.R2_JURISDICTION === 'eu' ? 'eu.' : ''}r2.cloudflarestorage.com` : '')).replace(/\/+$/, ''),
});

export const useR2 = () => { const e = env(); return Boolean(e.key && e.secret && e.bucket && e.endpoint); };

const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
// RFC 3986: nur A-Z a-z 0-9 - _ . ~ bleiben unverändert.
const uriEncode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * Signiert eine S3-Anfrage (rein, testbar). Gibt die zu sendenden Kopfzeilen zurück.
 * `path` ist bereits der Pfad ab dem Host (z. B. "/bucket/datei"), unkodiert.
 */
export function signRequest({ method, host, path, query = {}, headers = {}, payloadHash, accessKey, secretKey, region = 'auto', service = 's3', now = new Date() }) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const all = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(all).sort();
  const canonicalHeaders = names.map((n) => `${n}:${all[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalUri = path.split('/').map(uriEncode).join('/');
  const canonicalQuery = Object.keys(query).sort().map((k) => `${uriEncode(k)}=${uriEncode(query[k])}`).join('&');
  const canonicalRequest = [method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, day), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  const out = { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
  delete out.host; // setzt fetch selbst
  return out;
}

async function request(method, filename, { body, contentType } = {}) {
  const e = env();
  const url = new URL(`${e.endpoint}/${e.bucket}/${filename}`);
  const payloadHash = body ? sha256Hex(body) : sha256Hex('');
  const headers = signRequest({
    method, host: url.host, path: `/${e.bucket}/${filename}`, payloadHash, accessKey: e.key, secretKey: e.secret,
    headers: contentType ? { 'content-type': contentType } : {},
  });
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 60000);
  try {
    return await fetch(`${e.endpoint}/${e.bucket}/${filename.split('/').map(uriEncode).join('/')}`, { method, headers, body, signal: ctrl.signal });
  } finally { clearTimeout(t); }
}

/** Legt eine Datei ab. Wirft bei Fehler. */
export async function r2Put(filename, bytes, contentType = 'application/octet-stream') {
  const res = await request('PUT', filename, { body: bytes, contentType });
  if (!res.ok) throw new Error(`R2 ${res.status} ${await res.text().catch(() => '')}`.trim());
}

/** Inhalt als Buffer oder null (nicht vorhanden / Fehler). */
export async function r2Get(filename) {
  try {
    const res = await request('GET', filename);
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch { return null; }
}

/** Größe in Bytes oder null, wenn die Datei fehlt. Wirft bei Verbindungsfehlern. */
export async function r2Size(filename) {
  const res = await request('HEAD', filename);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`R2 ${res.status}`);
  return Number(res.headers.get('content-length'));
}

/** Löscht eine Datei (best-effort, wirft nie). */
export async function r2Delete(filename) {
  try { await request('DELETE', filename); } catch (err) { console.error('[files] Löschen in R2 fehlgeschlagen:', err.message); }
}
