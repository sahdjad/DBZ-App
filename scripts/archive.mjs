import { pack, inspect } from '../server/archive.js';
import { loadBackup } from '../server/backup.js';
import { readFile } from '../server/files.js';

const [command,dir,arg] = process.argv.slice(2);
const secret = process.env.DBZ_ARCHIVE_PASSWORD;
try {
  if (command === 'pack' && arg) {
    await pack(await loadBackup(arg),dir,secret,name => readFile(name, { cacheLocally:false }));
  } else if (!(command === 'verify' || (command === 'extract' && arg))) {
    throw Error('pack ZIEL SICHERUNGSNAME | verify ARCHIV | extract ARCHIV NEUES_ZIEL');
  }
  const count = await inspect(dir,secret,command === 'extract' ? arg : undefined);
  console.log('Datenbestand und ' + count + ' Anhänge geprüft.');
} catch (error) {
  console.error('Archivvorgang abgebrochen:',error.message);
  process.exitCode = 1;
}
