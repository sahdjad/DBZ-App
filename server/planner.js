import { db, newId } from './store.js';
import { audit, notifyBatch } from './domain.js';

const teacher = (u) => ['klassenlehrer', 'vertretung'].includes(u?.role);
const text = (value, max) => typeof value === 'string' && value.trim().length <= max;
const clock = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const overlap = (a, b) => a.date === b.date && a.start < b.end && b.start < a.end;
const startOf = (x) => Date.parse(x.date + 'T' + x.start + ':00');

export function planner(
  router,
  {
    schoolHoliday,
    requireAuth,
    visibleClasses,
    canManageClass,
    activeAccount,
    activeStudentIn,
    findUserById,
    validDay,
    addDays,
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
  const unavailable = (t, x) =>
    entries().some((y) => y.date === x.date && y.absentId && same(t, findUserById(y.absentId)));
  const eligible = (t, x) =>
    staff(t, x.classId) && !unavailable(t, x) && (!t.validUntil || x.date <= t.validUntil);
  const conflictFor = (t, x) =>
    entries().some(
      (y) =>
        y !== x &&
        !y.cancelled &&
        overlap(x, y) &&
        (same(t, findUserById(y.teacher)) || (booked(y) && same(t, findUserById(y.parent)))),
    );
  function substitutes(x, pool = db.all('users')) {
    return pool.filter(
      (t) =>
        t.role === 'vertretung' && eligible(t, x) && !same(t, findUserById(x.teacher)) && !conflictFor(t, x),
    );
  }
  function message(x, ids, title) {
    const deliveries = [...new Set(ids)]
      .filter((id) => activeAccount(findUserById(id)))
      .map((userId) => ({
        userId,
        type: 'school_plan',
        title,
        body: x.date.split('-').reverse().join('.') + ' · ' + x.start + ' Uhr',
        deepLink:
          '/schulplan?klasse=' + encodeURIComponent(x.classId) + (x.kind === 'meeting' ? '&tab=meeting' : ''),
        refId: x.id,
      }));
    if (deliveries.length) notifyBatch(deliveries);
  }
  function announce(x, title) {
    const recipients = db
      .all('users')
      .filter(
        (u) =>
          activeAccount(u) &&
          (activeStudentIn(u, x.classId) || family(u, x.classId).length || staff(u, x.classId)),
      )
      .map((u) => u.id);
    message(x, recipients, title);
  }
  const off = (x) => x.cancelled || schoolHoliday(x.date);
  function events(u, from, to) {
    const allowed = new Map(classes(u).map((c) => [c.id, c.name]));
    return entries()
      .filter(
        (x) =>
          allowed.has(x.classId) &&
          startOf(x) >= +from &&
          startOf(x) <= +to &&
          (x.kind === 'lesson' ||
            (booked(x) &&
              staff(findUserById(x.teacher), x.classId) &&
              (x.teacher === u.id || x.parent === u.id))),
      )
      .map((x) => ({
        date: x.date,
        planId: x.id,
        planKind: x.kind,
        type: 'lesson',
        time: x.start + '–' + x.end,
        startTime: x.start,
        endTime: x.end,
        classId: x.classId,
        className: allowed.get(x.classId),
        scope: 'class',
        editable: false,
        recurring: !!x.series,
        title:
          x.kind === 'meeting'
            ? 'Elterngespräch'
            : (off(x) ? 'Entfällt · ' : '') + x.subject + (x.sub ? ' · Vertretung' : ''),
        note: x.kind === 'lesson' && !off(x) ? findUserById(x.teacher)?.name : '',
        cancelled: !!off(x),
      }));
  }
  function tick(now = Date.now()) {
    for (const x of entries()) {
      if (
        x.kind !== 'meeting' ||
        !db.all('classes').some((c) => c.id === x.classId && c.active !== false) ||
        schoolHoliday(x.date) ||
        !x.parent ||
        x.reminded ||
        !booked(x) ||
        !staff(findUserById(x.teacher), x.classId)
      )
        continue;
      const left = startOf(x) - now;
      if (left > 0 && left <= 86400000) {
        x.reminded = true;
        message(x, [x.teacher, x.parent], 'Erinnerung an das Elterngespräch');
      }
    }
  }
  function access(req, res, next) {
    const group = classes(req.user).find((c) => c.id === req.params.classId);
    if (!group) return res.sendStatus(403);
    req.planClass = group;
    next();
  }
  router.get('/plan', requireAuth, (req, res) => {
    const u = req.user;
    // Nur innerhalb dieser Anfrage. Berechtigungen und Zuordnungen können sich
    // vor dem nächsten Abruf ändern, auch beim Wechsel des aktiven Kontos.
    const instructors = db.all('users').filter(teacher);
    const faculty = instructors.filter(t => t.role === 'vertretung');
    const people = new Map();
    const person = id => {
      if (!people.has(id)) people.set(id, findUserById(id));
      return people.get(id);
    };
    const now = Date.now();
    const freeByDate = new Map();
    const holiday = (date) => {
      if (!freeByDate.has(date)) freeByDate.set(date, schoolHoliday(date));
      return freeByDate.get(date);
    };
    const visible = classes(u);
    const byClass = new Map(visible.map(c => [c.id, []]));
    for (const entry of entries()) {
      byClass.get(entry.classId)?.push(entry);
    }
    const groups = visible.map((c) => {
      const manager = canManageClass(u, c.id);
      const teachers = manager
        ? instructors
            .filter((t) => staff(t, c.id))
            .map((t) => ({ id: t.id, name: t.name, sub: t.role === 'vertretung' }))
        : [];
      const items = [];
      for (const x of byClass.get(c.id) || []) {
        const owner = person(x.teacher);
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
          const cancelled = !!x.cancelled || holiday(x.date);
          const future = !cancelled && (manager || x.teacher === u.id || x.invited === u.id) && startOf(x) > now;
          items.push({
            ...item,
            subject: x.subject,
            cancelled,
            mayReport: x.teacher === u.id && !x.absentId && future,
            invitation: x.invited === u.id && future,
            requested:
              manager && u.role !== 'vertretung' && x.invited ? person(x.invited)?.name : undefined,
            vacant: manager && x.absentId === x.teacher,
            handover: manager && (u.role !== 'vertretung' || x.teacher === u.id) ? x.handover : undefined,
            series: !!x.series,
            alternatives:
              manager &&
              u.role !== 'vertretung' &&
              future
                ? substitutes(x, faculty).map((t) => ({ id: t.id, name: t.name }))
                : undefined,
            topic: x.topic,
            progress: manager && (u.role !== 'vertretung' || x.teacher === u.id) ? x.progress : undefined,
            editable: manager && (u.role !== 'vertretung' || x.teacher === u.id),
          });
        } else if (
          startOf(x) > now &&
          !holiday(x.date) &&
          staff(owner, c.id) &&
          (x.teacher === u.id || u.role === 'eltern')
        ) {
          const taken = !!booked(x),
            mine = taken && x.parent === u.id;
          items.push({
            ...item,
            taken,
            mine,
            child: taken && (mine || x.teacher === u.id) ? person(x.child)?.name : undefined,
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
        items: items.sort((a, b) => a.date === b.date
          ? a.start.localeCompare(b.start)
          : a.date.localeCompare(b.date)),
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
    const count = Number(req.body.weeks ?? 1);
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > 40 ||
      (count > 1 && (kind !== 'lesson' || date < todayKey()))
    )
      return res.status(400).json({ error: 'Bitte 1 bis 40 Wochen wählen.' });
    const slots = Number(req.body.slots ?? 1);
    const minute = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const format = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    const duration = minute(end) - minute(start);
    if (
      !Number.isInteger(slots) ||
      slots < 1 ||
      slots > 24 ||
      (slots > 1 && (kind !== 'meeting' || duration < 5 || minute(start) + duration * slots >= 1440))
    )
      return res
        .status(400)
        .json({
          error: 'Bitte 1 bis 24 Gesprächszeiten am selben Tag mit mindestens fünf Minuten je Block wählen.',
        });
    const series = count > 1 ? newId('series') : undefined;
    const batch = Array.from({ length: count * slots }, (_, i) => ({
      ...slot,
      date: addDays(date, kind === 'lesson' ? i * 7 : 0),
      start: format(minute(start) + i * (slots > 1 ? duration : 0)),
      end: format(minute(end) + i * (slots > 1 ? duration : 0)),
      id: newId('plan'),
      series,
      version: 1,
      ...(i ? { progress: '' } : {}),
    })).filter((x) => !schoolHoliday(x.date));
    if (!batch.length)
      return res.status(409).json({ error: 'An diesen Tagen sind Schulferien oder Feiertage eingetragen.' });
    for (const x of batch) {
      if (
        !eligible(owner, x) ||
        conflictFor(owner, x) ||
        entries().some(
          (y) =>
            !y.cancelled && overlap(x, y) && y.classId === id && y.kind === 'lesson' && kind === 'lesson',
        )
      )
        return res
          .status(409)
          .json({ error: 'Zeit belegt oder Einsatz nicht möglich am ' + x.date + '. Nichts gespeichert.' });
    }
    entries().push(...batch);
    db.commit();
    audit(u.id, 'plan.create', 'school_plan', batch[0].id, null, { kind, date, count });
    res.json({ id: batch[0].id, count: batch.length, skipped: count * slots - batch.length });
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
      if (!canManageClass(u, id)) return res.sendStatus(403);
      if (['invite', 'accept', 'decline', 'absent', 'handover'].includes(action)) {
        if (x.version !== version || off(x)) return conflict();
        if (action === 'handover') {
          if (u.role === 'vertretung' || !text(req.body.note, 800)) return res.sendStatus(403);
          x.handover = req.body.note.trim();
          x.handoverAuthor = u.id;
        } else {
          if (startOf(x) <= Date.now()) return conflict();
          if (action === 'absent') {
            if (u.id !== x.teacher || x.absentId === u.id) return res.sendStatus(403);
            const affected = entries().filter(
              (y) =>
                y.kind === 'lesson' &&
                y.teacher === u.id &&
                y.date === x.date &&
                !y.cancelled &&
                startOf(y) > Date.now(),
            );
            for (const y of affected) {
              y.absentId = u.id;
              if (y !== x) y.version++;
              message(
                y,
                db
                  .all('users')
                  .filter(
                    (t) =>
                      ['leitung', 'super_admin', 'klassenlehrer'].includes(t.role) &&
                      t.id !== u.id &&
                      activeAccount(t) &&
                      canManageClass(t, y.classId),
                  )
                  .map((t) => t.id),
                'Vertretung benötigt',
              );
            }
          } else if (action === 'invite') {
            if (u.role === 'vertretung') return res.sendStatus(403);
            const chosen = substitutes(x).find((t) => t.id === req.body.teacherId);
            if (!chosen || x.invited === chosen.id) return conflict();
            x.invited = chosen.id;
            x.requester = u.id;
            message(x, [chosen.id], 'Vertretung angefragt');
          } else {
            if (u.id !== x.invited || u.role !== 'vertretung') return res.sendStatus(403);
            if (action === 'accept') {
              if (!substitutes(x).some((t) => t.id === u.id)) return conflict();
              x.teacher = u.id;
              x.sub = true;
              announce(x, 'Vertretung eingeteilt');
            }
            if (canManageClass(findUserById(x.requester) || {}, id))
              message(
                x,
                [x.requester],
                action === 'accept' ? 'Vertretung angenommen' : 'Vertretung abgelehnt',
              );
            delete x.invited;
            delete x.requester;
          }
        }
        x.version++;
        audit(u.id, 'plan.' + action, 'school_plan', x.id, null, { date: x.date });
        return res.json({ ok: true });
      }
      if (!canManageClass(u, id) || (u.role === 'vertretung' && x.teacher !== u.id))
        return res.sendStatus(403);
      if (version !== x.version) return conflict();
      if (action === 'substitute' || action === 'cancelLesson') {
        if (u.role === 'vertretung') return res.sendStatus(403);
        if (off(x) || startOf(x) <= Date.now()) return conflict();
        if (action === 'cancelLesson') x.cancelled = true;
        else {
          const options = substitutes(x);
          const chosen = req.body.teacherId
            ? options.find((t) => t.id === req.body.teacherId)
            : options.length === 1
              ? options[0]
              : null;
          if (!chosen) return conflict();
          x.teacher = chosen.id;
          x.sub = true;
        }
        delete x.invited;
        delete x.requester;
        x.version++;
        db.commit();
        announce(x, x.cancelled ? 'Unterricht entfällt' : 'Vertretung eingeteilt');
        audit(u.id, 'plan.' + action, 'school_plan', x.id, null, { date: x.date });
        return res.json({ ok: true });
      }
      if (off(x) && action === 'record') return conflict();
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
          if (schoolHoliday(x.date)) return conflict();
          if (!family(u, id).some((s) => s.id === childId) || cannotAssess(owner, childId) || same(u, owner))
            return res.sendStatus(403);
          if (
            booked(x) ||
            entries().some(
              (y) =>
                y !== x &&
                !y.cancelled &&
                overlap(x, y) &&
                (same(u, findUserById(y.teacher)) ||
                  (booked(y) && (y.child === childId || same(u, findUserById(y.parent))))),
            )
          )
            return conflict();
          x.reminded = startOf(x) - Date.now() <= 86400000;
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
    if (['book', 'cancel'].includes(action))
      message(
        x,
        action === 'cancel' ? [x.teacher] : [x.teacher, u.id],
        action === 'book' ? 'Elterngespräch gebucht' : 'Elterngespräch abgesagt',
      );
    audit(u.id, 'plan.' + action, 'school_plan', x.id, null, { date: x.date });
    res.json({ ok: true });
  });
  return { events, tick };
}
