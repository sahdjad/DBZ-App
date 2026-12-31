import { learningHints } from './learning.js';
import { db, newId } from './store.js';
import { notifyBatch, audit } from './domain.js';
import { STUDENT_ROLES, TEACHING_ROLES, isAdmin } from './rbac.js';

export const reminderOptions = [0, 5, 15, 30, 60, 120, 1440, 2880, 10080];
export const reminderTimes = (values) =>
  Array.isArray(values) ? [...new Set(values.filter((x) => reminderOptions.includes(x)))].slice(0, 2) : [];
const round = (n, total) => (total ? Math.round((n * 100) / total) : null);
export function rates(rows) {
  const total = (k) => rows.reduce((sum, r) => sum + (r[k] || 0), 0);
  const sessions = total('sessions');
  return {
    sessions,
    presence: round(total('present') + total('late'), sessions),
    late: round(total('late'), sessions),
    absent: round(total('unexcused'), sessions),
    minutes: total('totalMinutesLate'),
  };
}
export function schoolOffice(
  router,
  {
    noClass,cannotAssess,requireAuth,
    canManageClass,
    activeAccount,
    activeStudentIn,
    visibleClasses,
    attendanceStats,
    reportData,
    todayKey,
    addDays,
    expandEvent,
    canSeeSharedEvent,
    personMain,
    finishDueLessons,
    yearWin,
  },
) {
  const users = () => db.all('users').filter(activeAccount);
  const participants = (c) =>
    users().filter((u) => STUDENT_ROLES.includes(u.role) && activeStudentIn(u, c.id));
  const teachers = (c) =>
    users().filter((u) => TEACHING_ROLES.includes(u.role) && u.classIds?.includes(c.id));
  const summary = (c, from, to) =>
    participants(c).map((u) => {
      const report = reportData(u.id, { from, to }, c.id);
      return {
        id: u.id,
        name: u.name,
        ...report.attendance,
        missed: report.homework.missed + (report.homework.quizMissed || 0),
        open: report.homework.open,
      };
    });
  const staff = (req, res, next) =>
    isAdmin(req.user) || TEACHING_ROLES.includes(req.user.role) ? next() : res.sendStatus(403);
  router.get('/office', requireAuth, staff, (req, res) => {
    const date = todayKey(),
      accounts = new Set(),
      people = new Set(),
      expected = new Set();
    const allowed = visibleClasses(req.user).filter(
      (c) => c.active !== false && canManageClass(req.user, c.id),
    );
    const days = db.all('sessions').filter((s) => s.date === date);
    const all = [];
    const window=yearWin();
    const scores=new Map();
    if(isAdmin(req.user))for(const a of db.all('exam_attempts')){
      if(a.status!=='released'||!Number.isFinite(a.percent)||!a.releasedAt||a.releasedAt.slice(0,10)<window.from)continue;
      if(!scores.has(a.classId))scores.set(a.classId,[]);
      scores.get(a.classId).push(a);
    }
    const classes = allowed.map((c) => {
      const slots = days.filter(s => s.classId === c.id);
      const lesson = slots.find(s => s.status === 'active') ||
        slots.find(s => s.status === 'scheduled') ||
        slots.sort((a,b) => String(b.scheduledStart).localeCompare(String(a.scheduledStart)))[0];
      const roster = participants(c);
      const records = db.all('attendance').filter((a) => lesson && a.sessionId === lesson.id);
      const requests = db
        .all('absence_requests')
        .filter(
          (r) =>
            r.classId === c.id &&
            r.sessionDate === date &&
            r.status === 'approved' &&
            r.requestType === 'absent',
        );
      const cancelled=noClass({date,classId:c.id});
      const today = !cancelled && (
        db.all('school_plan').some(x=>x.kind==='lesson'&&x.classId===c.id&&x.date===date&&!x.cancelled)||
        (!!lesson && (lesson.status !== 'scheduled' || !!lesson.checkinOpenUntil)) ||
        c.weekday === new Date().getDay() ||
        !!records.length ||
        !!db.all('school_days').find((d) => d.date === date));
      let onsite = 0,
        late = 0,
        excused = 0,
        open = 0,
        missing = 0;
      const rows = roster.map((u) => {
        const rec = records.find((a) => a.studentId === u.id);
        const here = ['present', 'late'].includes(rec?.status);
        const absent = rec ? rec.status === 'excused' : requests.some((r) => r.studentId === u.id);
        const person = personMain(u).id;
        if (today) {
          accounts.add(person);
          if (!absent && lesson?.status !== 'ended') expected.add(person);
          if (here) {
            onsite++;
            if (lesson.status !== 'ended') people.add(person);
          }
          if (rec?.status === 'late') late++;
          if (absent) excused++;
          if (!rec && !absent) open++;
          if (rec?.status === 'unexcused') missing++;
        }
        const stats = {
          id: u.id,
          name: u.name,
          ...attendanceStats(u.id, window, { classId: c.id, includeExtra: true }),
        };
        if (c.kind !== 'extra') all.push(stats);
        return { ...stats, rates: rates([stats]), todayStatus: today ? rec?.status || (absent ? 'excused' : 'open') : null };
      });
      const faculty = teachers(c);
      const ids=new Set(roster.map(s=>s.id));
      const graded=(scores.get(c.id)||[]).filter(a=>ids.has(a.studentId));
      const performance=new Set(graded.map(a=>a.studentId)).size>=3?
        {count:graded.length,average:Math.round(graded.reduce((n,a)=>n+a.percent,0)/graded.length)}:undefined;
      return {
        id: c.id,
        name: c.name,
        capacity: c.capacity || null,performance,
        size: roster.length,
        today,cancelled,
        ended: lesson?.status === 'ended',
        onsite,
        late,
        excused,
        open,
        missing,
        rows,
        rates: rates(rows),
        teachers: faculty.map((u) => u.name),
        conflicts: faculty
          .filter((u) =>
            allowed.some(
              (b) =>
                b.id !== c.id &&
                u.classIds.includes(b.id) &&
                b.weekday === c.weekday &&
                c.startTime < b.endTime &&
                c.endTime > b.startTime,
            ),
          )
          .map((u) => u.name),
      };
    });
    const weeks = db
      .all('class_weeks')
      .filter((w) => allowed.some((c) => c.id === w.classId))
      .sort((a, b) => b.to.localeCompare(a.to))
      .map((w) => ({
        ...w,
        rows: w.rows.filter((r) => classes.find((c) => c.id === w.classId)?.rows.some((s) => s.id === r.id)),
      }));
    res.json({
      date,
      updatedAt: new Date().toISOString(),
      classes,
      weeks,
      rates: rates(all),
      people: people.size,
      total: accounts.size,
      expected: expected.size,
    });
  });
  router.patch('/admin/classes/:id/capacity', requireAuth, (req, res) => {
    const c = db.all('classes').find((x) => x.id === req.params.id);
    if (!isAdmin(req.user) || !c || !canManageClass(req.user, c.id)) return res.sendStatus(403);
    const { capacity } = req.body;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500)
      return res.status(400).json({ error: 'Bitte 1 bis 500 Plätze angeben.' });
    const old = c.capacity;
    c.capacity = capacity;
    db.commit();
    audit(req.user.id, 'capacity', 'class', c.id, { capacity: old }, { capacity });
    res.json({ capacity });
  });
  function weekly(date) {
    const weekday = new Date(date + 'T12:00:00').getDay();
    const to = addDays(date, -(weekday || 7)),
      from = addDays(to, -6);
    for (const c of db.all('classes').filter((c) => c.active !== false)) {
      if (db.all('class_weeks').some((w) => w.classId === c.id && w.to === to)) continue;
      if (
        !db
          .all('sessions')
          .some((s) => s.classId === c.id && s.date >= from && s.date <= to && s.status === 'ended')
      )
        continue;
      const rows = summary(c, from, to);
      const month = summary(c, addDays(to, -27), to);
      for (const row of rows) {
        const m = month.find((r) => r.id === row.id);
        row.hints = learningHints({ ...m, missing: m.unexcused, homework: m.missed });
      }
      const flagged = rows.filter((r) => r.hints.length).length;
      const lessons = db
        .all('sessions')
        .filter((s) => s.classId === c.id && s.date >= from && s.date <= to && s.status === 'ended');
      const team = teachers(c).map((t) => ({
        name: t.name,
        id: t.id,
        confirmed: db
          .all('attendance')
          .filter((a) => a.confirmedBy === t.id && lessons.some((l) => l.id === a.sessionId)).length,
      }));

      const week = {
        id: newId('week'),
        classId: c.id,
        from,
        to,
        team,
        lessons: lessons.length,
        rows,
        rates: rates(rows),
      };
      db.insert('class_weeks', week);
      // Nur aktive Verknüpfungen, höchstens eine neutrale Nachricht je Elternkonto und Woche.
      const attention = new Set(month.filter(m => m.late >= 3 || m.unexcused >= 2 || m.missed >= 2).map(m => m.id));
      const recipients = users().filter(u => u.role === 'eltern' && u.familyReminders === true &&
        u.childIds?.some(id => attention.has(id)) && u.lastFamilyWeek !== to);
      if (recipients.length) {
        for (const parent of recipients) parent.lastFamilyWeek = to;
        notifyBatch(recipients.map(u => ({
          userId: u.id, type: 'family_weekly', title: 'Wochenrückblick',
          body: 'Bitte prüfe die Anwesenheit und die Aufgaben deiner Kinder. Bei Fragen hilft die Klassenleitung.',
          deepLink: '/aufgaben', groupId: to, refId: to,
        })));
      }
      notifyBatch(
        users()
          .filter((u) => canManageClass(u, c.id))
          .map((u) => ({
            userId: u.id,
            type: 'weekly_review',
            title: 'Wochenbericht · ' + c.name,
            body: flagged
              ? 'Wochenbericht mit Hinweisen zur Lernbegleitung verfügbar.'
              : 'Dein Wochenbericht ist verfügbar.',
            level: 'info',
            refId: week.id,
            deepLink: '/schulbetrieb?ansicht=weeks',
          })),
      );
    }
  }
  function reminders(now) {
    const from = new Date(now - 86400000),
      until = new Date(now + 9 * 86400000);
    const recipients = users();
    for (const ev of db.all('events')) {
      if (!ev.reminders?.length || ev.status === 'pending') continue;
      for (const date of expandEvent(ev, from, until)) {
        const start = new Date(date + 'T' + (ev.startTime || '09:00')).getTime();
        for (const offset of reminderTimes(ev.reminders)) {
          const due = start - offset * 60000;
          if (!Number.isFinite(due) || now < due || now - due >= 60000 * 15 || Date.parse(ev.createdAt) > due)
            continue;
          const key = start + '-' + offset;
          if (ev.reminded?.includes(key)) continue;
          const sent = new Set(),
            batch = [];
          for (const u of recipients) {
            if (!canSeeSharedEvent(u, ev)) continue;
            const id = personMain(u).id;
            if (sent.has(id)) continue;
            sent.add(id);
            batch.push({
              userId: u.id,
              type: 'event',
              title: ev.scope === 'personal' ? 'Private Terminerinnerung' : ev.title,
              body: date.split('-').reverse().join('.') + ' ' + (ev.startTime || 'Ganztägig'),
              deepLink: '/kalender?datum=' + date,
              refId: ev.id,
              groupId: key,
              level: 'info',
            });
          }
          ev.reminded = [...(ev.reminded || []).slice(-29), key];
          db.commit();
          notifyBatch(batch);
        }
      }
    }
  }
  return (now = Date.now()) => {
    finishDueLessons(now);
    const today=todayKey();
    weekly(today);
    for(const g of db.all('learning_goals')){
      if(g.done||g.due>today||g.notifiedDue===g.due||!db.all('classes').some(c=>c.id===g.classId&&c.active!==false))continue;
      if(!activeStudentIn(db.all('users').find(s=>s.id===g.studentId),g.classId))continue;
      const to=users().filter(t=>t.role==='klassenlehrer'&&canManageClass(t,g.classId)&&!cannotAssess(t,g.studentId));
      if(!to.length)continue;
      g.notifiedDue=g.due;
      notifyBatch(to.map(t=>({userId:t.id,type:'learning_due',title:'Förderziel prüfen',body:'Eine Wiedervorlage ist fällig.',deepLink:'/schulbetrieb?ansicht=lernen',refId:g.id})));
    }
    reminders(now);
  };
}
