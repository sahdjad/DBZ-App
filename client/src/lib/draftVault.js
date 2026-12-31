// Der Server gibt den Schlüssel nur bei einem berechtigten Abruf der aktuellen Stunde heraus.
// Lokale Schlüssel enthalten weder Konto- noch Schülerkennungen.
const prefix = 'dbz:attendance:v1:';
const encoder = new TextEncoder();
const vaults = new Map();
const b64 = (data) => btoa(String.fromCharCode(...new Uint8Array(data)));
const bytes = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
let generation = 0;
function purge(all) {
  try {
    for (const k of Object.keys(localStorage))
      if (k.startsWith(prefix) && (all || Number(k.split(':')[3]) <= Date.now())) localStorage.removeItem(k);
  } catch {
    /* Speicher kann im privaten Modus gesperrt sein. */
  }
}
purge(false);
export function lockDrafts(clear = true) {
  generation++;
  vaults.clear();
  if (clear) purge(true);
}
export async function openVault(actor, sessionId, secret, restore) {
  if (!secret || !globalThis.crypto?.subtle) return false;
  const gen = generation;
  try {
    const id = b64(await crypto.subtle.digest('SHA-256', bytes(secret)));
    const key = await crypto.subtle.importKey('raw', bytes(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
    if (gen !== generation) return false;
    const existing = vaults.get(sessionId);
    if (existing?.id === id) return true;
    const vault = { id, key, actor };
    vaults.set(sessionId, vault);
    purge(false);
    const entries = [];
    for (const name of Object.keys(localStorage).filter(
      (k) => k.startsWith(prefix) && k.endsWith(':' + id),
    )) {
      const value = localStorage.getItem(name);
      if (!value) continue;
      const [iv, encrypted] = value.split('.');
      const json = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytes(iv), additionalData: encoder.encode(name) },
        key,
        bytes(encrypted),
      );
      const entry = JSON.parse(new TextDecoder().decode(json));
      if (entry.actor === actor && entry.sessionId === sessionId && localStorage.getItem(name) === value)
        entries.push({ ...entry, storageName: name });
    }
    if (gen !== generation || vaults.get(sessionId) !== vault) return false;
    entries.sort((a, b) => a.at - b.at).forEach(restore);
    return true;
  } catch {
    if (generation === gen) vaults.delete(sessionId);
    return false;
  }
}
export function removeCopy(entry) {
  try {
    if (entry?.storageName) localStorage.removeItem(entry.storageName);
  } catch {
    /* Ablauf nach maximal 24 Stunden */
  }
}
export async function persistCopy(entry, current, previous) {
  const vault = vaults.get(entry.sessionId);
  if (!vault || vault.actor !== entry.actor) return false;
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const name = prefix + (Date.now() + 86400000) + ':' + b64(iv) + ':' + vault.id;
    const { actor, studentId, sessionId, status, minutesLate, version } = entry;
    const json = JSON.stringify({
      actor,
      studentId,
      sessionId,
      status,
      minutesLate,
      version,
      at: Date.now(),
    });
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(name) },
      vault.key,
      encoder.encode(json),
    );
    if (!current() || vaults.get(sessionId) !== vault) return false;
    localStorage.setItem(name, b64(iv) + '.' + b64(encrypted));
    entry.storageName = name;
    removeCopy(previous);
    return true;
  } catch {
    return false;
  }
}
