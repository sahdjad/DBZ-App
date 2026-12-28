// Nur lokal. Eigener Prozess ohne geerbte Datenbank-, Mail- und Push-Konfiguration.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

if (!process.send && process.argv[2] !== '--isolated') {
  const dir = mkdtempSync(join(tmpdir(), 'dbz-load-'));
  try {
    const p = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--isolated'], {
      cwd: dir,
      stdio: 'inherit',
      env: {
        HOME: dir,
        DBZ_DATA_DIR: dir,
        JWT_SECRET: randomUUID(),
        PUSH_DISABLED: '1',
        TZ: 'Europe/Berlin',
      },
    });
    process.exitCode = p.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  assert.equal(process.cwd(), process.env.DBZ_DATA_DIR);
  assert.ok(process.cwd().startsWith(join(tmpdir(), 'dbz-load-')));
  const { createApp } = await import('../server/app.js');
  const { db } = await import('../server/store.js');
  const { issueToken } = await import('../server/auth.js');
  const { DEFAULT_ORG } = await import('../server/content.js');
  db.insert('organizations', { ...DEFAULT_ORG });
  const users = Array.from({ length: 500 }, (_, i) => {
    const classId = 'k' + Math.floor(i / 20);
    if (i % 20 === 0)
      db.all('classes').push({
        id: classId,
        name: classId,
        active: true,
        weekday: 1,
        startTime: '10:00',
        endTime: '11:00',
      });
    const u = {
      id: 's' + i,
      name: 'Demo ' + i,
      role: 'schueler',
      status: 'active',
      classIds: [classId],
      createdAt: new Date().toISOString(),
    };
    db.all('users').push(u);
    let cookie;
    issueToken(
      {
        cookie: (k, v) => {
          cookie = k + '=' + v;
        },
      },
      u,
    );
    return { cookie, id: u.id };
  });
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    for (const n of [100, 250, 500]) {
      const start = performance.now();
      const results = await Promise.allSettled(
        users.slice(0, n).map(async ({ id, cookie }) => {
          const t = performance.now();
          const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/dashboard', {
            headers: { cookie },
            signal: AbortSignal.timeout(60000),
          });
          assert.equal(r.status, 200);
          assert.equal((await r.json()).user.id, id);
          return Math.round(performance.now() - t);
        }),
      );
      const times = results
        .filter((r) => r.status === 'fulfilled')
        .map((r) => r.value)
        .sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          n,
          errors: n - times.length,
          p50ms: times[Math.ceil(times.length * 0.5) - 1],
          p95ms: times[Math.ceil(times.length * 0.95) - 1],
          totalMs: Math.round(performance.now() - start),
        }),
      );
      if (times.length !== n) {
        console.error(results.find((r) => r.status === 'rejected').reason.message);
        process.exitCode = 1;
      }
    }
    const staff = Array.from({ length: 33 }, (_, i) => {
      const u = {
        id: 'staff' + i,
        name: 'Team ' + i,
        role: i < 30 ? 'klassenlehrer' : 'leitung',
        status: 'active',
        classIds: i < 30 ? ['k' + (i % 25)] : [],
        createdAt: new Date().toISOString(),
      };
      db.all('users').push(u);
      let cookie;
      issueToken(
        {
          cookie: (k, v) => {
            cookie = k + '=' + v;
          },
        },
        u,
      );
      return { id: u.id, cookie };
    });
    const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const code = 'SCH-' + randomUUID();
    db.all('school_days').push({
      id: 'day',
      date,
      code,
      startTime: '14:00',
      endTime: '17:00',
      lateAfterMinutes: 15,
    });
    for (const c of db.all('classes')) {
      db.all('sessions').push({
        id: c.id,
        classId: c.id,
        schoolDayId: 'day',
        date,
        status: 'active',
        scheduledStart: new Date(Date.now() - 16 * 60000).toISOString(),
        scheduledEnd: new Date(Date.now() + 3600000).toISOString(),
      });
    }
    const start = performance.now();
    const results = await Promise.all(
      [...users, ...staff, ...users.slice(0, 20)].map(async (u) => {
        const qr = u.id[0] === 's' && !u.id.startsWith('staff');
        const r = await fetch(
          'http://127.0.0.1:' + server.address().port + '/api/' + (qr ? 'checkin' : 'office'),
          {
            method: qr ? 'POST' : 'GET',
            headers: { cookie: u.cookie, 'content-type': 'application/json' },
            body: qr ? JSON.stringify({ token: code }) : undefined,
            signal: AbortSignal.timeout(90000),
          },
        );
        assert.equal(r.status, 200, u.id);
        const data = await r.json();
        if (qr) {
          assert.equal(data.status, 'late');
          assert.ok(data.minutesLate >= 16);
        } else assert.equal(data.classes.length, Number(u.id.slice(5)) >= 30 ? 25 : 1);
        return Math.round(performance.now() - start);
      }),
    );
    const rows = db.all('attendance');
    assert.equal(rows.length, 500);
    assert.equal(new Set(rows.map((r) => r.studentId)).size, 500);
    assert.ok(rows.every((r) => r.classId === 'k' + Math.floor(Number(r.studentId.slice(1)) / 20)));
    console.log(
      JSON.stringify({
        scans: 520,
        teachers: 30,
        directors: 3,
        unique: rows.length,
        p95ms: results.sort((a, b) => a - b)[525],
        totalMs: Math.round(performance.now() - start),
      }),
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
