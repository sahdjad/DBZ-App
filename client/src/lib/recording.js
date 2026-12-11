// Hilfsfunktionen für Hausaufgaben-Aufnahmen (rein, ohne Browser-APIs; getestet
// in test/recording.test.js). Die Aufnahme selbst steuert RecorderContext.jsx.

// Vom Browser unterstütztes Format (iPhone/Safari kann kein webm).
export function pickMime(isSupported) {
  return ['audio/mp4', 'audio/aac', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => isSupported?.(t)) || '';
}

export function extFor(mime = '') {
  const t = String(mime).split(';')[0];
  if (t.includes('mp4') || t.includes('aac') || t.includes('m4a')) return 'm4a';
  if (t.includes('ogg')) return 'ogg';
  return 'webm';
}

export const mmss = (s) => {
  const n = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};

// Zwischengespeicherte Teilstücke (alle ~2 s) zu Aufnahmen zusammensetzen –
// z. B. wenn das Handy die App im Hintergrund beendet hat. Liefert je
// takeId { takeId, assignmentId, userId, mime, startedAt, parts: Blob[] }
// in Aufnahme-Reihenfolge.
export function groupChunks(chunks) {
  const byTake = new Map();
  for (const c of chunks) {
    const t = byTake.get(c.takeId) || { takeId: c.takeId, assignmentId: c.assignmentId, assignmentTitle: c.assignmentTitle, userId: c.userId, mime: c.mime, startedAt: c.startedAt, items: [] };
    t.items.push(c);
    byTake.set(c.takeId, t);
  }
  return [...byTake.values()].map(({ items, ...t }) => ({
    ...t,
    parts: items.sort((a, b) => a.seq - b.seq).map((c) => c.blob),
  }));
}

// Nur Aufnahmen der angemeldeten Person (nie über Benutzergrenzen hinweg) und
// nicht älter als 14 Tage.
export const MAX_AGE_MS = 14 * 24 * 3600 * 1000;
export function visibleTakes(takes, userId, now = Date.now()) {
  return takes.filter((t) => t.userId === userId && now - new Date(t.createdAt).getTime() < MAX_AGE_MS);
}
export function expiredTakes(takes, now = Date.now()) {
  return takes.filter((t) => now - new Date(t.createdAt).getTime() >= MAX_AGE_MS);
}
