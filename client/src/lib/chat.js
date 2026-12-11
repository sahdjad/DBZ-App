// Chat-Darstellung: Tagestrenner, aufeinanderfolgende Nachrichten derselben
// Person zusammenfassen (wie in Messenger-Apps) und Farben je Person.
// Rein, ohne Browser-APIs (getestet in test/chat.test.js).
import { dayKey } from './reviewQueue.js';

const GAP_MS = 5 * 60 * 1000; // innerhalb von 5 Minuten = eine Gruppe

/**
 * Liefert eine Liste aus { type: 'day', key } und { type: 'msg', m, mine,
 * first, last } – first/last markieren Anfang und Ende einer Gruppe
 * (Name nur oben, Ecke/Avatar nur unten).
 */
export function layoutMessages(messages, meId) {
  const out = [];
  let prev = null;
  let prevDay = null;
  messages.forEach((m, i) => {
    const day = dayKey(m.createdAt);
    if (day !== prevDay) { out.push({ type: 'day', key: day }); prevDay = day; prev = null; }
    const next = messages[i + 1];
    const same = (a, b) => a && b && a.senderId === b.senderId && !a.recalled && !b.recalled
      && dayKey(a.createdAt) === dayKey(b.createdAt)
      && Math.abs(new Date(b.createdAt) - new Date(a.createdAt)) <= GAP_MS;
    out.push({ type: 'msg', m, mine: m.senderId === meId, first: !same(prev, m), last: !same(m, next) });
    prev = m;
  });
  return out;
}

// Gut unterscheidbare Namensfarben (hell und dunkel lesbar). Lehrkräfte und
// Schüler bekommen getrennte Farbfamilien, damit man die Rolle sofort sieht.
export const STAFF_HUES = ['#0F7A5A', '#1E6FB8', '#7A4FB5', '#B5532E', '#0E7C86'];
export const LEARNER_HUES = ['#B07A12', '#C0457A', '#5E7A1E', '#8A5A2B', '#3F6FD1'];

function hash(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}
export function nameColor(senderId, role) {
  const list = role === 'staff' ? STAFF_HUES : LEARNER_HUES;
  return list[hash(senderId) % list.length];
}

export const timeOf = (iso) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

// Initialen für den kleinen Avatar neben fremden Nachrichten.
export function initials(name = '') {
  const parts = String(name).replace(/\(.*?\)/g, '').split(/[\s·]+/).filter(Boolean);
  const pick = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts;
  return pick.map((p) => p[0]).join('').slice(0, 2).toUpperCase();
}
