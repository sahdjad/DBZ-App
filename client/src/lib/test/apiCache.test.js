// Kurzzeit-Speicher in lib/api.js: Daten dürfen nie über Personen- oder
// Rollengrenzen hinweg sichtbar werden, und nach jeder Änderung gibt es keinen
// veralteten Stand. Dazu der gemeinsame Kalender-Bereich (lib/calendarRange.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { api, peek, setCacheOwner } from '../api.js';
import { monthGrid, calendarUrl, dateKey } from '../calendarRange.js';

const calls = [];
let pending = null; // optional: Promise, auf die die nächste Antwort wartet
globalThis.fetch = async (url, opts) => {
  calls.push([opts?.method || 'GET', url]);
  if (pending) await pending;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => ({ url, n: calls.length }),
  };
};

beforeEach(() => { setCacheOwner(null); calls.length = 0; pending = null; });

test('nur für die angemeldete Person gespeichert; Wechsel leert alles', async () => {
  setCacheOwner('user_a');
  await api.get('/dashboard');
  assert.equal(peek('/dashboard').url, '/api/dashboard');
  setCacheOwner('user_b'); // anderes Konto oder andere Rolle (eigene ID)
  assert.equal(peek('/dashboard'), null);
  setCacheOwner('user_a'); // zurück: nichts vom vorherigen Besuch übrig
  assert.equal(peek('/dashboard'), null);
});

test('ohne Anmeldung und für /auth wird nichts gespeichert', async () => {
  await api.get('/dashboard');
  assert.equal(peek('/dashboard'), null);
  setCacheOwner('user_a');
  await api.get('/auth/me');
  assert.equal(peek('/auth/me'), null);
});

test('späte Antwort nach einem Kontowechsel wird verworfen', async () => {
  setCacheOwner('user_a');
  let release;
  pending = new Promise((r) => { release = r; });
  const req = api.get('/threads');
  setCacheOwner('user_b');
  release();
  await req;
  assert.equal(peek('/threads'), null);
});

test('jede Änderung leert den Speicher, reine Lese-Markierungen nicht', async () => {
  setCacheOwner('user_a');
  await api.get('/assignments');
  await api.post('/notifications/read-route', { route: '/aufgaben' });
  await api.post('/me/consent', { version: 1 });
  assert.ok(peek('/assignments'));
  await api.post('/assignments', { title: 'x' });
  assert.equal(peek('/assignments'), null);
});

test('Kalender: Monatsraster beginnt montags und umfasst 6 Wochen', () => {
  const r = monthGrid(new Date(2026, 9, 23));
  assert.equal(dateKey(r.from), '2026-09-28');
  assert.equal(dateKey(r.to), '2026-11-08');
  assert.equal(calendarUrl(r), '/calendar?from=2026-09-28&to=2026-11-08');
  // Monat, der an einem Montag beginnt
  assert.equal(dateKey(monthGrid(new Date(2026, 5, 15)).from), '2026-06-01');
});

test('Gleiche parallele Anfragen teilen einen Abruf, ein Kontowechsel trennt sie', async () => {
  setCacheOwner('a');
  let release;
  pending = new Promise(resolve => { release = resolve; });
  const a = api.get('/dashboard');
  const b = api.get('/dashboard');
  assert.equal(calls.length, 1);
  setCacheOwner('b');
  const c = api.get('/dashboard');
  assert.equal(calls.length, 2);
  release();
  await Promise.all([a,b,c]);
  await api.get('/dashboard');
  assert.equal(calls.length, 3);
});

test('Eine verspätete Antwort nach einer Änderung füllt den Cache nicht erneut', async () => {
  setCacheOwner('a');
  let release;
  pending = new Promise(resolve => { release = resolve; });
  const stale = api.get('/dashboard');
  pending = null;
  await api.post('/assignments', {title:'Neu'});
  release();
  await stale;
  assert.equal(peek('/dashboard'), null);
});

test('Sitzungsprüfung nutzt den parallelen Start und bricht bei Zeitüberschreitung ohne weitere Schleife ab',async()=>{
  globalThis.dbzStartup=Promise.resolve({ok:true,status:200,headers:{get:()=>'application/json'},json:async()=>({user:{id:'a'}})});
  assert.equal((await api.get('/auth/me')).user.id,'a');
  assert.equal(calls.length,0);
  globalThis.dbzStartup=Promise.resolve({status:504,timedOut:true});
  await assert.rejects(api.get('/auth/me'),err=>err.network===true);
  assert.equal(calls.length,0);
  await api.get('/auth/me');
  assert.equal(calls.length,1);
});
