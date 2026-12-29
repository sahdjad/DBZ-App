import { db, newId } from './store.js';
import { audit } from './domain.js';

const teacher = (u) => ['klassenlehrer', 'vertretung'].includes(u?.role);
const text = (value, max) => typeof value === 'string' && value.trim().length <= max;
const clock = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const overlap = (a, b) => a.date === b.date && a.start < b.end && b.start < a.end;
const startOf = (x) => Date.parse(x.date + 'T' + x.start + ':00');

export function planner(
  router,
  {
    requireAuth,
    visibleClasses,
    canManageClass,
    activeAccount,
    activeStudentIn,
    findUserById,
    validDay,
    todayKey,
    personMain,
    cannotAssess,
  },
) {
  const staff = (u, id) => teacher(u) && activeAccount(u) && canManageClass(u, id);
  const family = (u, id) =>
    u?.role === 'eltern' && activeAccount(u)
      ? (u.childIds || []).map(findUserById).filter((x) => x && activeStudentIn(x, id))
      : [];
  const classes = (u) =>
    visibleClasses(u).filter(
      (c) =>
        c.active !== false && (canManageClass(u, c.id) || activeStudentIn(u, c.id) || family(u, c.id).length),
    );
  const entries = () => db.all('school_plan');
  const same = (a, b) => a && b && personMain(a).id === personMain(b).id;
  function booked(x) {
    return x.parent && family(findUserById(x.parent), x.classId).some((s) => s.id === x.child);
  }
  function access(req, res, next) {
    const group = classes(req.user).find((c) => c.id === req.params.classId);
    if (!group) return res.sendStatus(403);
    req.planClass = group;
    next();
  }
  router.get('/plan', requireAuth, (req, res) => {
    const u = req.user;
    const faculty = db.all('users').filter(teacher);
    const byClass = new Map();
    for (const entry of entries()) {
      if (!byClass.has(entry.classId)) byClass.set(entry.classId, []);
      byClass.get(entry.classId).push(entry);
    }
    const groups = classes(u).map((c) => {
      const manager = canManageClass(u, c.id);
      const teachers = manager
        ? faculty
            .filter((t) => staff(t, c.id))
            .map((t) => ({ id: t.id, name: t.name, sub: t.role === 'vertretung' }))
        : [];
      const items = [];
      for (const x of byClass.get(c.id) || []) {
        const owner = findUserById(x.teacher);
        const item = {
          id: x.id,
          date: x.date,
          start: x.start,
          end: x.end,
          kind: x.kind,
          teacher: owner?.name || 'Ehemalige Lehrkraft',
          sub: x.sub,
          version: x.version,
        };
        if (x.kind === 'lesson') {
          items.push({
            ...item,
            subject: x.subject,
            topic: x.topic,
            progress: manager && (u.role !== 'vertretung' || x.teacher === u.id) ? x.progress : undefined,
            editable: manager && (u.role !== 'vertretung' || x.teacher === u.id),
          });
        } else if (
          startOf(x) > Date.now() &&
          staff(owner, c.id) &&
          (x.teacher === u.id || u.role === 'eltern')
        ) {
          const taken = !!booked(x),
            mine = taken && x.parent === u.id;
          items.push({
            ...item,
            taken,
            mine,
            child: taken && (mine || x.teacher === u.id) ? findUserById(x.child)?.name : undefined,
          });
        }
      }
      return {
        id: c.id,
        name: c.name,
        weekday: c.weekday,
        start: c.startTime,
        end: c.endTime,
        manager,
        teachers,
        children: family(u, c.id).map((s) => ({ id: s.id, name: s.name })),
        items: items.sort((a, b) => startOf(a) - startOf(b)),
      };
    });
    res.json({ groups, today: todayKey() });
  });
  router.post('/plan/:classId', requireAuth, access, (req, res) => {
    const u = req.user,
      id = req.planClass.id;
    const { kind, date, start, end, teacherId, subject = '', topic = '', progress = '' } = req.body || {};
    if (!canManageClass(u, id) || !['lesson', 'meeting'].includes(kind)) return res.sendStatus(403);
    const owner = kind === 'meeting' ? u : findUserById(teacherId);
    if (!staff(owner, id) || (u.role === 'vertretung' && owner.id !== u.id)) return res.sendStatus(403);
    const slot = { kind, date, start, end, classId: id, teacher: owner.id, sub: owner.role === 'vertretung' };
    if (
      !validDay(date) ||
      !clock(start) ||
      !clock(end) ||
      start >= end ||
      !Number.isFinite(startOf(slot)) ||
      (owner.validUntil && date > owner.validUntil) ||
      (kind === 'meeting' && startOf(slot) <= Date.now())
    )
      return res.status(400).json({ error: 'Bitte Datum, Einsatzzeit und Uhrzeit prüfen.' });
    if (kind === 'lesson') {
      if (!text(subject, 70) || !subject.trim() || !text(topic, 500) || !text(progress, 800))
        return res.status(400).json({ error: 'Bitte Fach und Textlänge prüfen.' });
      Object.assign(slot, { subject: subject.trim(), topic: topic.trim(), progress: progress.trim() });
    }
    if (
      entries().some(
        (x) =>
          overlap(x, slot) &&
          ((x.classId === id && x.kind === 'lesson' && kind === 'lesson') ||
            same(owner, findUserById(x.teacher)) ||
            (booked(x) && same(owner, findUserById(x.parent)))),
      )
    )
      return res.status(409).json({ error: 'Diese Zeit ist bereits belegt.' });
    slot.id = newId('plan');
    slot.version = 1;
    db.insert('school_plan', slot);
    audit(u.id, 'plan.create', 'school_plan', slot.id, null, { kind, date });
    res.json({ id: slot.id });
  });
  router.patch('/plan/:classId/:id', requireAuth, access, (req, res) => {
    const u = req.user,
      id = req.planClass.id;
    const x = entries().find((item) => item.id === req.params.id && item.classId === id);
    if (!x) return res.sendStatus(404);
    const { action, version, childId, topic, progress } = req.body || {};
    const conflict = () =>
      res.status(409).json({ error: 'Der Plan hat sich geändert. Bitte erneut prüfen.' });
    if (x.kind === 'lesson') {
      if (!canManageClass(u, id) || (u.role === 'vertretung' && x.teacher !== u.id))
        return res.sendStatus(403);
      if (version !== x.version) return conflict();
      if (action === 'record' && text(topic, 500) && text(progress, 800)) {
        x.topic = topic.trim();
        x.progress = progress.trim();
      } else if (action !== 'remove') return res.sendStatus(400);
    } else {
      const owner = findUserById(x.teacher);
      if (!staff(owner, id) || startOf(x) <= Date.now()) return conflict();
      if (action === 'remove' && u.id === owner.id) {
        if (booked(x) || version !== x.version) return conflict();
      } else {
        if (u.role !== 'eltern') return res.sendStatus(403);
        if (version !== x.version) return conflict();
        if (action === 'book') {
          if (!family(u, id).some((s) => s.id === childId) || cannotAssess(owner, childId) || same(u, owner))
            return res.sendStatus(403);
          if (
            booked(x) ||
            entries().some(
              (y) =>
                y !== x &&
                overlap(x, y) &&
                (same(u, findUserById(y.teacher)) ||
                  (booked(y) && (y.child === childId || same(u, findUserById(y.parent))))),
            )
          )
            return conflict();
          x.parent = u.id;
          x.child = childId;
        } else if (action === 'cancel' && x.parent === u.id) {
          delete x.parent;
          delete x.child;
        } else return res.sendStatus(403);
      }
    }
    if (action === 'remove') entries().splice(entries().indexOf(x), 1);
    else x.version++;
    db.commit();
    audit(u.id, 'plan.' + action, 'school_plan', x.id, null, { date: x.date });
    res.json({ ok: true });
  });
}
