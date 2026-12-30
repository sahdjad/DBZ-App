// Nur für diese Seite im Arbeitsspeicher. Keine Ereignisinhalte oder Übermittlung.
export const deviceHealth = { errors: 0, stalls: 0, slowFrames: 0, longest: 0 };
export function watchDevice() {
  const count = () => {
    deviceHealth.errors++;
  };
  window.addEventListener('error', count);
  window.addEventListener('unhandledrejection', count);
  let last = performance.now();
  const reset = () => {
    last = performance.now();
  };
  document.addEventListener('visibilitychange', reset);
  window.addEventListener('pageshow', reset);
  let frame = 0,
    previous = 0;
  const sample = (now) => {
    const delay = now - previous;
    if (previous && delay >= 100) {
      deviceHealth.slowFrames++;
      deviceHealth.longest = Math.max(deviceHealth.longest, Math.round(delay));
    }
    previous = now;
    if (now < until && !document.hidden) frame = requestAnimationFrame(sample);
    else {
      previous = 0;
      frame = 0;
    }
  };
  let until = 0;
  const touch = () => {
    until = performance.now() + 800;
    if (!frame && !document.hidden) frame = requestAnimationFrame(sample);
  };
  const cancel = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    previous = 0;
  };
  document.addEventListener('pointerdown', touch, { passive: true });
  document.addEventListener('visibilitychange', cancel);
  const timer = setInterval(() => {
    if (!document.hidden && performance.now() - last > 3500) deviceHealth.stalls++;
    reset();
  }, 2000);
  return () => {
    clearInterval(timer);
    cancel();
    document.removeEventListener('pointerdown', touch);
    document.removeEventListener('visibilitychange', cancel);
    window.removeEventListener('error', count);
    window.removeEventListener('unhandledrejection', count);
    document.removeEventListener('visibilitychange', reset);
    window.removeEventListener('pageshow', reset);
  };
}
