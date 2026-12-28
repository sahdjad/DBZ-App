import { db, newId } from './store.js';
import { notifyBatch } from './domain.js';

export function mountQuiz(router, { requireAuth, canManageClass, activeStudentIn, visibleClasses }) {
  const games = () => db.all('quiz_games');
  const scope = (u, g) => visibleClasses(u).some((c) => c.id === g.classId && c.active !== false);
  const host = (u, g) => canManageClass(u, g.classId) && scope(u, g);
  const player = (u, g) =>
    (!g.roster || g.roster.includes(u.id)) && activeStudentIn(u, g.classId) && scope(u, g);
  const allowed = (u, g) => host(u, g) || player(u, g);
  const ended = (g) => g.closed || Date.now() >= g.deadline;
  const mine = (u, g) => g.players.find((p) => p.id === u.id);
  function view(u, g) {
    const manager = host(u, g),
      me = mine(u, g),
      live = g.mode === 'live';
    const index = live ? g.index : me?.answers.length || 0;
    const finished = ended(g) || index >= g.items.length;
    const q = g.items[index];
    const remaining =
      live && q ? Math.max(0, Math.ceil((g.start + g.seconds * 1000 - Date.now()) / 1000)) : null;
    const answer = me?.answers.find((a) => a.index === index);
    const board = g.players
      .filter((p) =>
        activeStudentIn(
          db.all('users').find((x) => x.id === p.id),
          g.classId,
        ),
      )
      .map((p) => ({
        name: manager ? db.all('users').find((x) => x.id === p.id).name : 'Team ' + p.number,
        mine: p === me,
        score: p.answers.filter((a) => a.correct).length,
        done: p.answers.length,
      }))
      .sort((a, b) => b.score - a.score);
    return {
      id: g.id,
      title: g.title,
      classId: g.classId,
      mode: g.mode,
      manager,
      deadline: g.deadline,
      index,
      count: g.items.length,
      finished,
      joined: !!me,
      remaining,
      answered: !!answer,
      players: board.length,
      received: board.filter((p) => p.done > index).length,
      question:
        !finished && q && (manager || me)
          ? { text: q.text, options: q.options, correct: manager || remaining === 0 ? q.correct : undefined }
          : null,
      board: manager || (live && finished) ? board : [],
      items: manager ? g.items : undefined,
      review:
        finished && me
          ? me.answers.map((a) => ({
              text: g.items[a.index].text,
              answer: g.items[a.index].options[a.choice],
              correct: a.correct,
              solution: g.items[a.index].options[g.items[a.index].correct],
            }))
          : undefined,
    };
  }
  router.get('/quiz', requireAuth, (req, res) => {
    res.json({
      games: games()
        .filter((g) => allowed(req.user, g))
        .map((g) => ({
          id: g.id,
          title: g.title,
          mode: g.mode,
          deadline: g.deadline,
          finished: !!ended(g),
          classId: g.classId,
        }))
        .reverse(),
    });
  });
  const clean = (s) => (typeof s === 'string' ? s.trim().slice(0, 250) : '');
  router.post('/quiz', requireAuth, (req, res) => {
    const { classId, title, items, mode, seconds, deadline } = req.body || {};
    if (!host(req.user, { classId })) return res.sendStatus(403);
    const until = mode === 'live' ? Date.now() + 4 * 3600000 : Date.parse(deadline);
    if (
      !['live', 'homework', 'practice'].includes(mode) ||
      !clean(title) ||
      !Array.isArray(items) ||
      !items.length ||
      items.length > 50 ||
      ![15, 30, 60, 90].includes(seconds) ||
      !(until > Date.now()) ||
      items.some(
        (q) =>
          !clean(q?.text) ||
          !Array.isArray(q.options) ||
          q.options.length < 2 ||
          q.options.length > 4 ||
          q.options.some((o) => !clean(o)) ||
          new Set(q.options.map(clean)).size !== q.options.length ||
          !Number.isInteger(q.correct) ||
          !q.options[q.correct],
      )
    )
      return res
        .status(400)
        .json({ error: 'Bitte Titel, Fragen, unterschiedliche Antworten, Lösung und Frist prüfen.' });
    const g = {
      id: newId('quiz'),
      owner: req.user.id,
      roster:
        mode === 'homework'
          ? db
              .all('users')
              .filter((s) => activeStudentIn(s, classId))
              .map((s) => s.id)
          : null,
      classId,
      title: clean(title),
      mode,
      deadline: until,
      seconds,
      index: mode === 'live' ? -1 : 0,
      players: [],
      items: items.map((q) => ({ text: clean(q.text), options: q.options.map(clean), correct: q.correct })),
    };
    db.insert('quiz_games', g);
    notifyBatch(
      db
        .all('users')
        .filter((u) => activeStudentIn(u, classId))
        .map((u) => ({
          userId: u.id,
          type: 'quiz',
          refId: g.id,
          title: mode === 'live' ? 'Live-Quiz' : mode === 'homework' ? 'Quiz als Hausaufgabe' : 'Zum Üben',
          body: g.title,
          deepLink: '/quiz',
          level: 'info',
        })),
    );
    res.json(view(req.user, g));
  });
  router.all('/quiz/:id', requireAuth, (req, res) => {
    const g = games().find((x) => x.id === req.params.id),
      u = req.user;
    if (!g || !allowed(u, g)) return res.sendStatus(403);
    if (req.method === 'GET') return res.json(view(u, g));
    if (req.method !== 'POST') return res.sendStatus(405);
    const { action, index, choice } = req.body || {};
    const stale = () => res.status(409).json({ error: 'Runde hat sich geändert. Bitte neu öffnen.' });
    if (ended(g)) return stale();
    const p = mine(u, g);
    if (host(u, g)) {
      if (index !== g.index) return stale();
      if (action === 'close') g.closed = true;
      else if (action === 'next' && g.mode === 'live') {
        g.index++;
        g.start = Date.now();
        if (g.index >= g.items.length) g.closed = true;
      } else return res.sendStatus(400);
    } else if (action === 'join') {
      if (!p) g.players.push({ id: u.id, number: g.players.length + 1, answers: [] });
    } else if (action === 'retry' && p && g.mode === 'practice' && p.answers.length === g.items.length) {
      p.answers = [];
    } else if (action === 'answer' && p) {
      const live = g.mode === 'live';
      if (
        index !== (live ? g.index : p.answers.length) ||
        !g.items[index] ||
        !Number.isInteger(choice) ||
        !g.items[index].options[choice] ||
        p.answers.some((a) => a.index === index) ||
        (live && Date.now() >= g.start + g.seconds * 1000)
      )
        return stale();
      p.answers.push({ index, choice, correct: g.items[index].correct === choice });
    } else return res.sendStatus(403);
    db.commit();
    res.json(view(u, g));
  });
}
