// Gummiband für „Herunterziehen zum Neuladen“: Der Inhalt folgt dem Finger
// zuerst fast 1:1 und dann mit zunehmendem Widerstand, nie weiter als MAX.
export const PULL_THRESHOLD = 72; // ab hier wird beim Loslassen neu geladen
export const PULL_HOLD = 56; // Höhe, in der der Kringel während des Ladens wartet
export const PULL_MAX = 140;

export function pullDistance(dy, max = PULL_MAX) {
  if (!(dy > 0)) return 0;
  return max * (1 - Math.exp(-dy / max));
}
