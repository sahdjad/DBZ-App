// Nur Rechenarbeit. Sitzung und Datenbankkontext bleiben im Hauptthread.
import { parentPort } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

// Bei fehlendem Plattformpaket bleibt die bestehende Implementierung verfügbar.
let native;
try {
  native = (await import('bcrypt')).default;
} catch {
  native = null;
}

parentPort.on('message', ({ plain, hash }) => {
  try {
    const engine = native && /^\$2[ab]\$\d\d\$[./A-Za-z0-9]{53}$/.test(hash) ? native : bcrypt;
    parentPort.postMessage(engine.compareSync(plain, hash));
  } catch {
    parentPort.postMessage(false);
  }
});
