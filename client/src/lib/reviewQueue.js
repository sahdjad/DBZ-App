// Korrektur-Eingang: Abgaben filtern, nach Abgabetag gruppieren und die nächste
// offene Abgabe finden. Reine Funktionen (getestet in test/reviewQueue.test.js).

const pad = (n) => String(n).padStart(2, '0');
// Kalendertag in Ortszeit ("2026-12-11")
export const dayKey = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// Überschrift einer Tagesgruppe: Heute, Gestern, sonst Wochentag + Datum.
export function dayLabel(key, now = new Date()) {
  const today = dayKey(now);
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (key === today) return 'Heute';
  if (key === dayKey(y)) return 'Gestern';
  const d = new Date(`${key}T12:00:00`);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
}

export const isOpen = (s) => s.status === 'submitted';

// Filter: status 'open' | 'done' | 'all', Klasse, Hausaufgabe, Namenssuche.
export function filterQueue(list, { status = 'open', classId = '', assignmentId = '', query = '' } = {}) {
  const q = query.trim().toLocaleLowerCase('de');
  return list.filter((s) =>
    (status === 'all' || (status === 'open' ? isOpen(s) : !isOpen(s)))
    && (!classId || s.classId === classId)
    && (!assignmentId || s.assignmentId === assignmentId)
    && (!q || `${s.studentName || ''} ${s.assignmentTitle || ''}`.toLocaleLowerCase('de').includes(q)));
}

// Sortiert nach Abgabezeit (älteste zuerst = Abarbeiten in Reihenfolge) und
// gruppiert nach Abgabetag. Liefert [{ key, items }].
export function groupByDay(list, order = 'oldest') {
  const dir = order === 'newest' ? -1 : 1;
  const sorted = [...list].sort((a, b) => dir * String(a.submittedAt || '').localeCompare(String(b.submittedAt || '')));
  const groups = [];
  for (const s of sorted) {
    const key = s.submittedAt ? dayKey(s.submittedAt) : 'ohne-datum';
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(s);
    else groups.push({ key, items: [s] });
  }
  return groups;
}

// Nächste offene Abgabe nach `currentId` in der angezeigten Reihenfolge; am
// Ende wieder von vorn. `null`, wenn nichts mehr offen ist.
export function nextOpen(ordered, currentId) {
  const open = ordered.filter((s) => isOpen(s) && s.id !== currentId);
  if (!open.length) return null;
  const idx = ordered.findIndex((s) => s.id === currentId);
  return open.find((s) => ordered.indexOf(s) > idx) || open[0];
}

// Nach der Frist abgegeben?
export const isLate = (s) => Boolean(s.assignmentDueAt && s.submittedAt && Date.parse(s.submittedAt) > Date.parse(s.assignmentDueAt));
