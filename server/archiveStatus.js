// Nur Laufzeitstatus dieses Webprozesses. Keine Pfade oder Schlüssel in der API.
let state = 'waiting';
let verifiedDay = null;
export function archiveRunning() {
  state = 'running';
}
export function archiveFinished(day, ok) {
  if (ok) verifiedDay = day;
  state = ok ? 'verified' : 'failed';
}
export function archiveStatus() {
  if (process.env.DBZ_ARCHIVE_AUTO !== '1') return { state: 'disabled' };
  if (!process.env.DBZ_ARCHIVE_DIR || (process.env.DBZ_ARCHIVE_PASSWORD || '').length < 20)
    return { state: 'incomplete' };
  return { state, verifiedDay };
}
