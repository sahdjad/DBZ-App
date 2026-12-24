// Beim erneuten Start dieselbe geprüfte Referenz an SDK und Wortvergleich
// übergeben. Beim ersten Download bleibt die Prüfung vollständig beim SDK.
export async function savedReference(storage, spec) {
  const raw = await storage.get(spec.path);
  if (!raw) return null;
  try {
    if (raw.byteLength !== spec.bytes || !globalThis.crypto?.subtle) throw Error();
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', raw));
    const hash = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
    if (hash !== spec.sha256) throw Error();
    return JSON.parse(new TextDecoder().decode(raw));
  } catch {
    await storage.delete(spec.path);
    return null;
  }
}

// Der Zusatzdownload läuft schon während des Hauptmodells. Nur die Restzeit
// nach dessen Start begrenzen. Ein laufender Download darf für den nächsten
// Start fertig werden, wechselt die Auswertung einer Übung aber nie mittendrin.
export async function optionalVerifier(download, wait = 3500) {
  let timer;
  try {
    const result = await Promise.race([download, new Promise(resolve => {
      timer = setTimeout(() => resolve(null), wait);
    })]);
    if (!result?.bytes) throw Error('Lautprüfung nicht verfügbar');
    return result.bytes;
  } finally { clearTimeout(timer); }
}
