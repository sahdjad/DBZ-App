import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';

/**
 * Rendert einen scanbaren QR-Code für einen Textwert (hier: den Check-in-Token).
 * Dunkle Module auf hellem Grund für beste Scanbarkeit; im DBZ-Grün gehalten.
 */
export function QrImage({ value, size = 220, alt = 'QR-Code zum Einchecken' }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let alive = true;
    // Intern in hoher Auflösung erzeugen (3×) und kleiner anzeigen -> auf Retina-
    // Displays (Handy!) gestochen scharf statt verschwommen, und beim Drucken top.
    QRCode.toDataURL(value, {
      margin: 2,
      width: Math.max(600, Math.round(size * 3)),
      color: { dark: '#08150dff', light: '#F6FAF8ff' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => alive && setSrc(url))
      .catch(() => alive && setSrc(''));
    return () => {
      alive = false;
    };
  }, [value, size]);
  if (!src) return <div style={{ width: size, height: size }} className="rounded-lg bg-subtle animate-pulse" />;
  return <img src={src} style={{ width: size, height: size }} alt={alt} className="rounded-lg" />;
}

// Mittig gesetzter QR-Code auf DBZ-grünem Muster-Hintergrund (Tür-QR,
// Sitzungs-Code, Schultag). Kinder: Aktionen unter dem Code.
export function QrStage({ value, title, subtitle, caption, size = 220, children }) {
  return (
    <div className="qr-stage">
      {title && <div className="font-display text-xl mb-1">{title}</div>}
      {subtitle && <div className="text-xs uppercase tracking-[0.2em] text-[#d8c38a] mb-4">{subtitle}</div>}
      <div className="qr-tile"><QrImage value={value} size={size} /></div>
      {caption && <div className="mt-4 text-base font-bold uppercase tracking-wide text-[#f6d27a]">{caption}</div>}
      {children && <div className="mt-4 w-full flex flex-col items-center gap-2">{children}</div>}
    </div>
  );
}

// Nur den QR-Code drucken (ein sauberes Blatt), NICHT die ganze Webseite.
// Öffnet ein eigenes Druckfenster mit hochauflösendem QR -> genau eine Seite.
export async function printQrCode(code, title = '', subtitle = '') {
  const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  let dataUrl = '';
  try {
    dataUrl = await QRCode.toDataURL(code, { margin: 2, width: 1200, color: { dark: '#08150d', light: '#ffffff' }, errorCorrectionLevel: 'M' });
  } catch {
    window.print();
    return;
  }
  // Druckansicht INNERHALB der App (kein neues Fenster): in der installierten
  // App auf iPad/iPhone gäbe es dort keinen Weg zurück. Oben "Zurück" und
  // "Drucken"; Zurück-Geste/Escape schließen ebenfalls.
  document.getElementById('dbz-qr-print')?.remove();
  const host = document.createElement('div');
  host.id = 'dbz-qr-print';
  host.innerHTML =
    '<style>' +
    '#dbz-qr-print{position:fixed;inset:0;z-index:200;background:#fff;overflow:auto;font-family:system-ui,-apple-system,sans-serif;}' +
    '#dbz-qr-print .bar{position:sticky;top:0;display:flex;justify-content:space-between;gap:12px;padding:max(env(safe-area-inset-top),12px) 16px 12px;background:#0f2a1e;}' +
    '#dbz-qr-print .bar button{border:0;border-radius:999px;padding:10px 18px;font-size:16px;font-weight:600;cursor:pointer;}' +
    '#dbz-qr-print .back{background:rgba(255,255,255,.15);color:#fff;}#dbz-qr-print .print{background:#fff;color:#0f2a1e;}' +
    '#dbz-qr-print .sheet{min-height:calc(100% - 70px);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:18px;padding:24px;}' +
    '#dbz-qr-print .t{font-size:26px;font-weight:700;color:#0f2a1e;}#dbz-qr-print img{width:min(115mm,80vw);height:auto;aspect-ratio:1;}' +
    '#dbz-qr-print .c{font-family:ui-monospace,SFMono-Regular,monospace;font-size:30px;letter-spacing:.2em;color:#08150d;word-break:break-all;}' +
    '#dbz-qr-print .s{font-size:26px;font-weight:800;text-transform:uppercase;letter-spacing:.03em;color:#b91c1c;max-width:150mm;}' +
    '@media print{@page{margin:14mm;}body>*:not(#dbz-qr-print){display:none!important;}#dbz-qr-print{position:static;overflow:visible;}#dbz-qr-print .bar{display:none;}#dbz-qr-print .sheet{min-height:90vh;}}' +
    '</style>' +
    '<div class="bar"><button type="button" class="back">← Zurück</button><button type="button" class="print">Drucken</button></div>' +
    '<div class="sheet">' +
    (title ? `<div class="t">${esc(title)}</div>` : '') +
    `<img src="${dataUrl}" alt="QR-Code" />` +
    `<div class="c">${esc(code)}</div>` +
    (subtitle ? `<div class="s">${esc(subtitle)}</div>` : '') +
    '</div>';
  document.body.appendChild(host);
  let closed = false;
  const close = (fromPop) => {
    if (closed) return;
    closed = true;
    host.remove();
    window.removeEventListener('popstate', onPop);
    window.removeEventListener('keydown', onKey);
    if (!fromPop) { try { window.history.back(); } catch { /* egal */ } }
  };
  const onPop = () => close(true);
  const onKey = (e) => { if (e.key === 'Escape') close(false); };
  try { window.history.pushState({ ...(window.history.state || {}), dbzQrPrint: true }, ''); } catch { /* egal */ }
  window.addEventListener('popstate', onPop);
  window.addEventListener('keydown', onKey);
  host.querySelector('.back').addEventListener('click', () => close(false));
  host.querySelector('.print').addEventListener('click', () => window.print());
}

