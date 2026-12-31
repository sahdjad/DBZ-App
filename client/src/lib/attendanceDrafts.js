import { lockDrafts, openVault, persistCopy, removeCopy } from './draftVault.js';
export async function restoreDrafts(actor, id, key) {
  return openVault(actor, id, key, (entry) => {
    const ref = JSON.stringify([id, entry.studentId]);
    const old = drafts.get(ref);
    if (old && !old.restored) return;
    if (old) removeCopy(old);
    drafts.set(ref, { ...entry, key: ref, restored: true });
  });
}
const drafts = new Map();
export function forgetAttendance(clear = true) {
  lockDrafts(clear);
  drafts.clear();
}
export function pendingFor(sessionId) {
  return [...drafts.values()].filter((x) => x.sessionId === sessionId);
}
export function queueAttendance(change) {
  const key = JSON.stringify([change.sessionId, change.studentId]);
  const version = drafts.get(key)?.version ?? change.version;
  const entry = { ...change, version, key };
  const previous = drafts.get(key);
  drafts.set(key, entry);
  entry.saved = persistCopy(entry, () => drafts.get(key) === entry, previous);
  return entry;
}
export function discardAttendance(entry) {
  if (drafts.get(entry.key) === entry) {
    removeCopy(entry);
    drafts.delete(entry.key);
  }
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
