import { db, newId } from './store.js';
import { audit } from './domain.js';
import { isAdmin } from './rbac.js';

export function learning(
  router,
  {
    requireAuth,
    canManageClass,
    cannotAssess,
    activeStudentIn,
    visibleClasses,
    findUserById,
    attendanceStats,
    reportData,
    addDays,
    todayKey,
    validDay,
    enrollmentsOf,
  },
) {
  const staff = (u, id) =>
    canManageClass(u, id) && visibleClasses(u).some((c) => c.id === id && c.active !== false);
  const participants = (id) => db.all('users').filter((s) => activeStudentIn(s, id));
  const goals = (s, c) => db.all('learning_goals').filter((g) => g.studentId === s && g.classId === c);
  const canDocument=(u,id,child)=>['klassenlehrer','super_admin'].includes(u.role)&&staff(u,id)&&
    activeStudentIn(findUserById(child),id)&&!cannotAssess(u,child);
  router.post('/learning/:classId/meeting',requireAuth,(req,res)=>{
    const classId=req.params.classId;
    const {studentId,date,agreement}=req.body||{};
    if(!canDocument(req.user,classId,studentId))return res.sendStatus(403);
    if(!validDay(date)||date>todayKey()||typeof agreement!=='string'||!agreement.trim()||agreement.length>600)
      return res.status(400).json({error:'Gesprächsdatum und Vereinbarung prüfen.'});
    const note={id:newId('talk'),studentId,classId,date,agreement:agreement.trim(),author:req.user.id};
    db.insert('learning_meetings',note);
    audit(req.user.id,'learning.meeting','meeting',note.id,null,{date});
    res.json({note:{date,id:note.id,agreement:note.agreement}});
  });
  router.get('/learning/:classId', requireAuth, (req, res) => {
    const id = req.params.classId;
    if (!staff(req.user, id)) return res.sendStatus(403);
    const now = todayKey();
    const rows = participants(id)
      .map((s) => {
        const span = (offset) => {
          const from = addDays(now, -27 - offset),
            to = addDays(now, -offset);
          const { attendance: a, homework: h, exams } = reportData(s.id, { from, to }, id);
          return {
            from,
            to,
            days: a.sessions, exams:exams?.count||0, score:exams?.count?exams.avgPercent:null,
            late: a.late,
            missing: a.unexcused,
            excused: a.excused,
            minutes: a.totalMinutesLate,
            homework: h.missed + (h.quizMissed || 0),
          };
        };
        const current = span(0),
          previous = span(28);
        const hints = learningHints(current);
        if(current.exams>=3&&previous.exams>=3&&current.score+15<=previous.score)hints.push('Prüfungsergebnisse sind gesunken. Vergleichbarkeit und Unterstützungsbedarf prüfen.');
        if(goals(s.id,id).some(g=>!g.done&&g.due<=now))hints.push('Wiedervorlage fällig. Fortschritt gemeinsam besprechen.');
        const history = isAdmin(req.user)
          ? [...new Set(enrollmentsOf(s).map((e) => e.classId))]
              .filter((c) => c !== id && staff(req.user, c))
              .map((c) => {
                const exams = db
                  .all('exam_attempts')
                  .filter((a) => a.classId === c && a.studentId === s.id && a.status === 'released');
                return {
                  id: c,
                  name: db.all('classes').find((k) => k.id === c)?.name,
                  attendance: attendanceStats(s.id, null, { classId: c, allTime: true }),
                  exams: exams.map((e) => e.percent),
                  reports: db
                    .all('student_reports')
                    .filter((r) => r.classId === c && r.studentId === s.id && r.status === 'released')
                    .map((r) => ({
                      name: r.periodName,
                      grades: (r.grades || [])
                        .filter((g) => g.grade != null)
                        .map((g) => ({
                          name: r.subjects?.find((x) => x.id === g.subject)?.name || g.subject,
                          grade: g.grade,
                        })),
                    })),
                };
              })
          : [];
        return {
          id: s.id,
          name: s.name,
          current,
          previous,
          periods:[span(84),span(56),previous,current],
          hints,
          history,
          meetings:canDocument(req.user,id,s.id)?db.all('learning_meetings')
            .filter(x=>x.studentId===s.id&&x.classId===id).map(({date,id,agreement})=>({date,id,agreement})):undefined,
          goals: goals(s.id, id),
          editable: ['klassenlehrer', 'super_admin'].includes(req.user.role) && !cannotAssess(req.user, s.id),
        };
      })
      .sort((a, b) => b.hints.length - a.hints.length || a.name.localeCompare(b.name, 'de'));
    res.json({ rows });
  });
  router.post('/learning/:classId', requireAuth, (req, res) => {
    const classId = req.params.classId,
      { studentId, id, revision, target, step, due, done } = req.body || {};
    if (
      !['klassenlehrer', 'super_admin'].includes(req.user.role) ||
      !staff(req.user, classId) ||
      cannotAssess(req.user, studentId) ||
      !activeStudentIn(findUserById(studentId), classId)
    )
      return res.sendStatus(403);
    let g;
    if (id) {
      g = goals(studentId, classId).find((x) => x.id === id);
      if (!g || revision !== g.revision || typeof done !== 'boolean')
        return res.status(409).json({ error: 'Lernziel wurde geändert. Bitte neu laden.' });
      g.revision++;
      g.done = done;
    } else {
      if (
        !validDay(due) ||
        due < todayKey() ||
        [target, step].some((x) => typeof x !== 'string' || !x.trim() || x.length > 240)
      )
        return res.status(400).json({ error: 'Ziel, nächsten Schritt und gültigen Termin angeben.' });
      g = {
        id: newId('goal'),
        studentId,
        classId,
        target: target.trim(),
        step: step.trim(),
        due,
        done: false,
        revision: 0,
        author: req.user.id,
      };
      db.all('learning_goals').push(g);
    }
    g.updatedAt = new Date().toISOString();
    db.commit();
    audit(req.user.id, 'learning.goal', 'goal', g.id, null, { done: g.done });
    res.json({ goal: g });
  });
  // Separate Projektion für Familien. Keine internen Hinweise, Antworten oder Bewertungen.
  router.patch('/learning-work/reminders', requireAuth, (req, res) => {
    if (req.user.role !== 'eltern') return res.sendStatus(403);
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') return res.sendStatus(400);
    const account = findUserById(req.user.id);
    account.familyReminders = enabled;
    db.commit();
    res.json({ enabled });
  });
  router.get('/learning-work', requireAuth, (req, res) => {
    const u = req.user,
      items = [];
    for (const c of visibleClasses(u).filter((c) => c.active !== false)) {
      const manager = staff(u, c.id);
      const learners = manager
        ? []
        : participants(c.id).filter(
            (s) => s.id === u.id || (u.role === 'eltern' && u.childIds?.includes(s.id)),
          );
      for (const s of learners)
        for (const g of goals(s.id, c.id))
          items.push({
            id: g.id,
            childId: s.id,
            name: s.name,
            className: c.name,
            target: g.target,
            step: g.step,
            due: g.due,
            done: g.done,
          });
      for (const g of db.all('quiz_games').filter((x) => x.mode === 'homework' && x.classId === c.id)) {
        for (const s of manager ? [u] : learners) {
          if (!manager && g.roster && !g.roster.includes(s.id)) continue;
          const done = g.players.find((p) => p.id === s.id)?.answers.length === g.items.length;
          items.push({
            id: g.id,
            quiz: true,
            childId: s.id,
            name: manager ? '' : s.name,
            className: c.name,
            target: g.title,
            due: new Date(g.deadline).toISOString(),
            done,
            closed: !!g.closed || Date.now() >= g.deadline,
          });
        }
      }
    }
    res.json({ items, enabled: u.role === 'eltern' && findUserById(u.id).familyReminders === true });
  });
}

export function learningHints(current) {
  const hints = [];
  if (current.missing >= 2) hints.push('Fehltage gemeinsam klären und offene Anträge prüfen.');
  if (current.late >= 3) hints.push('Ankunftszeit besprechen und ein erreichbares Ziel setzen.');
  if (current.homework >= 2) hints.push('Aufgabenumfang und Zugang zu Materialien prüfen.');
  if (current.excused >= 3) hints.push('Nachholmaterial anbieten.');
  if(current.exams>=3&&current.score!=null&&current.score<50)hints.push('Prüfungsaufgaben gemeinsam durchgehen und Verständnis prüfen.');
  return hints;
}
