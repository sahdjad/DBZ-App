// Nur für diese Seite im Arbeitsspeicher. Keine Ereignisinhalte oder Übermittlung.
export const deviceHealth = { errors: 0, stalls: 0 };
export function watchDevice() {
  const count = () => { deviceHealth.errors++; };
  window.addEventListener('error', count);
  window.addEventListener('unhandledrejection', count);
  let last = performance.now();
  const reset = () => { last = performance.now(); };
  document.addEventListener('visibilitychange', reset);
  window.addEventListener('pageshow', reset);
  const timer = setInterval(() => {
    if (!document.hidden && performance.now() - last > 3500) deviceHealth.stalls++;
    reset();
  }, 2000);
  return () => {
    clearInterval(timer);
    window.removeEventListener('error', count);
    window.removeEventListener('unhandledrejection', count);
    document.removeEventListener('visibilitychange', reset);
    window.removeEventListener('pageshow', reset);
  };
}
