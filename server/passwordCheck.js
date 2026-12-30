// bcryptjs belegt auch in der asynchronen Variante längere Zeit den JS-Thread.
// Höchstens zwei gleichzeitig laufende Vergleiche lassen dem HTTP-Server Luft.
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import bcrypt from 'bcryptjs';

const capacity = Math.min(2, os.availableParallelism?.() ?? 1);
const workers = new Set();
const queue = [];
let disabled = false;

function start() {
  const thread = new Worker(new URL('./passwordWorker.js', import.meta.url), {
    execArgv: [], env: {},
  });
  const slot = { thread, job: null };
  workers.add(slot);
  thread.on('message', (ok) => {
    slot.job.resolve(ok === true);
    slot.job = null;
    thread.unref();
    dispatch();
  });
  const stop = () => {
    if (!workers.delete(slot)) return;
    if (slot.job) queue.unshift(slot.job);
    // Bei einer fehlenden Laufzeitfunktion keine Neustartschleife.
    disabled = true;
    dispatch();
  };
  thread.on('error', stop);
  thread.on('exit', stop);
  return slot;
}

// Die erste Anmeldung muss nicht auf den Start des Worker-Moduls warten.
export function warmPasswordWorkers(){
  while(!disabled && workers.size<capacity){
    try{start().thread.unref();}catch{disabled=true;}
  }
}

function dispatch() {
  while (queue.length) {
    let slot = [...workers].find((s) => !s.job);
    if (!slot && workers.size < capacity && !disabled) {
      try { slot = start(); } catch { disabled = true; }
    }
    if (!slot) {
      if (workers.size) return;
      // Kompatibilität mit Umgebungen ohne Worker-Unterstützung.
      for (const { plain, hash, resolve } of queue.splice(0)) {
        bcrypt.compare(plain, hash).then(resolve, () => resolve(false));
      }
      return;
    }
    slot.job = queue.shift();
    slot.thread.ref();
    slot.thread.postMessage({ plain: slot.job.plain, hash: slot.job.hash });
  }
}

export function verifyPassword(plain, hash) {
  if (typeof plain !== 'string' || typeof hash !== 'string') return Promise.resolve(false);
  return new Promise((resolve) => {
    queue.push({ plain, hash, resolve });
    dispatch();
  });
}
