import { pack, inspect } from '../server/archive.js';
import { loadBackup, backupProblems } from '../server/backup.js';
import { readFile } from '../server/files.js';
import { runArchives } from './dailyArchive.mjs';

const [command, dir, arg] = process.argv.slice(2);
const secret = process.env.DBZ_ARCHIVE_PASSWORD;

async function manual() {
  if (command === 'pack' && arg) {
    await pack(await loadBackup(arg), dir, secret, name => readFile(name, { cacheLocally: false }));
  } else if (!(command === 'verify' || (command === 'extract' && arg))) {
    throw Error('daily | watch | pack ZIEL SICHERUNGSNAME | verify ARCHIV | extract ARCHIV NEUES_ZIEL');
  }
  const count = await inspect(dir, secret, command === 'extract' ? arg : undefined, command === 'verify' ? backupProblems : undefined);
  console.log('Datenbestand und ' + count + ' Anhänge geprüft.');
}

try {
  if (['daily', 'watch'].includes(command) && !dir) await runArchives(command === 'watch');
  else await manual();
} catch (error) {
  console.error('Archivvorgang abgebrochen:', error.message);
  process.exitCode = 1;
}
