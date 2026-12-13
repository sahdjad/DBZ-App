// „Liquid Touch“ für die Tab-Leiste: Federphysik nach Apples Parametern
// (Dämpfung + Reaktionszeit statt Masse/Steifigkeit), Schwung-Projektion,
// Gummiband am Rand und Tropfen-Dehnung aus der Geschwindigkeit. Rein, testbar.

/** Ein Zeitschritt einer Feder. state: { x, v }, Ziel target, dt in Sekunden. */
export function springStep(state, target, dt, { response = 0.42, damping = 0.78 } = {}) {
  const k = (2 * Math.PI / response) ** 2;
  const c = (4 * Math.PI * damping) / response;
  const a = -k * (state.x - target) - c * state.v;
  const v = state.v + a * dt;
  return { x: state.x + v * dt, v };
}

/** Ruht die Feder (nah am Ziel, kaum Bewegung)? */
export const springAtRest = (state, target) => Math.abs(state.v) < 4 && Math.abs(state.x - target) < 0.3;

/** Wohin ein Wurf mit Geschwindigkeit v (px/s) ausrollen würde (Apples Formel). */
export const project = (v, rate = 0.998) => ((v / 1000) * rate) / (1 - rate);

/** Gummiband: je weiter über den Rand, desto weniger folgt die Linse. */
export function rubberband(overshoot, dimension, constant = 0.55) {
  const o = Math.abs(overshoot);
  return Math.sign(overshoot) * ((o * dimension * constant) / (dimension + constant * o));
}

/** Position begrenzen, mit Gummiband außerhalb von [min, max]. */
export function clampRubber(x, min, max, dimension) {
  if (x < min) return min + rubberband(x - min, dimension);
  if (x > max) return max + rubberband(x - max, dimension);
  return x;
}

/** Tropfen-Dehnung: schnell = breiter und flacher, ruhig = rund. */
export function stretch(v) {
  const s = Math.min(0.3, Math.abs(v) / 2600);
  return { sx: 1 + s, sy: 1 - s * 0.45 };
}

/** Nächster Tab für eine Position (Linse links), begrenzt auf 0..n-1. */
export const nearestIndex = (x, slot, n) => Math.max(0, Math.min(n - 1, Math.round(x / Math.max(1, slot))));
