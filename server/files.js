// Datei-Ablage der DBZ-App (Uploads: Audio, PDF, Bilder).
//
// Zwei Backends, automatisch gewählt – analog zu store.js:
//   1. Nur lokal (Standard/Tests): Dateien liegen unter data/uploads.
//   2. Supabase Storage (Produktion): Dateien werden zusätzlich dauerhaft in
//      einem privaten Bucket gespeichert. Aktiv, sobald SUPABASE_URL und
//      SUPABASE_SERVICE_KEY gesetzt sind.
//
//   3. Cloudflare R2 (Produktion, 10 GB gratis): Sind die R2-Zugangsdaten gesetzt
//      (server/providers/r2.js), landen NEUE Dateien in R2. Gelesen wird zuerst
//      aus R2, dann aus Supabase -- so bleiben alte Dateien erreichbar, bis sie
//      umgezogen sind (Verwaltung -> Speicher, server/fileMigration.js).
//
// Die lokale Platte dient dann nur noch als schneller Cache; Quelle der Wahrheit
// ist R2 bzw. Supabase. Der Zugriff läuft immer serverseitig über unsere autorisierten
// Routen – der Bucket ist privat, Dateien sind nie öffentlich abrufbar.

import fs from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR, inSandbox } from './store.js';
import { useR2, r2Put, r2Get, r2Delete } from './providers/r2.js';

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const BUCKET = process.env.SUPABASE_BUCKET || 'uploads';
export const useSupabaseFiles = Boolean(SUPABASE_URL && SUPABASE_KEY);

function headers(extra = {}) {
  return { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, ...extra };
}

function objectUrl(filename) {
  return `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURIComponent(filename)}`;
}

/** Legt den privaten Bucket an, falls noch nicht vorhanden (idempotent). */
export async function ensureFileBucket() {
  if (!useSupabaseFiles) return;
  try {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false, file_size_limit: 26214400 }),
    });
    if (res.ok) {
      console.log(`[files] Supabase-Bucket "${BUCKET}" angelegt`);
      return;
    }
    const body = await res.text().catch(() => '');
    if (res.status === 409 || /already exists|Duplicate|resource already exists/i.test(body)) {
      console.log(`[files] Supabase-Bucket "${BUCKET}" vorhanden`);
      return;
    }
    console.error('[files] Bucket-Anlage fehlgeschlagen:', res.status, body);
  } catch (err) {
    console.error('[files] Bucket-Anlage fehlgeschlagen:', err.message);
  }
}

/**
 * Lädt eine gerade per Multer gespeicherte Datei dauerhaft nach Supabase hoch.
 * `file` ist das Multer-File-Objekt (filename, mimetype). Schlägt das Ablegen
 * fehl, wird ein Fehler geworfen -- der Nutzer darf nie „gespeichert" sehen,
 * wenn die Datei nur auf der flüchtigen Platte des Servers liegt.
 */
export async function persistUpload(file) {
  // Demo-Sandkasten: Dateien bleiben nur lokal/flüchtig, nie im echten Speicher.
  if (!file || file.persisted || inSandbox()) return;
  if (useR2()) {
    try {
      await r2Put(file.filename, fs.readFileSync(path.join(UPLOAD_DIR, file.filename)), file.mimetype || 'application/octet-stream');
    } catch (err) {
      console.error('[files] Upload zu R2 fehlgeschlagen:', err.message);
      throw Object.assign(new Error('Die Datei konnte nicht gespeichert werden. Bitte erneut versuchen.'), { status: 503 });
    }
    file.persisted = true;
    return;
  }
  if (!useSupabaseFiles) return;
  const fail = (detail) => {
    console.error('[files] Upload zu Supabase fehlgeschlagen:', detail);
    throw Object.assign(new Error('Die Datei konnte nicht gespeichert werden. Bitte erneut versuchen.'), { status: 503 });
  };
  let res;
  try {
    const bytes = fs.readFileSync(path.join(UPLOAD_DIR, file.filename));
    res = await fetch(objectUrl(file.filename), {
      method: 'POST',
      headers: headers({ 'Content-Type': file.mimetype || 'application/octet-stream', 'x-upsert': 'true' }),
      body: bytes,
    });
  } catch (err) {
    fail(err.message);
  }
  if (!res.ok) fail(`${res.status} ${await res.text().catch(() => '')}`);
  file.persisted = true;
}

