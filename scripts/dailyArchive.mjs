// Eigener Prozess für die Archivierung. Kein Serverstart, kein Schreibzugriff auf die Quelle.
import { lstat, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { pack, inspect } from '../server/archive.js';
import { backupDay, backupProblems, loadBackup } from '../server/backup.js';
import { readFile, useSupabaseFiles } from '../server/files.js';
import { useR2 } from '../server/providers/r2.js';

const project = fileURLToPath(new URL('../', import.meta.url));
class ArchiveError extends Error {}

function contains(parent, child) {
  const part = relative(parent, child);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

async function destination() {
  const env = process.env;
  if (!env.DBZ_ARCHIVE_PASSWORD || env.DBZ_ARCHIVE_PASSWORD.length < 20) {
    throw new ArchiveError('DBZ_ARCHIVE_PASSWORD benötigt mindestens 20 Zeichen.');
  }
  if (!isAbsolute(env.DBZ_ARCHIVE_DIR || '')) throw new ArchiveError('Absoluten Archivordner angeben.');
  const root = await realpath(env.DBZ_ARCHIVE_DIR);
  if (!(await lstat(root)).isDirectory() || contains(project, root) || contains(root, project)) {
    throw new ArchiveError('Eigenen Archivordner außerhalb des Projekts verwenden.');
  }
  const hasR2 = env.R2_ACCOUNT_ID || env.R2_ENDPOINT || env.R2_ACCESS_KEY_ID || env.R2_SECRET_ACCESS_KEY || env.R2_BUCKET;
  if (hasR2 && !useR2()) throw new ArchiveError('R2-Konfiguration unvollständig.');
  if (!useSupabaseFiles) {
    if (env.SUPABASE_URL || env.SUPABASE_SERVICE_KEY || env.SUPABASE_SERVICE_ROLE_KEY || hasR2) {
      throw new ArchiveError('Vollständige Supabase-Konfiguration erforderlich.');
    }
    if (!isAbsolute(env.DBZ_DATA_DIR || '')) throw new ArchiveError('Lokale Datenquelle ausdrücklich angeben.');
    const source = await realpath(env.DBZ_DATA_DIR);
    if (contains(source, root) || contains(root, source)) throw new ArchiveError('Quelle und Archiv getrennt halten.');
  }
  return root;
}

async function existing(dir, password) {
  const entry = await lstat(dir).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!entry) return null;
  if (!entry.isDirectory()) throw new ArchiveError('Archivziel ist kein eigener Ordner.');
  return inspect(dir, password, undefined, backupProblems);
}

export async function archiveDay(now = new Date()) {
  const day = backupDay(now);
  const root = await destination();
  const target = join(root, 'dbz-' + day);
  const password = process.env.DBZ_ARCHIVE_PASSWORD;
  const count = await existing(target, password);
  if (count !== null) return { day, count, created: false };

  const data = await loadBackup('daily-' + day + '.json.gz');
  if (!data) throw new ArchiveError('Heutige Sicherung noch nicht vorhanden.');
  if (backupProblems(data).length) throw new ArchiveError('Tagesstand erfüllt die Wiederherstellungsprüfung nicht.');

  // Nie einen entfernten Anhang aus einem alten lokalen Cache ersetzen.
  const fetchFile = name => readFile(name, { cacheLocally: false, readLocal: !useSupabaseFiles });
  const stage = await mkdtemp(join(root, '.dbz-' + day + '-'));
  const bundle = join(stage, 'archive');
  try {
    const written = await pack(data, bundle, password, fetchFile);
    if (await inspect(bundle, password, undefined, backupProblems) !== written) throw new ArchiveError('Anzahl der Anhänge stimmt nicht.');
    try {
      await rename(bundle, target);
      return { day, count: written, created: true };
    } catch (error) {
      // Ein zeitgleicher Lauf hat sein geprüftes Verzeichnis zuerst veröffentlicht.
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      return { day, count: await inspect(target, password, undefined, backupProblems), created: false };
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function runArchives(watch, wait = () => sleep(3600000)) {
  let completed;
  do {
    const now = new Date();
    if (completed !== backupDay(now)) {
      try {
        const { day, count, created } = await archiveDay(now);
        completed = day;
        console.log(day, created ? 'Archiv erstellt und geprüft.' : 'Vorhandenes Archiv geprüft.', count, 'Anhänge.');
      } catch (error) {
        // Keine Daten, Dateinamen oder Antworten der Speicheranbieter ins Protokoll schreiben.
        const reason = error instanceof ArchiveError ? error.message : 'Speicher, Anhänge, Passwort und Archiv prüfen.';
        console.error(backupDay(now), 'Archivierung fehlgeschlagen.', reason);
        if (!watch) process.exitCode = 1;
      }
    }
    if (watch) await wait();
  } while (watch);
}
