// Nur Rechenarbeit. Die Sitzung und der Datenbankkontext bleiben im Hauptthread.
import { parentPort } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

parentPort.on('message', ({ plain, hash }) => {
  try {
    parentPort.postMessage(bcrypt.compareSync(plain, hash));
  } catch {
    parentPort.postMessage(false);
  }
});