/** Entfernt eine Datei überall (Supabase + lokale Kopie). Nie werfen. */
export async function discardFile(filename) {
  if (!filename || !/^[\w.-]+$/.test(filename)) return;
  fs.promises.unlink(path.join(UPLOAD_DIR, filename)).catch(() => {});
  if (!inSandbox()) await deleteFile(filename);
}

/**
 * Liefert den Inhalt einer Datei als Buffer (oder null, wenn nicht auffindbar).
 * Zuerst lokaler Cache, dann Supabase. Von Supabase geladene Dateien werden
 * lokal zwischengespeichert, damit der nächste Zugriff schnell ist.
 */
export async function readFile(filename, { cacheLocally = true, readLocal = true } = {}) {
  const local = path.join(UPLOAD_DIR, filename);
  if (readLocal && fs.existsSync(local)) {
    try {
      return fs.readFileSync(local);
    } catch {
      /* weiter zu Supabase */
    }
  }
  const cache = (buf) => { if (!cacheLocally) return buf; try { fs.writeFileSync(local, buf); } catch { /* Cache ist optional */ } return buf; };
  if (useR2()) {
    const buf = await r2Get(filename);
    if (buf) return cache(buf);
  }
  if (!useSupabaseFiles) return null;
  try {
    const res = await fetch(objectUrl(filename), { headers: headers() });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    try {
      if (cacheLocally) fs.writeFileSync(local, buf);
    } catch {
      /* Cache ist optional */
    }
    return buf;
  } catch {
    return null;
  }
}

/** Löscht eine Datei aus R2 und Supabase (best-effort). Lokale Kopie separat entfernen. */
export async function deleteFile(filename) {
  if (!filename) return;
  if (useR2()) await r2Delete(filename);
  if (!useSupabaseFiles) return;
  try {
    await fetch(objectUrl(filename), { method: 'DELETE', headers: headers() });
  } catch (err) {
    console.error('[files] Löschen in Supabase fehlgeschlagen:', err.message);
  }
}

// --- Für den Umzug nach R2 (server/fileMigration.js) ---------------------------

/** Alle Dateien im Supabase-Bucket: [{ name, size }]. Wirft bei Fehlern. */
export async function listSupabaseFiles() {
  if (!useSupabaseFiles) return [];
  const out = [];
  const limit = 1000;
  // Weiterblättern, bis eine leere Seite kommt -- so stimmt es auch, wenn der
  // Dienst weniger als `limit` Einträge pro Seite liefert.
  for (let offset = 0, guard = 0; guard < 1000; guard++) {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefix: '', limit, offset, sortBy: { column: 'name', order: 'asc' } }),
    });
    if (!res.ok) throw new Error(`Supabase-Liste: ${res.status}`);
    const page = await res.json();
    // Ordner haben keine metadata -- Uploads liegen alle direkt im Bucket.
    for (const o of page) if (o?.name && o.metadata) out.push({ name: o.name, size: Number(o.metadata.size) || 0 });
    if (!Array.isArray(page) || page.length === 0) break;
    offset += page.length;
  }
  return out;
}

/** Datei direkt aus Supabase (ohne lokalen Cache) oder null. */
export async function readSupabaseFile(filename) {
  if (!useSupabaseFiles) return null;
  const res = await fetch(objectUrl(filename), { headers: headers() });
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

/** Entfernt eine Datei NUR aus Supabase. Wirft bei Fehlern. */
export async function deleteSupabaseFile(filename) {
  const res = await fetch(objectUrl(filename), { method: 'DELETE', headers: headers() });
  if (!res.ok) throw new Error(`Supabase-Löschen: ${res.status}`);
}