/**
 * Kamera-Scannen ist überall möglich, wo die Kamera per getUserMedia verfügbar ist
 * (inkl. iOS-Safari). Die eigentliche QR-Erkennung übernimmt jsQR im Browser.
 */
export async function qrScanSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

async function makeBarcodeDetector() {
  try {
    if (!('BarcodeDetector' in window)) return null;
    const formats = await window.BarcodeDetector.getSupportedFormats();
    if (!formats.includes('qr_code')) return null;
    return new window.BarcodeDetector({ formats: ['qr_code'] });
  } catch {
    return null;
  }
}

/**
 * Kamera-basierter QR-Scanner. Ruft onResult(text) beim ersten Treffer auf.
 * Nutzt – wo vorhanden – die native BarcodeDetector-API (Android Chrome), sonst
 * jsQR als plattformübergreifende Erkennung (auch iOS/Safari).
 */
export function QrScanner({ onResult, onError }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const timerRef = useRef(null);
  const streamRef = useRef(null);
  const [active, setActive] = useState(true);

  useEffect(() => {
    let stopped = false;
    setActive(true);

    const stop = () => {
      stopped = true;
      setActive(false);
      clearTimeout(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        const video = videoRef.current;
        if (stopped || !video) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        streamRef.current = stream;
        video.srcObject = stream;
        video.setAttribute('playsinline', 'true');
        await video.play();

        let detector = await makeBarcodeDetector();
        const canvas = canvasRef.current || document.createElement('canvas');
        canvasRef.current = canvas;

        const tick = async () => {
          if (stopped) return;
          let value = null;
          try {
            if (detector) {
              const codes = await detector.detect(video);
              if (codes.length) value = codes[0].rawValue;
            } else if (video.videoWidth) {
              // Bild herunterskalieren für flüssige Erkennung.
              const w = Math.min(video.videoWidth, 640);
              const h = Math.round((video.videoHeight / video.videoWidth) * w);
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              ctx.drawImage(video, 0, 0, w, h);
              const img = ctx.getImageData(0, 0, w, h);
              const found = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
              if (found?.data) value = found.data;
            }
          } catch {
            detector = null; // Bei defekter nativer Erkennung auf jsQR wechseln.
          }
          if (stopped) return;
          if (value) {
            stop();
            onResult(value);
            return;
          }
          timerRef.current = setTimeout(tick, detector ? 120 : 180);
        };
        tick();
      } catch (err) {
        if (stopped) return;
        stop();
        onError?.(err);
      }
    })();

    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="relative rounded-xl overflow-hidden border border-line bg-black">
      <video ref={videoRef} playsInline muted className="w-full aspect-square object-cover" />
      {active && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="h-40 w-40 rounded-lg border-2 border-mint/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
        </div>
      )}
    </div>
  );
}
