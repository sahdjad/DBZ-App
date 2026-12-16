// Nur Übungszahlen und Stellen. Der Server prüft die Konto-ID auch nach einem Kontowechsel.
const prefix = (id) => 'dbz:recitation:' + encodeURIComponent(id) + ':';

export async function sendSession(data, keepalive = false) {
  const key = prefix(data.owner) + data.id;
  const body = JSON.stringify(data);
  let queued = false;
  try { localStorage.setItem(key, body); queued = true; } catch { /* direkt versuchen */ }
  try {
    const response = await fetch('/api/recitation-sessions', {
      method: 'POST', credentials: 'include', keepalive, headers: { 'Content-Type': 'application/json' }, body,
    });
    if (!response.ok || !(await response.json()).ok) throw new Error();
    if (queued && localStorage.getItem(key) === body) localStorage.removeItem(key);
    return 'saved';
  } catch { return queued ? 'queued' : 'error'; }
}

export async function retrySessions(owner) {
  if (!owner) return;
  try {
    for (const key of Object.keys(localStorage).filter(k => k.startsWith(prefix(owner)))) {
      const row = JSON.parse(localStorage.getItem(key));
      if (row?.owner === owner && await sendSession(row) !== 'saved') break;
    }
  } catch { /* Kein lokaler Speicher */ }
}
