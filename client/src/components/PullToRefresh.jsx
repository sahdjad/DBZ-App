// Herunterziehen zum Neuladen – wie in nativen iPhone-Apps.
// Nur auf Touch-Geräten und nur, wenn der Inhalt ganz oben ist. Der Inhalt
// folgt dem Finger 1:1 mit zunehmendem Widerstand (Gummiband); ab der Schwelle
// ist der Zug „scharf“, beim Loslassen gibt es ein kurzes Ticken (Haptik) und die Seite lädt ihre Daten
// neu, ohne die App neu zu starten. Danach federt alles zurück.
import { useEffect, useRef } from 'react';
import { RotateCw } from 'lucide-react';
import { haptic } from '../lib/haptics.js';
import { pullDistance, PULL_THRESHOLD, PULL_HOLD } from '../lib/pull.js';
import { whenIdle } from '../lib/api.js';
import { takePendingRefresh } from '../lib/refresh.js';

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

const reduceMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const SPRING = 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1)';

// Liegt der Finger in einem eigenen Scrollbereich, der nicht ganz oben ist
// (z. B. Chat-Verlauf), gehört das Ziehen diesem Bereich.
function innerScrolled(target, root) {
  for (let el = target; el && el !== root; el = el.parentElement) {
    if (el.dataset?.noPull !== undefined) return true;
    if (el.scrollTop > 0) {
      const oy = getComputedStyle(el).overflowY;
      if (oy === 'auto' || oy === 'scroll') return true;
    }
  }
  return false;
}

export default function PullToRefresh({ scrollRef, contentRef, onRefresh }) {
  const indRef = useRef(null);
  const iconRef = useRef(null);
  const st = useRef({ startY: null, startX: 0, pull: 0, armed: false, busy: false, decided: false });

  useEffect(() => {
    const root = scrollRef.current;
    // Inhalt immer frisch holen (er wird bei Seitenwechseln neu erzeugt).
    const C = () => contentRef.current;
    if (!root || !C() || !('ontouchstart' in window)) return undefined;
    const s = st.current;

    const paint = (px, animate = false) => {
      const t = animate && !reduceMotion() ? SPRING : 'none';
      const content = C();
      if (content) {
        content.style.transition = t;
        content.style.transform = px ? `translate3d(0, ${px}px, 0)` : '';
      }
      const ind = indRef.current;
      if (ind) {
        ind.style.transition = t === 'none' ? 'none' : `${SPRING}, opacity 200ms`;
        ind.style.transform = `translate3d(-50%, ${px - 44}px, 0)`;
        ind.style.opacity = px > 6 ? String(Math.min(1, px / PULL_THRESHOLD)) : '0';
      }
      if (iconRef.current && !s.busy) iconRef.current.style.transform = `rotate(${Math.min(1, px / PULL_THRESHOLD) * 270}deg)`;
    };

    const cancel = () => {
      if (s.startY == null) return;
      if (s.pull) paint(0, true);
      s.startY = null;
      s.pull = 0;
      s.armed = false;
    };
    const onStart = (e) => {
      cancel();
      if (e.target.closest?.('button,a[href],input,select,textarea,summary,label,[role="button"],[role="tab"],[role="switch"],[contenteditable="true"]')) return;
      if (s.busy || e.touches.length !== 1 || root.scrollTop > 0 || innerScrolled(e.target, root)) { s.startY = null; return; }
      s.startY = e.touches[0].clientY;
      s.startX = e.touches[0].clientX;
      s.pull = 0; s.armed = false; s.decided = false;
    };
    const onMove = (e) => {
      if (s.startY == null) return;
      if (!e.cancelable || e.touches.length !== 1) { cancel(); return; }
      const dy = e.touches[0].clientY - s.startY;
      const dx = e.touches[0].clientX - s.startX;
      // Erst entscheiden: senkrecht nach unten ziehen? Sonst gehört die Geste dem Inhalt.
      if (!s.decided) {
        if (Math.abs(dy) < 10 && Math.abs(dx) < 10) return;
        s.decided = true;
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy) || root.scrollTop > 0) { s.startY = null; return; }
      }
      if (dy <= 0) { s.armed = false; s.pull = 0; paint(0); return; }
      e.preventDefault(); // kein Mitscrollen/Zurückfedern des Browsers
      s.pull = pullDistance(dy);
      if (!s.armed && s.pull >= PULL_THRESHOLD) s.armed = true;
      else if (s.armed && s.pull < PULL_THRESHOLD) s.armed = false;
      paint(s.pull);
    };
    // Kringel halten, bis die Seite ihre Daten geholt hat, dann zurückfedern.
    const hold = async (animate) => {
      s.busy = true;
      paint(PULL_HOLD, animate);
      iconRef.current?.classList.add('animate-spin');
      const t0 = Date.now();
      await sleep(150);
      await whenIdle(15000);
      await sleep(Math.max(0, 500 - (Date.now() - t0)));
      if (!root.isConnected) return;
      iconRef.current?.classList.remove('animate-spin');
      s.busy = false; s.armed = false;
      paint(0, true);
    };
    const onEnd = async () => {
      if (s.startY == null) return;
      s.startY = null;
      if (!s.armed) { if (s.pull) paint(0, true); return; }
      haptic(); // beim Loslassen: auf dem iPhone nur innerhalb einer Berührung zuverlässig
      s.busy = true;
      paint(PULL_HOLD, true);
      iconRef.current?.classList.add('animate-spin');
      onRefresh(); // baut die Seite neu auf – die neue Anzeige übernimmt das Warten
      await sleep(50);
      if (root.isConnected) hold(false); // falls die Seite nicht neu aufgebaut wurde
    };
    // Nach dem Neuaufbau: dort weitermachen, wo die alte Anzeige aufgehört hat.
    if (takePendingRefresh()) hold(false);

    root.addEventListener('touchstart', onStart, { passive: true });
    root.addEventListener('touchmove', onMove, { passive: false });
    root.addEventListener('touchend', onEnd, { passive: true });
    root.addEventListener('touchcancel', cancel, { passive: true });
    return () => {
      root.removeEventListener('touchstart', onStart);
      root.removeEventListener('touchmove', onMove);
      root.removeEventListener('touchend', onEnd);
      root.removeEventListener('touchcancel', cancel);
    };
  }, [scrollRef, contentRef, onRefresh]);

  return (
    <div ref={indRef} aria-hidden="true"
      className="pointer-events-none absolute left-1/2 top-0 z-10 grid place-items-center h-9 w-9 rounded-full bg-card shadow-card ring-1 ring-line/60 text-mint-light dark:text-mint"
      style={{ transform: 'translate3d(-50%, -44px, 0)', opacity: 0 }}>
      <span ref={iconRef} className="grid place-items-center"><RotateCw size={18} strokeWidth={2.25} /></span>
    </div>
  );
}
