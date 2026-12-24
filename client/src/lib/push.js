// Web-Push im Browser: Berechtigung, An-/Abmeldung, Status.
import { api } from './api.js';

const urlB64ToUint8 = (b64) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const base = (b64 + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
};

// --- Native iPhone-App: Apple-Push über das Capacitor-Plugin ------------------
// (Server: server/apns.js). Im Browser/als Home-Bildschirm-App bleibt Web-Push.
function nativePush() {
  const cap = typeof window !== 'undefined' ? window.Capacitor : null;
  return cap?.isNativePlatform?.() ? cap.Plugins?.PushNotifications || null : null;
}
const nativePermission = (p) => (p?.receive === 'granted' ? 'granted' : p?.receive === 'denied' ? 'denied' : 'default');

// Geräte-Token von Apple holen (einmal pro Aufruf; Plugin meldet es per Ereignis).
function nativeRegister(np) {
  return new Promise((resolve, reject) => {
    const handles = [];
    const done = (fn, v) => { clearTimeout(timer); handles.forEach((h) => Promise.resolve(h).then((x) => x?.remove?.()).catch(() => {})); fn(v); };
    const timer = setTimeout(() => done(reject, new Error('Apple hat kein Geräte-Token geliefert.')), 20000);
    handles.push(np.addListener('registration', (t) => done(resolve, t?.value)));
    handles.push(np.addListener('registrationError', (e) => done(reject, new Error(e?.error || 'Anmeldung bei Apple fehlgeschlagen.'))));
    Promise.resolve(np.register()).catch((e) => done(reject, e));
  });
}

// Antippen einer Mitteilung in der App: zur Seite (und ggf. Rolle) wechseln –
// wie der Service-Worker beim Web-Push. Einmal beim Start aufrufen.
export function initNativePush() {
  const np = nativePush();
  if (!np) return;
  np.addListener('pushNotificationReceived', () => window.dispatchEvent(new Event('dbz:notifications')));
  np.addListener('pushNotificationActionPerformed', (a) => {
    const data = a?.notification?.data || {};
    const path = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/dashboard';
    const as = typeof data.as === 'string' ? data.as : '';
    window.location.hash = as ? `#${path}${path.includes('?') ? '&' : '?'}as=${encodeURIComponent(as)}` : `#${path}`;
  });
}

export function pushSupported() {
  if (nativePush()) return true;
  return typeof navigator !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window;
}

// iOS/iPadOS erlaubt Web-Push nur, wenn die App zum Home-Bildschirm hinzugefügt
// wurde (installiert). Erkennung für einen passenden Hinweis.
export function iosNeedsInstall() {
  // In der installierten iPhone-App (Capacitor) gibt es nichts zu installieren –
  // der Safari-Hinweis „Zum Home-Bildschirm“ passt dort nicht.
  if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) return false;
  const ua = navigator.userAgent || '';
  const isIOS = /iP(hone|ad|od)/.test(ua) || (ua.includes('Macintosh') && 'ontouchend' in document);
  const standalone = window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator.standalone === true;
  return isIOS && !standalone && !pushSupported();
}

export function pushOptedOut() {
  try { return localStorage.getItem('dbz-push-optout') === '1'; } catch { return false; }
}

// Große Verzögerungen in der iOS-Schnittstelle oder im Service Worker
// dürfen die Kontoseite nicht dauerhaft im Ladezustand lassen.
async function deviceReply(task) {
  let timer;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Gerät antwortet nicht. Bitte erneut versuchen.')), 5000);
    })]);
  } finally { clearTimeout(timer); }
}

export async function testCurrentDevice() {
  let device;
  if (nativePush()) {
    const token = localStorage.getItem('dbz-apns-token');
    if (token) device = { token };
  } else if (pushSupported()) {
    const sub = await deviceReply(navigator.serviceWorker.ready.then(reg => reg.pushManager.getSubscription()));
    if (sub?.endpoint) device = { endpoint: sub.endpoint };
  }
  if (!device) throw new Error('Aktiviere Mitteilungen zuerst auf diesem Gerät.');
  return api.post('/push/test', device);
}

export async function getPushState() {
  const np = nativePush();
  if (np) {
    const result = await deviceReply(Promise.resolve().then(() => np.checkPermissions())).catch(() => null);
    if (!result) return { supported: true, subscribed: false, unavailable: true, native: true };
    const permission = nativePermission(result);
    const state = { supported: true, subscribed: false, permission, native: true };
    if (permission !== 'granted') return state;
    let token;
    try { token = localStorage.getItem('dbz-apns-token'); } catch { /* ohne lokalen Speicher */ }
    if (!token) return state;
    const status = await api.post('/push/device-status', { token }).catch(() => null);
    return { ...state, subscribed: Boolean(status?.subscribed), unavailable: !status || !status.enabled };
  }
  if (!pushSupported()) return { supported: false, subscribed: false, permission: 'default' };
  try {
    const sub = await deviceReply(navigator.serviceWorker.ready.then(reg => reg.pushManager.getSubscription()));
    const status = sub ? await api.post('/push/device-status', { endpoint: sub.endpoint }).catch(() => null) : null;
    return { supported: true, subscribed: Boolean(status?.subscribed), permission: Notification.permission,
      unavailable: Boolean(sub && (!status || !status.enabled)) };
  } catch {
    return { supported: true, subscribed: false, permission: Notification.permission, unavailable: true };
  }
}

export async function enablePush() {
  const np = nativePush();
  if (np) {
    let perm = nativePermission(await np.checkPermissions().catch(() => null));
    if (perm !== 'granted') perm = nativePermission(await np.requestPermissions());
    if (perm !== 'granted') throw new Error('Benachrichtigungen wurden nicht erlaubt.');
    const status = await api.get('/push/status');
    if (!status.apns) throw new Error('Apple-Mitteilungen sind auf dem Server nicht aktiv.');
    const token = await nativeRegister(np);
    await api.post('/push/apns', { token });
    try { localStorage.setItem('dbz-apns-token', token); } catch { /* egal */ }
    return true;
  }
  if (!pushSupported()) throw new Error('Dieses Gerät unterstützt keine Benachrichtigungen.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Benachrichtigungen wurden nicht erlaubt.');
  const status = await api.get('/push/status');
  if (!status.enabled || !status.publicKey) throw new Error('Push ist auf dem Server nicht aktiv.');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlB64ToUint8(status.publicKey),
    });
  }
  await api.post('/push/subscribe', { subscription: sub.toJSON() });
  return true;
}

export async function disablePush() {
  const np = nativePush();
  if (np) {
    let token = '';
    try { token = localStorage.getItem('dbz-apns-token') || ''; } catch { /* egal */ }
    if (token) await api.post('/push/apns/remove', { token });
    try { localStorage.removeItem('dbz-apns-token'); } catch { /* egal */ }
    await Promise.resolve(np.unregister?.()).catch(() => {});
    return true;
  }
  if (!pushSupported()) return true;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await api.post('/push/unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe().catch(() => {});
  }
  return true;
}
