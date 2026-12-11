// Umzug der Dateien von Supabase Storage nach Cloudflare R2 – ohne Datenverlust.
//
// Zwei getrennte Schritte, beide nur durch den Systemadministrator ausgelöst:
//   1. KOPIEREN: jede Datei aus Supabase nach R2 kopieren und danach prüfen,
//      dass sie in R2 mit gleicher Größe liegt. Nichts wird gelöscht. Beliebig
//      oft wiederholbar (schon vorhandene Dateien werden übersprungen).
//   2. FREIGEBEN: erst danach, mit Bestätigung. Löscht in Supabase NUR Dateien,
//      die in R2 nachweislich mit gleicher Größe vorhanden sind.
// Läuft im Hintergrund, eine Datei nach der anderen (wenig Arbeitsspeicher).

import { useSupabaseFiles, listSupabaseFiles, readSupabaseFile, deleteSupabaseFile } from './files.js';
import { useR2, r2Put, r2Size } from './providers/r2.js';

const blank = (kind) => ({ kind, running: false, total: 0, done: 0, copied: 0, skipped: 0, released: 0, failed: 0, bytes: 0, errors: [], startedAt: null, finishedAt: null });
let job = blank(null);

export const migrationStatus = () => ({ r2: useR2(), supabase: useSupabaseFiles, job: { ...job, errors: job.errors.slice(0, 20) } });

const fail = (name, err) => { job.failed++; if (job.errors.length < 100) job.errors.push(`${name}: ${err.message || err}`); };

async function copyAll() {
  const files = await listSupabaseFiles();
  job.total = files.length;
  for (const f of files) {
    try {
      const size = await r2Size(f.name);
      if (size !== null && size === f.size) { job.skipped++; continue; }
      const buf = await readSupabaseFile(f.name);
      if (!buf) throw new Error('in Supabase nicht lesbar');
      await r2Put(f.name, buf, 'application/octet-stream');
      const check = await r2Size(f.name);
      if (check !== buf.length) throw new Error(`Prüfung fehlgeschlagen (${check} statt ${buf.length} Bytes)`);
      job.copied++;
      job.bytes += buf.length;
    } catch (err) { fail(f.name, err); } finally { job.done++; }
  }
}

async function releaseAll() {
  const files = await listSupabaseFiles();
  job.total = files.length;
  for (const f of files) {
    try {
      const size = await r2Size(f.name);
      if (size === null || size !== f.size) { job.skipped++; continue; } // nicht (vollständig) in R2 -> bleibt
      await deleteSupabaseFile(f.name);
      job.released++;
      job.bytes += f.size;
    } catch (err) { fail(f.name, err); } finally { job.done++; }
  }
}

/** Startet einen Schritt im Hintergrund. Gibt sofort den Stand zurück. */
export function startMigration(kind) {
  if (!useR2()) throw Object.assign(new Error('Cloudflare R2 ist noch nicht eingerichtet'), { status: 400 });
  if (!useSupabaseFiles) throw Object.assign(new Error('Kein Supabase-Speicher vorhanden – nichts umzuziehen'), { status: 400 });
  if (job.running) throw Object.assign(new Error('Läuft bereits'), { status: 409 });
  job = blank(kind);
  job.running = true;
  job.startedAt = new Date().toISOString();
  const run = kind === 'release' ? releaseAll : copyAll;
  const finished = run()
    .catch((err) => fail('Liste', err))
    .finally(() => {
      job.running = false;
      job.finishedAt = new Date().toISOString();
      console.log(`[files] ${kind === 'release' ? 'Freigeben' : 'Kopieren'} fertig: ${JSON.stringify({ ...job, errors: job.errors.length })}`);
    });
  return { status: migrationStatus(), finished };
}
