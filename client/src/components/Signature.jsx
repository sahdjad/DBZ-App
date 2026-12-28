import { useRef } from 'react';
export function Ink({ value }) {
  if (!value?.length) return null;
  return (
    <svg
      viewBox="0 0 400 120"
      className="w-full max-w-64"
      aria-label="Handschriftliche Unterschrift"
      role="img"
    >
      {value.map((l, i) => (
        <polyline
          key={i}
          points={l.map((pt) => pt.join(',')).join(' ')}
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      ))}
    </svg>
  );
}
export function Signature({ value, onChange }) {
  const drawing = useRef(null);
  const point = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [
      Math.round(Math.max(0, Math.min(400, (400 * (e.clientX - r.left)) / r.width))),
      Math.round(Math.max(0, Math.min(120, (120 * (e.clientY - r.top)) / r.height))),
    ];
  };
  return (
    <details className="py-2">
      <summary className="cursor-pointer">Handschriftlich unterschreiben</summary>
      <p className="text-sm text-sage-muted py-2">
        Optional mit Finger, Stift oder Maus. Die Zeichnung erscheint auf diesem Zeugnis und im Ausdruck.
      </p>
      <div
        className="relative border border-line rounded-xl bg-white text-black touch-none max-w-sm"
        style={{ aspectRatio: '400/120' }}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = { base: value, line: [point(e)], id: e.pointerId };
        }}
        onPointerMove={(e) => {
          const d = drawing.current;
          if (
            !d ||
            d.id !== e.pointerId ||
            d.line.length >= 500 ||
            d.base.length >= 64 ||
            d.base.reduce((n, l) => n + l.length, 0) + d.line.length >= 2200
          )
            return;
          d.line.push(point(e));
          onChange([...d.base, [...d.line]]);
        }}
        onLostPointerCapture={() => {
          drawing.current = null;
        }}
      >
        <div className="absolute inset-0 pointer-events-none [&_svg]:max-w-none">
          <Ink value={value} />
        </div>
      </div>
      <button type="button" className="py-3 text-sm" onClick={() => onChange([])}>
        Zeichnung löschen
      </button>
    </details>
  );
}
