// Wochenwahl als Kalender (Korrektur → Wochenübersicht): Monate als Raster mit
// Wochen-Zeilen (Mo–So). Wochen mit Hausaufgaben werden markiert und als
// „Woche 1, 2, …“ durchgezählt. Rein und testbar; Datumsschlüssel YYYY-MM-DD.

const pad = (n) => String(n).padStart(2, '0');
const toKey = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = (key) => new Date(`${key}T12:00:00Z`);
export const addDaysKey = (key, n) => { const d = parse(key); d.setUTCDate(d.getUTCDate() + n); return toKey(d); };
export const mondayOfKey = (key) => addDaysKey(key, -((parse(key).getUTCDay() + 6) % 7));

/** Kalenderwoche nach ISO 8601. */
export function isoWeek(key) {
  const d = parse(key);
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7)); // Donnerstag derselben Woche
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4, 12));
  return 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
}

/** Beginn des Schuljahres (1. September) für ein Datum. */
export function schoolYearStart(key) {
  const [y, m] = key.split('-').map(Number);
  return `${m >= 9 ? y : y - 1}-09-01`;
}

/** „Woche 1, 2, …“ je Wochenbeginn – in der Reihenfolge der Wochen mit Hausaufgaben. */
export function weekNumbers(weeks) {
  return Object.fromEntries([...weeks].sort((a, b) => a.start.localeCompare(b.start)).map((w, i) => [w.start, i + 1]));
}

/**
 * Monate von `from` bis `to` (jeweils inklusive) mit Wochen-Zeilen.
 * counts: { [Wochenbeginn]: Anzahl Hausaufgaben }.
 */
export function buildMonths(from, to, counts = {}) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    const first = `${y}-${pad(m)}-01`;
    const last = toKey(new Date(Date.UTC(y, m, 0, 12)));
    const weeks = [];
    for (let start = mondayOfKey(first); start <= last; start = addDaysKey(start, 7)) {
      const days = Array.from({ length: 7 }, (_, i) => {
        const key = addDaysKey(start, i);
        return { key, day: Number(key.slice(8)), inMonth: key.slice(0, 7) === first.slice(0, 7) };
      });
      weeks.push({ start, kw: isoWeek(start), count: counts[start] || 0, days });
    }
    out.push({ key: first.slice(0, 7), year: y, month: m, weeks });
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}
