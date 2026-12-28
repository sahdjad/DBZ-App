// Portables, verschlüsseltes Archiv. Der Index wird zuletzt geschrieben.
// Jeder Eintrag wird mit einem eigenen Nonce und gebundenem Namen authentifiziert.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

function uploads(snapshot) {
  const files = new Map();
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (typeof value.filename === 'string' && !value.deleted) {
      if (!/^file_[a-z0-9]+_[a-z0-9]+(?:\.[^/\\\0]+)?$/i.test(value.filename)) throw Error('Ungültiger Dateiname');
      files.set(value.filename, value.size);
    }
    for (const child of Object.values(value)) visit(child);
  }
  for (const [k,v] of Object.entries(snapshot)) {
    if (!['file_trash','audit','audit_log','notifications'].includes(k)) visit(v);
  }
  return files;
}

const write = (file, bytes) => writeFile(file, bytes, { mode: 0o600, flag:'wx' });
function derive(password, salt) {
  if (!password || password.length < 20) throw Error('DBZ_ARCHIVE_PASSWORD mit mindestens 20 Zeichen erforderlich');
  return scryptSync(password, salt, 32, { N: 65536, maxmem: 128 * 1024 * 1024 });
}
function seal(key, id, buf) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from('dbz-v1/' + id));
  const data = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]);
}
async function open(dir, key, id) {
  const bytes = await readFile(join(dir,id));
  const c = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  c.setAAD(Buffer.from('dbz-v1/' + id));
  c.setAuthTag(bytes.subarray(12,28));
  return Buffer.concat([c.update(bytes.subarray(28)), c.final()]);
}

export async function pack(snapshot, dir, password, fetchFile) {
  if (!snapshot?.users?.length) throw Error('Keine gültige Sicherung');
  const salt = randomBytes(32);
  const key = derive(password, salt);
  const files = uploads(snapshot);
  await mkdir(dir, {mode:0o700});
  await write(join(dir,'salt'),salt);
  let i = 0;
  for (const [name,size] of files) {
    const bytes = await fetchFile(name);
    if (!bytes || (size != null && bytes.length !== Number(size))) throw Error('Anhang fehlt oder hat falsche Größe: Nr. ' + (i+1));
    const id = String(++i);
    await write(join(dir,id), seal(key,id,bytes));
  }
  await write(join(dir,'index'), seal(key,'index',Buffer.from(JSON.stringify(snapshot))));
  return i;
}

// Ohne Ziel nur prüfen. Wiederherstellung nur in einen neuen Ordner, DB zuletzt.
export async function inspect(dir, password, target, validate) {
  const key = derive(password, await readFile(join(dir,'salt')));
  const db = await open(dir,key,'index');
  const snapshot = JSON.parse(db);
  if (validate?.(snapshot).length) throw Error('Archiv enthält keinen wiederherstellbaren Datenbestand.');
  const files = uploads(snapshot);
  if (target) {
    await mkdir(target,{mode:0o700});
    await mkdir(join(target,'uploads'),{mode:0o700});
  }
  let i = 0;
  for (const name of files.keys()) {
    const bytes = await open(dir,key,String(++i));
    if (files.get(name) != null && bytes.length !== Number(files.get(name))) throw Error('Anhang unvollständig.');
    if (target) await write(join(target,'uploads',name),bytes);
  }
  if (target) await write(join(target,'db.json'),db);
  return i;
}
