// Nur für den laufenden Tab. Keine Schülernamen, keine dauerhafte Kopie auf Familiengeräten.
const drafts = new Map();
export function forgetAttendance() {
  drafts.clear();
}
export function pendingFor(sessionId) {
  return [...drafts.values()].filter((x) => x.sessionId === sessionId);
}
export function queueAttendance(change) {
  const key = JSON.stringify([change.sessionId, change.studentId]);
  const version = drafts.get(key)?.version ?? change.version;
  const entry = { ...change, version, key };
  drafts.set(key, entry);
  return entry;
}
export function discardAttendance(entry) {
  if (drafts.get(entry.key) === entry) drafts.delete(entry.key);
}
export async function syncAttendance(sessionId, post) {
  for (const entry of pendingFor(sessionId)) {
    if (drafts.get(entry.key) !== entry) continue;
    const { studentId, status, minutesLate, version, actor } = entry;
    try {
      await post({ studentId, status, minutesLate, version, actor, offline: true });
      discardAttendance(entry);
    } catch (error) {
      return { entry, error };
    }
  }
}
