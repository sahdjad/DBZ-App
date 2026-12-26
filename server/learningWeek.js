// Alle Tagesgrenzen gehören zur Schule, unabhängig von Server- und Gerätezeit.
const berlin = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });
const shift = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const startOfWeek = date => shift(date, -((new Date(date).getUTCDay() + 6) % 7));

export function assignmentStatus(sub, overdue) {
  if (!sub) return overdue ? 'missed' : 'not_opened';
  return ['passed', 'revision_required'].includes(sub.status) ? sub.status : 'submitted';
}

// Individuelle Fristen können nur verlängern. UTC-Versatz und fehlerhafte
// ältere Einträge dürfen die Reihenfolge nicht beeinflussen.
export function laterDue(current, candidate) {
  if (!candidate) return current;
  const time = Date.parse(candidate);
  return Number.isFinite(time) && (!current || time > Date.parse(current)) ? candidate : current;
}

export function workFor(student, assignments, submissions, extensions, now = Date.now()) {
  const latest = new Map(), submitted = new Map();
  for (const e of extensions) {
    if (e.studentId === student.id) latest.set(e.assignmentId, laterDue(latest.get(e.assignmentId), e.newDueAt));
  }
  for (const s of submissions) {
    if (s.studentId === student.id && !submitted.has(s.assignmentId)) submitted.set(s.assignmentId, s);
  }
  return assignments.map(a => {
    const dueAt = a.dueAt ? laterDue(a.dueAt, latest.get(a.id)) : null;
    const time = Date.parse(dueAt);
    const studentStatus = assignmentStatus(submitted.get(a.id), time < now);
    return {
      id: a.id, title: a.title, subjectId: a.subjectId, createdAt: a.createdAt, dueAt,
      day: Number.isFinite(time) ? berlin.format(time) : null, studentStatus,
      open: studentStatus === 'not_opened' || studentStatus === 'revision_required',
    };
  });
}

// Nur die für die Anzeige benötigten Angaben. Keine Notizen, Antragsgründe,
// Audiodateien, Bewertungen oder Details anderer Kinder.
export function learningWeek(work, attendance, requests, today = berlin.format(new Date())) {
  const monday = startOfWeek(today);
  const recent = shift(today, -6);
  const tomorrow = shift(today, 1);
  const weeks = [-7, 0, 7].map(offset => ({
    from: shift(monday, offset), to: shift(monday, offset + 6), assignments: [],
    attendance: { sessions: 0, present: 0, late: 0, excused: 0, unexcused: 0, left_early: 0 },
  }));
  const weekOf = day => weeks.find(w => day >= w.from && day <= w.to);
  const reminders = { today: 0, tomorrow: 0, absences: [] };
  for (const { id, title, dueAt, day, studentStatus, open } of work) {
    if (!day) continue;
    if (open && day === today) reminders.today++;
    if (open && day === tomorrow) reminders.tomorrow++;
    weekOf(day)?.assignments.push({ id, title, dueAt, studentStatus });
  }
  const reported = new Set(requests.filter(r => r.requestType === 'absent' && ['pending','approved'].includes(r.status))
    .map(r => r.classId + '/' + r.sessionDate));
  const absences = new Set();
  for (const { day, status, classId } of attendance) {
    if (!day || day > today) continue;
    const row = weekOf(day)?.attendance;
    if (row && ['present','late','excused','unexcused','left_early'].includes(status)) {
      row.sessions++;
      row[status]++;
    }
    if (status === 'unexcused' && day >= recent && !reported.has(classId + '/' + day)) absences.add(day);
  }
  reminders.absences = [...absences].sort().reverse();
  return { weeks, reminders };
}
