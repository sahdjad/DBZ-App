import {planner} from './planner.js';
import {attendanceKey} from './auth.js';
import { archiveStatus } from './archiveStatus.js';
import {learning} from './learning.js';
import {mountQuiz} from './quiz.js';
import {schoolOffice,reminderTimes} from './schoolOffice.js';
import { assignmentStatus, learningWeek, workFor, laterDue } from './learningWeek.js';
import { meaningfulContentWords, ABSENCE_REASON_MIN_WORDS } from './absence.js';
// REST-API der DBZ-App. Alle Routen hängen unter /api.
//
// Sicherheit: Jede sensible Route prüft serverseitig Rolle UND Scope
// (Klasse/Besitz). Siehe server/rbac.js und docs/SECURITY_PRIVACY.md.

import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'node:crypto';
import { db, newId, UPLOAD_DIR, isLiveDeployment, runInSandbox, inSandbox, resetSandbox, isSupabaseDegraded, lastPersistError } from './store.js';
import { seedDemoData } from './seed.js';
import { useSupabaseFiles, persistUpload, readFile, deleteFile, discardFile } from './files.js';
import { migrationStatus, startMigration } from './fileMigration.js';
import { useR2 } from './providers/r2.js';
import { hashPassword, verifyPassword, issueToken, clearToken, readToken, sessionValid } from './auth.js';
import {
  ROLES,
  ROLE_LABELS,
  ALL_ROLES,
  isAdmin,
  isClassManager,
  canManageClass as baseManage,
  canViewStudent as baseView,
  requireRole,
  CLASS_MANAGERS,
  TEACHING_ROLES,
  STUDENT_ROLES,
  canDecideForClass as baseDecide,
  canDeleteHistory,
} from './rbac.js';
import {
  attendanceStatusFor,
  issueQrToken,
  verifyQrToken,
  audit, auditEntry,
  notify,
  notifyBatch,
  markNotificationsRead,
  computeStanding,
  STANDING_WEIGHTS,
} from './domain.js';
import { SUBJECTS, findSubject, DEFAULT_ORG, DEFAULT_LEGAL, ABSENCE_REASONS, BEHAVIOR_CATEGORIES } from './content.js';
import { SURAHS, surahByN, ayahSpan } from './quran.js';
import { listSurahs, getSurah } from './providers/quranProvider.js';
import { getTafsir, listTafsirEditions } from './providers/tafsirProvider.js';
import { getTajweedSurah } from './providers/tajweedProvider.js';
import { getChapterAudio, CHAPTER_RECITERS } from './providers/chapterAudioProvider.js';
import { getAyahAudio, AYAH_RECITERS } from './providers/ayahAudioProvider.js';
import { legacyPage, surahStartPage } from './mushaf.js';
import { getPublicKeyB64, pushConfigured, hasSubscription, hasDeviceSubscription, saveSubscription, removeSubscription, pushToUser, saveApnsToken, removeApnsToken, apnsEnabled } from './webpush.js';
import { createLoginThrottle, createRateLimit } from './security.js';
import { backupNow, backupProblems, listBackups, loadBackup } from './backup.js';
import { ASR_FILES, ensureAsrFile } from './asr.js';
import { sendEmail, emailMode } from './providers/emailProvider.js';
import { isDeliverableEmail, verifyUnsubscribeToken, setDigestForEmail } from './emailDigest.js';

const loginThrottle = createLoginThrottle({ max: 8, windowMs: 10 * 60 * 1000 });
// Fehlversuche je Konto, unabhängig vom Absender (verteiltes Durchprobieren).
const accountThrottle = createLoginThrottle({ max: 25, windowMs: 15 * 60 * 1000 });
// Öffentliche Formulare: je Absender-Adresse großzügig (hinter manchen Netzen
// teilen sich viele Geräte eine Adresse), je Konto/E-Mail eng.
const MIN = 60 * 1000;
const limits = {
  registerIp: createRateLimit({ max: 10, windowMs: 60 * MIN }),
  forgotIp: createRateLimit({ max: 10, windowMs: 15 * MIN }),
  forgotEmail: createRateLimit({ max: 3, windowMs: 60 * MIN }),
  exportUser: createRateLimit({ max: 6, windowMs: 15 * MIN }),
  resetIp: createRateLimit({ max: 15, windowMs: 15 * MIN }),
  familyUser: createLoginThrottle({ max: 5, windowMs: 15 * MIN }),
};
const TOO_MANY = 'Zu viele Versuche. Bitte später erneut versuchen.';
// Nur für die Testsuite (viele Registrierungen von einer Adresse); in Produktion wirkungslos.
const LIMITS_OFF = process.env.DBZ_TEST_NO_LIMITS === '1' && process.env.NODE_ENV !== 'production';
function limited(res, limiter, key) {
  if (LIMITS_OFF || limiter.hit(key)) return false;
  res.set('Retry-After', String(limiter.retryAfter(key)));
  res.status(429).json({ error: TOO_MANY });
  return true;
}
// Neue Sitzungs-Version für alle Konten der Person -> alle bisherigen
// Anmeldungen (alle Geräte, alle Rollen) werden ungültig.
function revokeSessions(user) {
  const next = Math.max(...personAccounts(user).map((a) => a.sessionVersion || 0)) + 1;
  personAccounts(user).forEach((a) => { a.sessionVersion = next; });
  db.commit();
}
const sha256 = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// Neue Passwörter: mindestens 8 Zeichen (bestehende kürzere bleiben gültig).
const MIN_PASSWORD = 8;
const router = express.Router();

// --- Robustheit ---------------------------------------------------------------
// Express 4 fängt Fehler aus async-Routen nicht ab: ein abgelehntes Promise
// würde den ganzen Prozess beenden. Deshalb wird JEDER Handler dieses Routers
// so eingehängt, dass ein Fehler (synchron oder asynchron) beim zentralen
// Fehler-Handler in app.js landet.
const guarded = (fn) => {
  if (typeof fn !== 'function' || fn.length >= 4) return fn; // Fehler-Handler unverändert
  return function guardedHandler(req, res, next) {
    try {
      const out = fn.call(this, req, res, next);
      if (out && typeof out.then === 'function') out.then(undefined, next);
    } catch (err) {
      next(err);
    }
  };
};
for (const method of ['use', 'get', 'post', 'put', 'patch', 'delete']) {
  const orig = router[method].bind(router);
  router[method] = (...args) => orig(...args.map((a) => (Array.isArray(a) ? a.map(guarded) : guarded(a))));
}

// Eingaben an der Tür prüfen: Anmelde-, Konto- und Profilfelder sind überall
// in der API Text. Kommt stattdessen eine Zahl, Liste oder ein Objekt, wird die
// Anfrage abgelehnt, bevor ein Handler damit rechnet (z. B. `.trim()` aufruft).
// Bewusst nur diese Felder: andere Namen (code, text, body …) haben je nach
// Route verschiedene Formen; dort greift der Fehler-Handler (TypeError -> 400).
const TEXT_FIELDS = [
  'name', 'email', 'emailA', 'emailB', 'password', 'newPassword', 'currentPassword', 'oldPassword', 'token', 'phone',
  'firstName', 'lastName', 'birthDate', 'gender', 'street', 'houseNumber', 'zip', 'city', 'desiredLevel', 'siblings', 'notes',
];
const MAX_TEXT = 20000;
function badBody(body) {
  if (body === undefined || body === null) return false;
  if (typeof body !== 'object' || Array.isArray(body)) return true;
  for (const k of TEXT_FIELDS) {
    const v = body[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || v.length > MAX_TEXT) return true;
  }
  return false;
}
router.use((req, res, next) => {
  if (badBody(req.body)) return res.status(400).json({ error: 'Ungültige Eingabe' });
  next();
});

// --- Dateien gelöschter Einträge -------------------------------------------------
// Wird ein Eintrag gelöscht (Hausaufgabe samt Abgaben, Material …), kommen
// seine Dateien auf eine Löschliste und werden nach 30 Tagen endgültig
// entfernt (server/maintenance.js). So lange lässt sich eine Sicherung noch
// vollständig zurückholen; danach sind z. B. Aufnahmen von Kindern wirklich weg.
const FILE_NAME_RE = /^file_[0-9a-z]+_[0-9a-z]{1,8}(\.[A-Za-z0-9]{1,8})?$/;
const FILE_TRASH_DAYS = 30;
/** Alle Upload-Dateinamen, die irgendwo in einem Objekt stehen. */
function filenamesIn(value, out = new Set()) {
  if (typeof value === 'string') { if (FILE_NAME_RE.test(value)) out.add(value); }
  else if (Array.isArray(value)) value.forEach((v) => filenamesIn(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => filenamesIn(v, out));
  return out;
}
function trashFilesOf(...removed) {
  const names = [...filenamesIn(removed)];
  if (!names.length) return;
  if (inSandbox()) { names.forEach((n) => discardFile(n)); return; }
  const deleteAfter = new Date(Date.now() + FILE_TRASH_DAYS * 86400000).toISOString();
  const trash = db.all('file_trash');
  for (const filename of names) if (!trash.some((t) => t.filename === filename)) trash.push({ filename, deleteAfter });
}

// Vor jeder Massenlöschung: erst sichern. Schlägt die Sicherung fehl, wird
// NICHT gelöscht. Im Demo-Sandkasten gibt es nichts zu sichern.
const BACKUP_FAILED = 'Die Sicherung vor diesem Schritt ist fehlgeschlagen – es wurde nichts verändert. Bitte später erneut versuchen.';
async function safeguard(label) {
  if (inSandbox()) return true;
  const r = await backupNow('event', label);
  return r.ok || r.skipped === 'leer';
}

// Betriebsmodus: "production" = dieses Deployment bedient echte Nutzer
// (Supabase oder DBZ_LIVE=1), "demo" = lokale Entwicklung. Wird nur noch zur
// Diagnose angezeigt: Demo-Zugänge sind seit dem Demo-Sandkasten (siehe
// unten) überall gefahrlos, weil sie nie echte Daten berühren.
export const IS_PRODUCTION = isLiveDeployment;

// --- Demo-Sandkasten ----------------------------------------------------------
// Die festen Demo-Zugänge (Passwort: DEMO_PASSWORD, standardmäßig demo1234)
// melden sich NICHT an der echten Datenbank an, sondern an einem eigenen,
// flüchtigen Demo-Datenbestand im Arbeitsspeicher (server/store.js,
// runInSandbox). Dort ist alles wie in der echten App benutzbar, aber:
// - nichts wird gespeichert (nach Neustart/nächtlich wieder Ausgangszustand),
// - es gibt keinen Weg zu echten Konten, Klassen, Nachrichten oder Dateien,
// - echte Nutzer sehen die Demo-Konten nirgends.
// Existiert in der echten Datenbank ein echtes (nicht als Demo markiertes)
// Konto mit einer dieser E-Mail-Adressen, gilt weiterhin das echte Konto.
const DEMO_ACCOUNT_EMAILS = new Set(['admin@dbz.de', 'leitung@dbz.de', 'lehrer@dbz.de', 'sprecher@dbz.de', 'schueler@dbz.de', 'amina@dbz.de', 'eltern@dbz.de']);
let sandboxReady = null;
function ensureSandbox() {
  // Muss innerhalb von runInSandbox aufgerufen werden.
  if (db.all('organizations').length) return Promise.resolve();
  if (!sandboxReady) sandboxReady = seedDemoData().finally(() => { sandboxReady = null; });
  return sandboxReady;
}
// Täglich frischer Ausgangszustand für Vorführungen.
setInterval(() => resetSandbox(), 24 * 60 * 60 * 1000).unref?.();

// Jede Anfrage mit einem Demo-Token läuft komplett im Sandkasten.
router.use((req, res, next) => {
  const payload = readToken(req);
  if (!payload?.sb) return next();
  req.sandbox = true;
  runInSandbox(() => { ensureSandbox().then(() => next(), next); });
});

// Notmodus: Die Datenbank (Supabase) war beim Start nicht erreichbar. Der
// Server hat dann KEINE echten Daten im Speicher. Statt eine leere Schule zu
// zeigen und Eingaben anzunehmen, die später verloren wären, antworten alle
// echten Anfragen mit einer Wartungsmeldung, bis die Verbindung wieder steht
// (server/store.js versucht es selbst weiter). Der Demo-Sandkasten ist davon
// unabhängig und läuft normal.
const MAINTENANCE = 'Die App ist gerade nicht erreichbar (Wartung). Deine Daten sind sicher – bitte in einigen Minuten erneut versuchen.';
const OPEN_IN_MAINTENANCE = new Set(['/health', '/auth/login', '/auth/logout', '/auth/me', '/legal']);
router.use((req, res, next) => {
  if (!isSupabaseDegraded() || inSandbox() || OPEN_IN_MAINTENANCE.has(req.path)) return next();
  res.set('Retry-After', '60').status(503).json({ error: MAINTENANCE, maintenance: true });
});

// Öffentlicher Health-/Diagnose-Endpunkt: zeigt an, ob der Server läuft und
// welches Speicher-Backend aktiv ist ("supabase" = dauerhaft, "file" = lokal)
// UND ob Demo-Zugänge grundsätzlich erreichbar sind (mode). Enthält bewusst
// keine sensiblen Daten -- die Login-Seite blendet die Demo-Kacheln danach
// aus, das eigentliche Verbot erzwingt aber /auth/login serverseitig.
router.get('/health', (_req, res) => {
  res.json({ ok: true, schoolYear: schoolYearLabel(), storage: db.backend, layout: db.layout, mode: IS_PRODUCTION ? 'production' : 'demo', time: new Date().toISOString() });
});

// --- Datensatz-Helfer --------------------------------------------------------

const byId = (coll, id) => db.all(coll).find((x) => x.id === id) || null;
const findUserById = (id) => byId('users', id);
const findUserByEmail = (email) =>
  (email ? db.all('users').find((u) => u.email && u.email.toLowerCase() === String(email).trim().toLowerCase()) : null) || null;
const findClass = (id) => byId('classes', id);

// --- Stammklasse und Zusatzkurse -------------------------------------------------
// Jeder Schüler gehört zu genau EINER Stammklasse (Klasse 1–6, Online-Klasse …).
// Daneben gibt es Zusatzkurse (z. B. Umra-Kurs): freiwillig, beliebig viele.
// Was dort passiert (Anwesenheit, Hausaufgaben, Prüfungen …), ist im Kurs
// sichtbar, zählt aber NICHT in Bericht, Notenvorschlag und Quoten.
const CLASS_KINDS = ['regular', 'extra'];
const isExtraClass = (classId) => findClass(classId)?.kind === 'extra';
/** Zählt ein Eintrag dieser Klasse für Bericht und Note? (Ohne Klasse: ja.) */
const countsForGrade = (classId) => !classId || !isExtraClass(classId);
/** Die Stammklasse eines Schülers (erste Klasse, die kein Zusatzkurs ist). */
function homeClassId(user) {
  const ids = user?.classIds || [];
  return ids.find((id) => !isExtraClass(id)) ?? ids[0] ?? null;
}

// Für Schul-QR und Zeugnisse gilt ausschließlich die aktive Stammklasse.
function regularClassId(student) {
  return (student?.classIds || []).find(id => activeClass(id) && !isExtraClass(id)) ?? null;
}
function activeStudentIn(student, classId) {
  return activeAccount(student) && STUDENT_ROLES.includes(student.role) && (student.classIds || []).includes(classId);
}

// --- Schuljahr ---------------------------------------------------------------------
// Das Schuljahr läuft vom 1. September bis 31. August. Auswertungen (Quoten,
// Bericht, Notenvorschlag) gelten ohne andere Angabe für das LAUFENDE Schuljahr.
// Klassendaten aus früheren Schuljahren sehen nur Lehrkräfte und Leitung;
// Schüler und Eltern sehen sie nicht mehr. Was sich jemand selbst gespeichert
// hat (Lesezeichen, eigene Übungen, Nachrichten), bleibt davon unberührt.
// Es wird nichts gelöscht -- die Zuordnung ergibt sich aus dem Datum des Eintrags.
function schoolYearStart() {
  const [y, m] = todayIso().split('-').map(Number);
  return `${m >= 9 ? y : y - 1}-09-01`;
}
function schoolYearLabel() {
  const y = Number(schoolYearStart().slice(0, 4));
  return `${y}/${String(y + 1).slice(2)}`;
}
const yearWin = () => ({ from: schoolYearStart(), to: null });
const isLearner = (user) => STUDENT_ROLES.includes(user.role) || user.role === ROLES.ELTERN;
/** Für Schüler/Eltern: nur Einträge des laufenden Schuljahres (ohne Datum: bleibt). */
function thisYearFor(user, list, dateOf) {
  if (!isLearner(user)) return list;
  const from = schoolYearStart();
  return list.filter((x) => { const d = dateOf(x); return !d || inWindow(d, { from }); });
}

// --- Klassenverlauf ---------------------------------------------------------------
// Wann war ein Schüler in welcher Stammklasse? Jeder Wechsel (Aufstieg, Abstieg,
// Einstieg mitten im Jahr) wird mit Datum festgehalten. Einträge wie Anwesenheit
// oder Abgaben bleiben bei der Klasse, in der sie entstanden sind.
const ENROLL_REASONS = ['start', 'joined', 'promotion', 'demotion', 'transfer', 'left'];
function enrollmentsOf(student) {
  const list = db.all('enrollments').filter((e) => e.studentId === student.id);
  // Für Schüler aus der Zeit vor dem Verlauf: den heutigen Stand als Anfang eintragen.
  if (!list.length && STUDENT_ROLES.includes(student.role)) {
    const cid = homeClassId(student);
    if (cid && !isExtraClass(cid)) {
      const first = { id: newId('enr'), studentId: student.id, classId: cid, from: String(student.createdAt || new Date().toISOString()).slice(0, 10), to: null, reason: 'start', by: null };
      db.insert('enrollments', first);
      list.push(first);
    }
  }
  return list.sort((a, b) => String(a.from).localeCompare(String(b.from)));
}
/** Stammklasse setzen (oder mit null entfernen) und den Wechsel festhalten. Zusatzkurse bleiben. */
function setHomeClass(student, classId, { by = null, reason = 'transfer' } = {}) {
  const current = homeClassId(student);
  const currentRegular = current && !isExtraClass(current) ? current : null;
  if (currentRegular === (classId || null)) return false;
  const today = new Date().toISOString().slice(0, 10);
  const history = enrollmentsOf(student);
  history.filter((e) => !e.to).forEach((e) => { e.to = today; });
  const extras = (student.classIds || []).filter(isExtraClass);
  student.classIds = classId ? [classId, ...extras] : extras;
  if (classId) {
    db.insert('enrollments', {
      id: newId('enr'), studentId: student.id, classId, from: today, to: null,
      reason: ENROLL_REASONS.includes(reason) ? reason : 'transfer', by,
    });
  }
  // Klassensprecher ist man für eine bestimmte Klasse -- beim Wechsel endet das Amt.
  if (student.role === ROLES.KLASSENSPRECHER && currentRegular) student.role = ROLES.SCHUELER;
  return { from: currentRegular, to: classId || null };
}
const org = () => db.all('organizations')[0] || DEFAULT_ORG;
// Gewichte für den Notenvorschlag: nur bekannte, positive Werte übernehmen,
// sonst Standard. Normalisierung übernimmt die Engine (proportional).
const WEIGHT_KEYS = Object.keys(STANDING_WEIGHTS);
function gradeWeights() {
  const w = org().gradeWeights || {};
  const out = {};
  for (const k of WEIGHT_KEYS) out[k] = typeof w[k] === 'number' && w[k] >= 0 ? w[k] : STANDING_WEIGHTS[k];
  return out;
}

/** Öffentlich sichtbare Nutzerfelder (nie passwordHash oder Familien-Code). */
function publicUser(u) {
  if (!u) return null;
  // "probation" bewusst nie über den allgemeinen Nutzer-Mapper ausgeben – das
  // ist nur für die Klassenlehrkraft in der Klassenliste sichtbar (eigene,
  // gezielt gesetzte Felder dort, siehe /classes/:id/roster).
  // lastSeenAt ("zuletzt online") ebenfalls nie pauschal -- nur Mitarbeitende
  // bekommen es gezielt (Klassenliste, Verwaltung, Nachrichten).
  const { passwordHash, familyCode, probation, lastSeenAt, sessionVersion, passToken, calendarToken, ...rest } = u;
  return { ...rest, roleLabel: ROLE_LABELS[u.role] || u.role, ...(inSandbox() ? { demo: true } : {}) };
}

// --- Schülernummer und Schülerausweis ----------------------------------------
// Jede Schülerin / jeder Schüler bekommt einmalig eine feste Nummer
// „DBZ-<Jahr des Einstiegs>-<laufende Nummer>“. Die laufende Nummer wird nie
// wiederverwendet (Zähler in der Organisation). Ältere zuerst.
const STUDENT_NO_RE = /^DBZ-\d{4}-(\d{4,})$/;
function assignMissingStudentNumbers() {
  const users = db.all('users');
  const missing = users.filter((u) => STUDENT_ROLES.includes(u.role) && !u.studentNumber && u.status !== 'pending');
  if (!missing.length) return false;
  const o = db.all('organizations')[0];
  let seq = Math.max(o?.studentNumberSeq || 0, ...users.map((u) => Number(STUDENT_NO_RE.exec(u.studentNumber || '')?.[1] || 0)));
  missing.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
  for (const u of missing) {
    const since = enrollmentsOf(u)[0]?.from || String(u.createdAt || todayIso()).slice(0, 10);
    const [y, m] = since.split('-').map(Number);
    seq += 1;
    u.studentNumber = `DBZ-${m >= 9 ? y : y - 1}-${String(seq).padStart(4, '0')}`;
  }
  if (o) o.studentNumberSeq = seq;
  db.commit();
  return true;
}
const shortName = (name = '') => {
  const parts = String(name).trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
};

/** Minimaler Klassenlisten-Eintrag (docs/SECURITY_PRIVACY.md §8). */
function minimalStudent(u) {
  return { id: u.id, name: u.name, role: u.role };
}

/** Klassen, die der Nutzer sehen darf. */
// Rollen bestimmen die Zuständigkeit. Interessenkonflikte gelten für die ganze Person.
function ownClasses(user) {
  if (!user || user.role === ROLES.SUPER_ADMIN || !isClassManager(user)) return [];
  return personAccounts(user).filter(a => STUDENT_ROLES.includes(a.role) && a.status !== 'disabled').flatMap(a => a.classIds || []);
}
function canManageClass(user,id) { return baseManage(user,id) && !ownClasses(user).includes(id); }
function canDecideForClass(user,id) { return baseDecide(user,id) && !ownClasses(user).includes(id); }
function protectedStudent(actor,target) {
  return actor.role === ROLES.LEITUNG && !!target && personAccounts(target).some(a =>
    STUDENT_ROLES.includes(a.role) && a.classIds?.some(c=>ownClasses(actor).includes(c)));
}
function canViewStudent(actor,target) {
  return baseView(actor,target) && !protectedStudent(actor,target);
}
function assessmentExclusions(actor) {
  if (actor.role === ROLES.SUPER_ADMIN) return new Set();
  return new Set(personAccounts(actor).flatMap(a => [a.id, ...(a.childIds || [])]));
}
function cannotAssess(actor,id) {
  return assessmentExclusions(actor).has(id);
}
const independent = { error:'Hier muss eine unabhängige Lehrkraft entscheiden.' };
function adminOnlyTarget(actor,u) {
  return actor.role===ROLES.LEITUNG && !!u && (protectedStudent(actor,u) || personAccounts(u).some(isAdmin));
}
function checkScope(req,res) {
  const u=req.user, body=req.body || {}, id=req.params.id;
  if (!isClassManager(u) || u.role===ROLES.SUPER_ADMIN) return false;
  const own=ownClasses(u);
  const write=req.method!=='GET';
  const route=req.route?.path || '';
  const cls=route.startsWith('/classes/:id') || route.startsWith('/admin/classes/:id');
  const denied=()=>{res.status(403).json({error:'Für diesen Vorgang ist eine unabhängige Person zuständig.'});return true;};
  if (cls && own.includes(id)) return denied();
  if (route.startsWith('/admin/') && u.role===ROLES.LEITUNG) {
    if (write && (route.includes('/roles') || route==='/admin/link-accounts' || [ROLES.SUPER_ADMIN,ROLES.LEITUNG].includes(body.role))) return denied();
    if (route.startsWith('/admin/users/:id') && (write ? adminOnlyTarget(u,findUserById(id)) : protectedStudent(u,findUserById(id)))) return denied();
    if (write && [body.userId,req.params.userId,...(Array.isArray(body.ids)?body.ids:[])].some(x=>x && adminOnlyTarget(u,findUserById(x)))) return denied();
    if (write && Array.isArray(body.moves) && body.moves.some(m=>own.includes(m?.from)||own.includes(m?.to))) return denied();
  }
  if (write && [body.classId,...(Array.isArray(body.classIds)?body.classIds:[])].some(c=>own.includes(c))) return denied();
  if (write && body.studentId && cannotAssess(u,body.studentId) && !['/absence-requests'].includes(route)) return denied();
  return false;
}
function visibleClasses(user) {
  const classes = db.all('classes').filter(c=>!ownClasses(user).includes(c.id));
  // Demo-Admin/-Leitung sehen NICHT alle echten Klassen der Schule -- nur die
  // Demo-Klasse(n). Für andere Rollen ist der Zugriff ohnehin schon über
  // eigene classIds/childIds beschränkt (siehe unten), das betrifft nur den
  // sonst uneingeschränkten isAdmin-Zweig.
  if (isAdmin(user)) return user.isDemo ? classes.filter((c) => c.isDemo) : classes;
  if (CLASS_MANAGERS.includes(user.role))
    return classes.filter((c) => (user.classIds || []).includes(c.id));
  if (user.role === ROLES.ELTERN) {
    const childClassIds = new Set();
    (user.childIds || []).forEach((cid) => {
      const child = findUserById(cid);
      (child?.classIds || []).forEach((c) => childClassIds.add(c));
    });
    return classes.filter((c) => childClassIds.has(c.id));
  }
  // Schüler / Klassensprecher: eigene Klassen
  return classes.filter((c) => (user.classIds || []).includes(c.id));
}

// Heutiges Datum in Ortszeit der Schule (TZ, siehe tz.js) -- nicht UTC.
const localDateKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayKey = () => localDateKey();
const schoolDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });
const schoolTime = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });

/** Kombiniert ein Datum (YYYY-MM-DD) mit einer Uhrzeit (HH:MM) zu ISO. */
function combineDateTime(dateKey, time) {
  return new Date(`${dateKey}T${time || '00:00'}:00`).toISOString();
}

// Gemeinsamer Unterricht der ganzen Schule an einem Tag (von Leitung/Admin
// angelegt): an diesem Tag gelten für ALLE Klassen dieselben Zeiten und ein
// gemeinsamer QR-Code. Die Anwesenheit landet trotzdem in der Sitzung der
// jeweiligen Klasse (Statistik/Klassenliste bleiben stimmig).
const schoolDayOn = (date) => db.all('school_days').find((d) => d.date === date) || null;

// Verspätungsregeln einer Klasse (von der Lehrkraft einstellbar), sonst Schulstandard.
function classRules(klass) {
  const o = org();
  return {
    lateAfterMinutes: Number.isFinite(klass?.lateAfterMinutes) ? klass.lateAfterMinutes : (o.lateAfterMinutes ?? 5),
    unexcusedLateAfterMinutes: Number.isFinite(klass?.unexcusedLateAfterMinutes) ? klass.unexcusedLateAfterMinutes : null,
    checkinOpensBefore: Number.isFinite(klass?.checkinOpensBefore) ? klass.checkinOpensBefore : 15,
  };
}
// Regeln, die für eine konkrete Sitzung gelten (Schultag hat Vorrang).
function sessionRules(session) {
  const klass = findClass(session.classId);
  const base = classRules(klass);
  const sd = session.schoolDayId ? byId('school_days', session.schoolDayId) : null;
  if (sd && Number.isFinite(sd.lateAfterMinutes)) base.lateAfterMinutes = sd.lateAfterMinutes;
  return base;
}

/** Findet oder erstellt die heutige Sitzung einer Klasse. */
function ensureTodaySession(klass) {
  const date = todayKey();
  const sd = schoolDayOn(date);
  let s = db.all('sessions').find((x) => x.classId === klass.id && x.date === date);
  if (s && sd && s.schoolDayId !== sd.id && s.status === 'scheduled') {
    // Schultag wurde nachträglich angelegt -> Zeiten der noch nicht begonnenen Sitzung übernehmen.
    s.schoolDayId = sd.id;
    s.checkinOpenUntil = null;
    s.scheduledStart = combineDateTime(date, sd.startTime);
    s.scheduledEnd = combineDateTime(date, sd.endTime);
    db.commit();
  }
  if (!s) {
    s = {
      id: newId('sess'),
      classId: klass.id,
      subjectId: null,
      date,
      schoolDayId: sd?.id || null,
      scheduledStart: combineDateTime(date, sd ? sd.startTime : klass.startTime),
      scheduledEnd: combineDateTime(date, sd ? sd.endTime : klass.endTime),
      status: 'scheduled', // scheduled | active | ended
      qr: null,
      startedAt: null,
      endedAt: null,
      createdAt: new Date().toISOString(),
    };
    db.insert('sessions', s);
  }
  return s;
}

/** Fester Check-in-Code der Klasse für den aufhängbaren Tür-QR (stabil, einmalig erzeugt). */
function ensureClassCheckinCode(klass) {
  if (!klass.checkinCode) {
    klass.checkinCode = 'TUR-' + crypto.randomBytes(6).toString('base64url');
    db.commit();
  }
  return klass.checkinCode;
}

/**
 * Ist der Tür-Check-in gerade möglich? Öffnet automatisch rund um die
 * Unterrichtszeit (ohne dass die Lehrkraft anwesend sein muss). Die Lehrkraft
 * kann das Fenster per Fernöffnung setzen/verlängern. Rückgabe { open, reason }.
 */
// Rückgabe { open, reason, code }. `code` unterscheidet, WARUM geschlossen ist:
//   'too_early'  -> vor dem Fenster: Check-in ablehnen (nicht zu früh einchecken)
//   'wrong_day'  -> heute kein Unterrichtstag: ablehnen
// Nach Unterrichtsende ist ein neuer Scan erst nach expliziter Öffnung möglich.
function schoolHoliday(date){
  const day=new Date(date+'T00:00:00');
  return db.all('events').some(e=>e.scope==='school' && e.status==='approved' && e.category==='holiday' && e.allDay && expandEvent(e,day,day).length);
}
// Eine Absage betrifft den Tages-Check-in nur, wenn der reguläre Block
// vollständig abgedeckt ist oder es an dem Tag keinen Regelunterricht gibt.
function noClass(s){
  if(schoolHoliday(s.date))return true;
  const slots=db.all('school_plan').filter(x=>x.kind==='lesson'&&x.classId===s.classId&&x.date===s.date);
  if(!slots.length||slots.some(x=>!x.cancelled))return false;
  const c=findClass(s.classId), shared=schoolDayOn(s.date);
  if(!shared&&c?.weekday!==new Date(s.date+'T12:00:00').getDay())return true;
  const block=shared||c;
  let cursor=block?.startTime;
  if(!cursor||!block.endTime)return false;
  for(const x of slots.sort((a,b)=>a.start.localeCompare(b.start)))if(x.start<=cursor&&x.end>cursor)cursor=x.end;
  return cursor>=block.endTime;
}
function doorCheckinOpen(session) {
  if(session&&noClass(session))return {open:false,code:'cancelled',reason:'Unterricht entfällt.'};
  const now = Date.now();
  if (!session) return { open: false, reason: 'Heute ist kein Unterricht geplant.', code: 'no_session' };
  if (session.date !== todayKey() || !activeClass(session.classId)) return { open: false, code: 'wrong_day' };
  if (session.status === 'ended') return { open: false, reason: 'Der Unterricht ist bereits beendet.', code: 'ended' };
  if (session.autoFinish && now >= Date.parse(session.scheduledEnd) && !(now < Date.parse(session.checkinOpenUntil))) return {open:false,code:'ended',reason:'Unterricht beendet.'};
  if (session.status === 'active' || now < Date.parse(session.checkinOpenUntil)) return { open: true };
  // Automatisch nur am Unterrichtstag der Klasse bzw. am gemeinsamen Schultag
  // (sonst nur manuell/aktiv geöffnet).
  const klass = findClass(session.classId);
  if (!session.schoolDayId && klass && typeof klass.weekday === 'number' && klass.weekday !== new Date().getDay())
    return { open: false, reason: 'Heute ist kein Unterrichtstag dieser Klasse.', code: 'wrong_day' };
  const start = new Date(session.scheduledStart).getTime();
  const end = new Date(session.scheduledEnd || session.scheduledStart).getTime();
  const EARLY_MS = sessionRules(session).checkinOpensBefore * 60000;

  if (now < start - EARLY_MS) return { open: false, reason: 'Check-in öffnet automatisch kurz vor Unterrichtsbeginn.', code: 'too_early' };
  if (now < end) return { open: true };
  return { open: false, reason: 'Das Check-in-Fenster ist geschlossen.', code: 'window_over' };
}

// --- Auth-Middleware ---------------------------------------------------------

// Vertretungslehrer: unterrichten und betreuen die Klasse (Anwesenheit,
// Hausaufgaben, Korrektur, Hifz, Nachrichten), ändern aber nichts Dauerhaftes
// an ihr -- Klassenliste, Einstellungen, Regeln, Rollen, Einladungen sowie die
// endgültige Freigabe von Berichten und Strafen bleiben der Klassenleitung.
const SUBSTITUTE_DENIED = 'Das ist der Klassenleitung vorbehalten – als Vertretung nicht möglich.';
function noSubstitute(req, res, next) {
  if (req.user?.role === ROLES.VERTRETUNG) return res.status(403).json({ error: SUBSTITUTE_DENIED });
  next();
}
// Vertretung mit Enddatum: danach bleibt nur noch das eigene Konto erreichbar
// (Rolle wechseln, abmelden, Benachrichtigungen lesen).
const localDay = new Intl.DateTimeFormat('sv-SE',{timeZone: process.env.SCHOOL_TZ || 'Europe/Berlin'});
const todayIso = () => localDay.format(new Date());
const substituteExpired = (u) => u.role === ROLES.VERTRETUNG && Boolean(u.validUntil) && u.validUntil < todayIso();
const OPEN_WHEN_EXPIRED = /^\/(me(\/|$)|auth\/|notifications|push\/|org$|legal$)/;

function requireAuth(req, res, next) {
  const payload = readToken(req);
  if (!payload) return res.status(401).json({ error: 'Nicht angemeldet' });
  // Doppelter Boden: ein Demo-Token gilt ausschließlich im Sandkasten -- nie
  // gegen die echte Datenbank (Demo- und echte Konten könnten dieselbe
  // interne ID haben, z. B. "user_admin").
  if (Boolean(payload.sb) !== inSandbox()) return res.status(401).json({ error: 'Sitzung ungültig' });
  const user = findUserById(payload.id);
  if (!user || !sessionValid(payload, user)) return res.status(401).json({ error: 'Sitzung ungültig' });
  if (user.status === 'disabled' || (user.roleOf && findUserById(user.roleOf)?.status === 'disabled'))
    return res.status(403).json({ error: 'Konto ist deaktiviert' });
  if (substituteExpired(user) && !OPEN_WHEN_EXPIRED.test(req.path))
    return res.status(403).json({ error: `Deine Vertretung ist am ${user.validUntil.split('-').reverse().join('.')} abgelaufen. Bitte wende dich an die Leitung.`, expired: true });
  req.user = user;
  if (checkScope(req,res)) return;
  if (!inSandbox()) {
    const readArea = { '/dashboard': recent.dashboard, '/review-queue': recent.review,
      '/assignments': recent.homework, '/notifications': recent.notifications };
    const area = req.method === 'GET' ? readArea[req.path] : req.method !== 'POST' ? null
      : /^[/]assignments[/][^/]+[/]submit$/.test(req.path) ? recent.homework
      : /^[/]submissions[/][^/]+[/]review$/.test(req.path) ? recent.review
      : /^[/]threads(?:[/][^/]+[/]messages)?$|^[/]broadcasts$/.test(req.path) ? recent.messages
      : /^[/]sessions[/][^/]+[/]attendance$/.test(req.path) ? recent.attendance : null;
    if (area) {
      const start = performance.now();
      res.once('finish', () => {
        area.push({ status: res.statusCode, ms: Math.round(performance.now() - start) });
        if (area.length > 200) area.shift();
      });
    }
  }
  touchLastSeen(user);
  next();
}

// "Zuletzt online": höchstens alle 2 Minuten fortschreiben (Speicher-Schreiblast
// gering halten). Sichtbar nur für Mitarbeitende, nie für Schüler/Eltern.
const LAST_SEEN_EVERY_MS = 2 * 60000;
function touchLastSeen(user) {
  const now = Date.now();
  if (user.lastSeenAt && now - new Date(user.lastSeenAt).getTime() < LAST_SEEN_EVERY_MS) return;
  db.touchPresence(user, new Date(now).toISOString());
}

// Demo-Konten (isDemo=true, gesetzt über /admin/reactivate-demo-accounts) sind
// Vorführ-Zugänge für Besichtigungen. Sie dürfen die App normal benutzen
// (Check-in, Aufgaben, Nachrichten ... innerhalb ihrer eigenen Demo-Klasse),
// aber nie ein echtes (nicht als Demo markiertes) Konto oder eine echte Klasse
// bearbeiten/löschen -- sonst könnte ein Besichtigungs-Zugang echte Daten der
// Schule verändern oder ausspähen. Wird direkt vor der jeweiligen Mutation
// aufgerufen, mit dem betroffenen Datensatz (oder null, wenn er neu entsteht).
function blockDemoOnRealTarget(req, res, target) {
  if (req.user.isDemo && target && !target.isDemo) {
    res.status(403).json({ error: 'Demo-Konten dürfen nur Demo-Daten bearbeiten, keine echten Konten/Klassen' });
    return true;
  }
  return false;
}

// --- Datei-Uploads (Audio / PDF / Bild) --------------------------------------

const ALLOWED_MIME = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/aac',
  'audio/wav',
  'audio/webm',
  'audio/ogg',
  'audio/amr',
  'audio/3gpp',
  'audio/x-caf',
  'audio/flac',
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

// Sprachnachrichten/Sprachmemos kommen je nach Handy/App mit sehr
// unterschiedlichen oder gar keinen Dateitypen an (WhatsApp .opus,
// iPhone-Sprachmemos .m4a, Android-Rekorder .amr/.3gp …). Deshalb Typ
// vereinheitlichen und bei fehlendem/allgemeinem Typ über die Endung erkennen.
const EXT_MIME = {
  '.m4a': 'audio/mp4', '.mp4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.aac': 'audio/aac',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.amr': 'audio/amr', '.3gp': 'audio/3gpp',
  '.3gpp': 'audio/3gpp', '.caf': 'audio/x-caf', '.webm': 'audio/webm', '.weba': 'audio/webm', '.flac': 'audio/flac',
  '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
};
const MIME_ALIAS = {
  'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/vnd.wave': 'audio/wav', 'audio/opus': 'audio/ogg',
  'audio/x-aac': 'audio/aac', 'audio/x-mp3': 'audio/mpeg', 'audio/mpeg3': 'audio/mpeg', 'audio/x-mpeg': 'audio/mpeg',
  'audio/x-flac': 'audio/flac', 'audio/amr-wb': 'audio/amr', 'audio/x-amr': 'audio/amr', 'image/jpg': 'image/jpeg',
};
function normalizeMime(file) {
  const raw = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
  const m = MIME_ALIAS[raw] || raw;
  const byExt = EXT_MIME[path.extname(file.originalname || '').toLowerCase()];
  // Reine Audio-Endung, aber als Video/Container gemeldet (z. B. .m4a als video/mp4, .3gp als video/3gpp).
  if (byExt?.startsWith('audio/') && (m.startsWith('video/') || !ALLOWED_MIME.has(m))) return byExt;
  return ALLOWED_MIME.has(m) ? m : byExt || m;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => cb(null, `${newId('file')}${path.extname(file.originalname)}`),
});
const rawUpload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB (Audio-Kostenkontrolle, COST_STRATEGY.md)
  fileFilter: (_req, file, cb) => {
    file.mimetype = normalizeMime(file);
    if (ALLOWED_MIME.has(file.mimetype)) cb(null, true);
    else cb(Object.assign(new Error('Dateityp nicht erlaubt (nur Audio, PDF, Bild)'), { status: 400 }));
  },
});
// multer liest den Upload über Stream-Ereignisse; dabei kann der
// Sandkasten-Kontext (AsyncLocalStorage) verloren gehen. Deshalb nach dem
// Upload ausdrücklich wieder in den Sandkasten wechseln -- sonst könnte eine
// Demo-Anfrage mit Datei in die ECHTE Datenbank schreiben.
const uploadedOf = (req) => [
  ...(req.file ? [req.file] : []),
  ...(Array.isArray(req.files) ? req.files : Object.values(req.files || {}).flat()),
];
// Nach dem Empfang: (1) Dateien SOFORT dauerhaft ablegen -- schlägt das fehl,
// endet die Anfrage mit einer klaren Meldung, bevor irgendetwas gespeichert
// wird. (2) Lehnt die Route die Anfrage danach ab (Frist vorbei, kein Zugriff,
// Eingabefehler), werden die gerade hochgeladenen Dateien wieder entfernt --
// es bleibt nichts liegen, worauf kein Eintrag zeigt.
async function afterUpload(req, res, next, err) {
  const files = uploadedOf(req);
  const discard = () => files.forEach((f) => discardFile(f.filename));
  if (err) { discard(); return next(err); }
  if (!files.length) return next();
  res.on('finish', () => { if (res.statusCode >= 400) discard(); });
  try {
    await Promise.all(files.map((f) => persistUpload(f)));
  } catch (e) {
    return next(e);
  }
  next();
}
const keepSandbox = (mw) => (req, res, next) => mw(req, res, (err) => (req.sandbox ? runInSandbox(() => afterUpload(req, res, next, err)) : afterUpload(req, res, next, err)));
const upload = {
  single: (...a) => keepSandbox(rawUpload.single(...a)),
  array: (...a) => keepSandbox(rawUpload.array(...a)),
  fields: (...a) => keepSandbox(rawUpload.fields(...a)),
  any: (...a) => keepSandbox(rawUpload.any(...a)),
  none: (...a) => keepSandbox(rawUpload.none(...a)),
};

// =============================================================================
// Auth
// =============================================================================

router.post('/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  const normEmail = String(email || '').trim().toLowerCase();
  const key = `${normEmail}|${req.ip}`;
  const failed = () => { loginThrottle.fail(key); accountThrottle.fail(normEmail); };
  if (loginThrottle.blocked(key) || accountThrottle.blocked(normEmail))
    return res.status(429).json({ error: 'Zu viele Fehlversuche. Bitte in einigen Minuten erneut versuchen.' });

  const realUser = findUserByEmail(email);
  if (DEMO_ACCOUNT_EMAILS.has(normEmail) && (!realUser || realUser.isDemo)) {
    // Demo-Zugang -> Anmeldung im abgeschotteten Sandkasten.
    return runInSandbox(async () => {
      await ensureSandbox();
      const demoUser = findUserByEmail(normEmail);
      if (!demoUser || !(await verifyPassword(password || '', demoUser.passwordHash))) {
        failed();
        return res.status(401).json({ error: 'E-Mail oder Passwort ist falsch' });
      }
      loginThrottle.succeed(key);
      issueToken(res, demoUser, { sb: true });
      res.json({ user: publicUser(demoUser) });
    });
  }
  if (isSupabaseDegraded()) return res.set('Retry-After', '60').status(503).json({ error: MAINTENANCE, maintenance: true });
  const user = realUser;
  if (!user || !(await verifyPassword(password || '', user.passwordHash))) {
    failed();
    return res.status(401).json({ error: 'E-Mail oder Passwort ist falsch' });
  }
  if (user.status === 'pending')
    return res.status(403).json({ error: 'Konto wartet auf Freigabe durch die DBZ-Leitung' });
  if (user.status === 'disabled')
    return res.status(403).json({ error: 'Konto ist deaktiviert' });
  loginThrottle.succeed(key);
  accountThrottle.succeed(normEmail);
  // Mehrere Rollen: dort weitermachen, wo die Person zuletzt war.
  const last = user.lastActiveAccountId && (user.linkedAccountIds || []).includes(user.lastActiveAccountId)
    ? findUserById(user.lastActiveAccountId) : null;
  const active = activeAccount(last) ? last : user;
  issueToken(res, active, { sb: inSandbox() });
  res.json({ user: publicUser(active) });
});

router.post('/auth/logout', (_req, res) => {
  clearToken(res);
  res.json({ ok: true });
});

// „Auf allen Geräten abmelden": macht jede bestehende Anmeldung der Person
// ungültig (z. B. Handy verloren). Dieses Gerät bleibt angemeldet.
// Digitaler Schülerausweis (eigenes Schüler-Konto).
router.get('/me/pass', requireAuth, (req, res) => {
  const u = req.user;
  if (!STUDENT_ROLES.includes(u.role)) return res.status(403).json({ error: 'Den Ausweis gibt es für Schülerinnen und Schüler' });
  assignMissingStudentNumbers();
  if (!u.passToken) { u.passToken = crypto.randomBytes(18).toString('base64url'); db.commit(); }
  const start = schoolYearStart();
  const y = Number(start.slice(0, 4));
  res.json({
    name: u.name, studentNumber: u.studentNumber, className: findClass(homeClassId(u))?.name || null,
    orgName: org().name, schoolYear: `${y}/${String(y + 1).slice(2)}`, validUntil: `${y + 1}-08-31`, token: u.passToken,
  });
});
// Öffentliche Prüfung eines Ausweises (QR-Code): nur gültig/ungültig, Kurzname,
// Nummer und Schuljahr -- keine weiteren Daten.
router.get('/pass/:token', (req, res) => {
  const t = String(req.params.token || '');
  const u = t.length >= 20 ? db.all('users').find((x) => x.passToken === t) : null;
  if (!u) return res.status(404).json({ valid: false });
  const y = Number(schoolYearStart().slice(0, 4));
  res.json({
    valid: u.status === 'active' && STUDENT_ROLES.includes(u.role),
    name: shortName(u.name), studentNumber: u.studentNumber || null, orgName: org().name, schoolYear: `${y}/${String(y + 1).slice(2)}`,
  });
});
router.post('/me/logout-everywhere', requireAuth, (req, res) => {
  revokeSessions(req.user);
  issueToken(res, req.user, { sb: inSandbox() });
  audit(req.user.id, 'user.logout_everywhere', 'user', req.user.id);
  res.json({ ok: true });
});

router.get('/auth/me', (req, res) => {
  const payload = readToken(req);
  if (!payload || Boolean(payload.sb) !== inSandbox()) return res.json({ user: null });
  const me = findUserById(payload.id);
  if (!sessionValid(payload, me)) return res.json({ user: null });
  res.json({ user: publicUser(me) });
});

router.patch('/me', requireAuth, (req, res) => {
  const { name, lang } = req.body || {};
  // Sprache gilt für die ganze Person (alle Rollenkonten) – für Push-Nachrichten.
  if (['de', 'en', 'fr'].includes(lang)) {
    personAccounts(req.user).forEach((a) => { a.lang = lang; });
    db.commit();
  }
  if (name && name.trim()) {
    req.user.name = name.trim();
    // Rollenkonten derselben Person tragen denselben Namen.
    personAccounts(req.user).forEach((a) => { if (a.id === req.user.id || !a.email || !req.user.email) a.name = name.trim(); });
    db.commit();
  }
  res.json({ user: publicUser(req.user) });
});

// Tägliche E-Mail-Zusammenfassung: Stand und Schalter im Konto.
// Gilt für alle Konten mit derselben Adresse (eine Person, eine E-Mail).
router.get('/me/email-digest', requireAuth, (req, res) => {
  res.json({ service: emailMode() === 'http', deliverable: isDeliverableEmail(req.user.email), on: req.user.emailDigest !== false });
});
router.post('/me/email-digest', requireAuth, (req, res) => {
  if (inSandbox()) return res.json({ service: false, deliverable: false, on: req.body?.on !== false });
  const on = req.body?.on !== false;
  if (req.user.email) setDigestForEmail(req.user.email, on);
  else { req.user.emailDigest = on; db.commit(); }
  res.json({ service: emailMode() === 'http', deliverable: isDeliverableEmail(req.user.email), on });
});

// Abmeldelink aus der E-Mail (ohne Anmeldung). GET zeigt nur eine Bestätigung
// mit Knopf (E-Mail-Programme rufen Links teils automatisch ab); POST meldet ab
// -- auch als „Ein-Klick-Abmeldung“ (List-Unsubscribe-Post) der Postfächer.
const unsubPage = (title, body, form = '') => `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;background:#F7F6F2;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1B2B26">
<div style="max-width:420px;margin:48px auto;padding:24px;background:#fff;border-radius:16px;border:1px solid #E6E3DA">
<h1 style="font-size:20px;margin:0 0 12px">${title}</h1><p style="margin:0 0 16px">${body}</p>${form}</div></body></html>`;
router.get('/email/abmelden', (req, res) => {
  const email = verifyUnsubscribeToken(req.query.t);
  res.setHeader('Cache-Control', 'no-store');
  if (!email) return res.status(400).type('html').send(unsubPage('Link ungültig', 'Bitte melde dich in der App an und schalte die E-Mails unter Konto → Benachrichtigungen aus.'));
  const t = encodeURIComponent(String(req.query.t));
  res.type('html').send(unsubPage('E-Mails abbestellen?', 'Du bekommst dann keine tägliche Zusammenfassung mehr. „Passwort vergessen“-E-Mails kommen weiterhin an.',
    `<form method="post" action="/api/email/abmelden?t=${t}"><button style="background:#07382E;color:#fff;border:0;padding:12px 20px;border-radius:999px;font-size:16px;font-weight:600">Abbestellen</button></form>`));
});
router.post('/email/abmelden', (req, res) => {
  const email = verifyUnsubscribeToken(req.query.t);
  res.setHeader('Cache-Control', 'no-store');
  if (!email) return res.status(400).type('html').send(unsubPage('Link ungültig', 'Bitte melde dich in der App an und schalte die E-Mails unter Konto → Benachrichtigungen aus.'));
  setDigestForEmail(email, false);
  res.type('html').send(unsubPage('Abbestellt', 'Du bekommst keine tägliche Zusammenfassung mehr. Wieder einschalten kannst du sie in der App unter Konto → Benachrichtigungen.'));
});

// App-Guide: merken, welche Einführung (je Rolle + Version) schon gesehen wurde,
// damit sie nicht auf jedem Gerät erneut startet.
router.post('/me/guide', requireAuth, (req, res) => {
  const version = Number(req.body?.version) || 1;
  req.user.guideSeen = { ...(req.user.guideSeen || {}), [req.user.role]: version };
  db.commit();
  res.json({ user: publicUser(req.user) });
});

// Eine Einwilligung für alles (Datenschutz, Mikrofon, Kamera, Benachrichtigungen)
// -- gilt für alle Rollen der Person.
router.post('/me/consent', requireAuth, (req, res) => {
  const at = new Date().toISOString();
  const version = Number(req.body?.version) || 1;
  personAccounts(req.user).forEach((a) => { a.consentAt = at; a.consentVersion = version; });
  db.commit();
  audit(req.user.id, 'user.consent', 'user', req.user.id, null, { version });
  res.json({ user: publicUser(req.user) });
});

// Bewusst auf die aktive Rolle beschränkt. Keine fremden Personen, Inhalte
// von Nachrichten, Lehrkraftnotizen, Zugriffsschlüssel oder Dateilinks.
router.post('/me/export', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const user = req.user;
  if (limited(res, limits.exportUser, user.id)) return;
  const login = user.email ? user : personAccounts(user).find(a => a.email);
  if (!login?.passwordHash || !(await verifyPassword(req.body?.password, login.passwordHash)))
    return res.status(400).json({ error: 'Aktuelles Passwort ist falsch' });
  const { name, email, role, studentNumber, createdAt } = user;
  const dates = new Map(db.all('sessions').map(s => [s.id, s.date]));
  const titles = new Map(db.all('assignments').map(a => [a.id, a.title]));
  const own = table => db.all(table).filter(row => row.studentId === user.id);
  res.json({
    exportedAt: new Date().toISOString(),
    account: { name, email, role, studentNumber, createdAt },
    schoolPlan: db.all('school_plan').filter(x=>[x.teacher,x.parent,x.child].includes(user.id))
      .map(({date,start,end,kind,subject})=>({date,start,end,kind,subject})),
    learningGoals:own('learning_goals').map(({target,step,due,done})=>({target,step,due,done})),
    releasedReports:own('student_reports').filter(r=>r.status==='released').map(({periodName,grades,teacherComment})=>({periodName,grades,teacherComment})),
    attendance: own('attendance').map(a => ({ date: dates.get(a.sessionId), status: a.status, minutesLate: a.minutesLate })),
    submissions: own('submissions').map(s => ({ title: titles.get(s.assignmentId), status: s.status, submittedAt: s.submittedAt })),
    practice: db.all('recitation_sessions').filter(r => r.userId === user.id)
      .map(r => cleanRecitationSession(r)).filter(Boolean),
  });
});

router.patch('/me/password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  // Rollenkonten haben kein eigenes Passwort -> gilt für das Anmelde-Konto der Person.
  const target = req.user.email ? req.user : (personAccounts(req.user).find((a) => a.email) || req.user);
  if (!target.passwordHash || !(await verifyPassword(currentPassword || '', target.passwordHash)))
    return res.status(400).json({ error: 'Aktuelles Passwort ist falsch' });
  if (!newPassword || newPassword.length < MIN_PASSWORD)
    return res.status(400).json({ error: `Das neue Passwort muss mindestens ${MIN_PASSWORD} Zeichen lang sein` });
  target.passwordHash = await hashPassword(newPassword);
  // Alle anderen Geräte abmelden; dieses Gerät bekommt ein frisches Token.
  revokeSessions(target);
  issueToken(res, req.user, { sb: inSandbox() });
  audit(req.user.id, 'user.password_change', 'user', target.id);
  res.json({ ok: true });
});

// Eigenes Konto endgültig löschen (DSGVO / App-Store-Pflicht). Bestätigung per
// Passwort. Gelöscht werden Anmeldung, Kontaktdaten, Rollenkonten, Push-Geräte
// und die selbst hochgeladenen Abgabe-Dateien (Audios/Fotos). Schulische
// Einträge (Anwesenheit, Bewertungen) bleiben für die Schule erhalten.
router.delete('/me', requireAuth, async (req, res) => {
  if (req.user.isDemo || inSandbox()) return res.status(400).json({ error: 'Im Demo-Modus kann kein Konto gelöscht werden' });
  const target = req.user.email ? req.user : (personAccounts(req.user).find((a) => a.email) || req.user);
  if (!target.passwordHash || !(await verifyPassword(req.body?.password || '', target.passwordHash)))
    return res.status(400).json({ error: 'Passwort ist falsch' });
  const ids = new Set([target.id, ...db.all('users').filter((u) => u.roleOf === target.id && !u.email).map((u) => u.id)]);
  if ([...ids].some((id) => isLastSuperAdmin(findUserById(id))))
    return res.status(400).json({ error: 'Der letzte System-Administrator kann sein Konto nicht löschen' });

  const classIds = new Set([...ids].flatMap((id) => findUserById(id)?.classIds || []));
  const files = [];
  db.all('submissions').filter((s) => ids.has(s.studentId)).forEach((s) => {
    (s.files || []).forEach((f) => { if (!f.deleted) { files.push(f.filename); f.deleted = true; } });
  });
  const subs = db.all('push_subscriptions');
  for (let i = subs.length - 1; i >= 0; i--) if (ids.has(subs[i].userId)) subs.splice(i, 1);
  hardDeleteUser(target);
  db.commit();
  audit(target.id, 'user.self_delete', 'user', target.id, { name: target.name, email: target.email, role: target.role }, null);
  db.all('users')
    .filter((u) => u.status !== 'disabled' && [...classIds].some((c) => canManageClass(u, c)) && !isAdmin(u))
    .forEach((u) => notify(u.id, { type: 'user_self_deleted', level: 'info', title: 'Konto gelöscht', body: `${target.name} hat das eigene Konto gelöscht.`, deepLink: '/klassenliste' }));
  clearToken(res);
  res.json({ ok: true });
  // Dateien im Hintergrund entfernen (Supabase + lokale Kopie).
  for (const fn of files) {
    if (!fn) continue;
    deleteFile(fn);
    fs.promises.unlink(path.join(UPLOAD_DIR, fn)).catch(() => {});
  }
});

// =============================================================================
// Einladungen & Selbst-Registrierung (öffentlich, ohne Login)
// =============================================================================

const hashInviteToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const findInviteByToken = (token) => db.all('invites').find((i) => i.tokenHash === hashInviteToken(token || ''));

function validateInvite(inv) {
  if (!inv) return { ok: false, reason: 'ungültig' };
  if (inv.revoked) return { ok: false, reason: 'widerrufen' };
  if (new Date(inv.expiresAt).getTime() < Date.now()) return { ok: false, reason: 'abgelaufen' };
  if (inv.usedCount >= inv.maxUses) return { ok: false, reason: 'aufgebraucht' };
  return { ok: true };
}

function inviteView(inv) {
  const now = Date.now();
  let status = 'aktiv';
  if (inv.revoked) status = 'widerrufen';
  else if (new Date(inv.expiresAt).getTime() < now) status = 'abgelaufen';
  else if (inv.usedCount >= inv.maxUses) status = 'aufgebraucht';
  return {
    id: inv.id,
    role: inv.intendedRole,
    roleLabel: ROLE_LABELS[inv.intendedRole] || inv.intendedRole,
    classId: inv.classId || null,
    className: inv.classId ? findClass(inv.classId)?.name : null,
    childName: inv.childId ? findUserById(inv.childId)?.name : null,
    expiresAt: inv.expiresAt,
    maxUses: inv.maxUses,
    usedCount: inv.usedCount,
    status,
    createdAt: inv.createdAt,
  };
}

// Einladung prüfen (öffentlich) – zeigt Rolle/Klasse für die Registrierungsseite.
router.get('/invite/:token', (req, res) => {
  const inv = findInviteByToken(req.params.token);
  const v = validateInvite(inv);
  if (!v.ok) return res.status(400).json({ valid: false, reason: v.reason, error: `Diese Einladung ist ${v.reason}. Bitte fordere einen neuen Link an.` });
  res.json({
    valid: true,
    role: inv.intendedRole,
    roleLabel: ROLE_LABELS[inv.intendedRole] || inv.intendedRole,
    className: inv.classId ? findClass(inv.classId)?.name : null,
    orgName: org().name,
  });
});

// Bis zu 2 Erziehungsberechtigte (z. B. Mutter + Vater), jede/r mit Name,
// beliebig vielen Telefonnummern (max. 5) und E-Mail.
function normalizeGuardians(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 2).map((g) => ({
    name: String(g?.name || '').trim(),
    phones: (Array.isArray(g?.phones) ? g.phones : []).map((p) => String(p || '').trim()).filter(Boolean).slice(0, 5),
    email: String(g?.email || '').trim(),
  })).filter((g) => g.name || g.phones.length || g.email);
}

// Anmeldedaten für das Sekretariat (Person, Adresse, Erziehungsberechtigte,
// Sonstiges). Für Schüler/Klassensprecher verpflichtend (Spec: „alle wichtigen
// Kontaktdaten"), für andere Rollen optional, aber wenn angegeben genauso
// gespeichert. Erziehungsberechtigte sind nur bei Selbstzahlern optional.
function buildProfile(body, required) {
  const selfPayer = Boolean(body.selfPayer);
  const guardians = normalizeGuardians(body.guardians);
  const p = {
    firstName: (body.firstName || '').trim(),
    lastName: (body.lastName || '').trim(),
    birthDate: (body.birthDate || '').trim(),
    gender: (body.gender || '').trim(),
    street: (body.street || '').trim(),
    houseNumber: (body.houseNumber || '').trim(),
    zip: (body.zip || '').trim(),
    city: (body.city || '').trim(),
    phone: (body.phone || '').trim(),
    desiredLevel: (body.desiredLevel || '').trim(),
    guardians,
    siblings: (body.siblings || '').trim(),
    notes: (body.notes || '').trim(),
    selfPayer,
  };
  if (required) {
    const base = ['firstName', 'lastName', 'birthDate', 'gender', 'street', 'houseNumber', 'zip', 'city', 'phone'];
    const missing = base.filter((k) => !p[k]);
    const guardianOk = selfPayer || (guardians[0]?.name && guardians[0]?.phones.length > 0 && guardians[0]?.email);
    if (missing.length || !guardianOk) return { error: 'Bitte alle Pflichtfelder vollständig angeben (Person, Adresse' + (selfPayer ? '' : ', mind. 1 Erziehungsberechtigte/r mit Name, Telefon und E-Mail') + ')' };
  }
  return { profile: p };
}
const PROFILE_REQUIRED_ROLES = [ROLES.SCHUELER, ROLES.KLASSENSPRECHER];

// Einwilligung der Erziehungsberechtigten: bei Schülerinnen und Schülern unter
// 16 Jahren (Art. 8 DSGVO) muss sie bei der Anmeldung bestätigt werden; für
// ältere Konten kann die Leitung sie nachtragen (z. B. Papierformular).
const CONSENT_AGE = 16;
function ageOf(birthDate, on = todayIso()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(birthDate || ''))) return null;
  const [y, m, d] = birthDate.split('-').map(Number);
  const [ty, tm, td] = on.split('-').map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}
const isMinor = (u) => { const a = ageOf(u?.profile?.birthDate); return a !== null && a < CONSENT_AGE; };
const guardianConsentMissing = (u) => STUDENT_ROLES.includes(u.role) && isMinor(u) && !u.guardianConsentAt;
function guardianConsentFields(body, profile, role) {
  if (!STUDENT_ROLES.includes(role)) return {};
  const a = ageOf(profile?.birthDate);
  if (a === null || a >= CONSENT_AGE) return {};
  if (body?.guardianConsent !== true) return { error: `Bei Schülerinnen und Schülern unter ${CONSENT_AGE} Jahren muss ein Erziehungsberechtigter zustimmen.` };
  return { fields: { guardianConsentAt: new Date().toISOString(), guardianConsentBy: profile.guardians?.[0]?.name || null, guardianConsentVia: 'registration' } };
}

// Selbst-Registrierung per Einladung (öffentlich). Klasse steht schon fest
// (aus der Einladung) -> Konto ist sofort aktiv.
router.post('/auth/register', async (req, res) => {
  const { token, name, email, password } = req.body || {};
  const inv = findInviteByToken(token || '');
  const v = validateInvite(inv);
  if (!v.ok) return res.status(400).json({ error: `Einladung ${v.reason}. Bitte neuen Einladungslink anfordern.` });
  if (!name || !name.trim() || !email || !email.trim() || !password)
    return res.status(400).json({ error: 'Name, E-Mail und Passwort sind erforderlich' });
  if (password.length < MIN_PASSWORD) return res.status(400).json({ error: `Das Passwort muss mindestens ${MIN_PASSWORD} Zeichen lang sein` });
  if (findUserByEmail(email)) return res.status(409).json({ error: 'Diese E-Mail ist bereits registriert' });
  const pr = buildProfile(req.body || {}, PROFILE_REQUIRED_ROLES.includes(inv.intendedRole));
  if (pr.error) return res.status(400).json({ error: pr.error });
  const gc = guardianConsentFields(req.body, pr.profile, inv.intendedRole);
  if (gc.error) return res.status(400).json({ error: gc.error });

  const user = {
    id: newId('user'),
    name: name.trim(),
    email: email.trim(),
    passwordHash: await hashPassword(password),
    role: inv.intendedRole,
    ...(inv.intendedRole === ROLES.VERTRETUNG ? { validUntil: todayIso() } : {}),
    classIds: inv.classId ? [inv.classId] : [],
    childIds: inv.childId ? [inv.childId] : [],
    profile: pr.profile,
    ...(gc.fields || {}),
    status: 'active',
    ...(req.body?.consent === true ? { consentAt: new Date().toISOString(), consentVersion: 1 } : {}),
    createdAt: new Date().toISOString(),
  };
  if (findUserByEmail(email) || !validateInvite(inv).ok) return res.status(409).json({error:'Anmeldung bereits verarbeitet.'});
  db.insert('users', user);
  inv.usedCount += 1;
  db.commit();
  audit(user.id, 'user.register', 'user', user.id, null, { via: 'invite', role: inv.intendedRole });
  issueToken(res, user, { sb: inSandbox() });
  res.json({ user: publicUser(user) });
});

// Offene Selbst-Registrierung OHNE Einladung/Klasse (öffentlich). Für neue
// Schüler, die noch keiner Klasse zugeteilt sind (z. B. vor Probeunterricht).
// Konto bleibt "pending", bis Leitung/Admin eine Klasse zuweist -> kein Login
// möglich, bevor das passiert ist (siehe /auth/login).
router.post('/auth/register-open', async (req, res) => {
  if (limited(res, limits.registerIp, req.ip)) return;
  const { name, email, password } = req.body || {};
  if (!name || !name.trim() || !email || !email.trim() || !password)
    return res.status(400).json({ error: 'Name, E-Mail und Passwort sind erforderlich' });
  if (password.length < MIN_PASSWORD) return res.status(400).json({ error: `Das Passwort muss mindestens ${MIN_PASSWORD} Zeichen lang sein` });
  if (findUserByEmail(email)) return res.status(409).json({ error: 'Diese E-Mail ist bereits registriert' });
  const pr = buildProfile(req.body || {}, true);
  if (pr.error) return res.status(400).json({ error: pr.error });
  const gc = guardianConsentFields(req.body, pr.profile, ROLES.SCHUELER);
  if (gc.error) return res.status(400).json({ error: gc.error });

  const user = {
    id: newId('user'),
    name: name.trim(),
    email: email.trim(),
    passwordHash: await hashPassword(password),
    role: ROLES.SCHUELER,
    classIds: [],
    childIds: [],
    profile: pr.profile,
    ...(gc.fields || {}),
    status: 'pending',
    ...(req.body?.consent === true ? { consentAt: new Date().toISOString(), consentVersion: 1 } : {}),
    createdAt: new Date().toISOString(),
  };
  if (findUserByEmail(email)) return res.status(409).json({error:'Anmeldung bereits vorhanden.'});
  db.insert('users', user);
  audit(user.id, 'user.register_open', 'user', user.id, null, { via: 'open' });
  leitungIds().forEach((id) => notify(id, {
    type: 'approval', level: 'action', title: 'Neue Anmeldung',
    body: `${user.name} hat sich angemeldet und wartet auf eine Klassenzuweisung.`, deepLink: '/admin', refId: user.id, groupId: user.id,
  }));
  // Kein Login-Token: Konto ist "pending", erst nach Klassenzuweisung nutzbar.
  res.json({ ok: true });
});

// Passwort vergessen: erzeugt Reset-Token und versendet Link (Provider).
// Bei fehlendem Versanddienst bleibt die Antwort unabhängig vom Konto gleich.
router.post('/auth/forgot-password', async (req, res) => {
  const { email } = req.body || {};
  if (limited(res, limits.forgotIp, req.ip)) return;
  // Je Adresse höchstens 3 Links pro Stunde -- danach still nichts mehr tun
  // (gleiche Antwort, damit nicht erkennbar ist, ob es das Konto gibt).
  const user = (LIMITS_OFF || limits.forgotEmail.hit(String(email || '').trim().toLowerCase())) ? findUserByEmail(email || '') : null;
  // Feste Adresse der App: APP_URL, sonst die von Render gesetzte öffentliche
  // Adresse. Die Adresszeile der Anfrage nur als letzter Ausweg (lokale Entwicklung).
  const appUrl = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  let devLink;
  const localTest = !isLiveDeployment && process.env.NODE_ENV !== 'production' && process.env.NODE_TEST_CONTEXT && process.env.EXPOSE_RESET_LINK === '1';
  if ((localTest || emailMode() === 'http') && user && user.status !== 'disabled') {
    const token = crypto.randomBytes(24).toString('base64url');
    db.insert('password_resets', {
      id: newId('pr'),
      tokenHash: sha256(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(), // 1 Stunde
      used: false,
      createdAt: new Date().toISOString(),
    });
    const link = `${appUrl}/#/passwort-neu?token=${token}`;
    await sendEmail({
      to: user.email,
      subject: 'DBZ – Passwort zurücksetzen',
      text: `As-salāmu ʿalaykum,\n\nsetze dein DBZ-Passwort über diesen Link zurück (1 Stunde gültig):\n${link}\n\nFalls du das nicht warst, ignoriere diese E-Mail.`,
    });
    if (localTest) devLink = link;
  }
  res.json({ ok: true, ...(devLink ? { devLink } : {}) });
});

router.get('/auth/reset/:token', (req, res) => {
  const pr = db.all('password_resets').find((p) => p.tokenHash === sha256(req.params.token));
  if (!pr || pr.used || new Date(pr.expiresAt).getTime() < Date.now())
    return res.status(400).json({ valid: false });
  res.json({ valid: true });
});

router.post('/auth/reset-password', async (req, res) => {
  if (limited(res, limits.resetIp, req.ip)) return;
  const { token, newPassword } = req.body || {};
  const pr = db.all('password_resets').find((p) => p.tokenHash === sha256(token || ''));
  if (!pr || pr.used || new Date(pr.expiresAt).getTime() < Date.now())
    return res.status(400).json({ error: 'Link ungültig oder abgelaufen. Bitte neu anfordern.' });
  if (!newPassword || newPassword.length < MIN_PASSWORD)
    return res.status(400).json({ error: `Das neue Passwort muss mindestens ${MIN_PASSWORD} Zeichen lang sein` });
  const user = findUserById(pr.userId);
  if (!user) return res.status(400).json({ error: 'Konto nicht gefunden' });
  user.passwordHash = await hashPassword(newPassword);
  pr.used = true;
  revokeSessions(user); // wer das alte Passwort kannte, ist damit abgemeldet
  audit(user.id, 'user.password_reset', 'user', user.id, null, { via: 'self-service' });
  res.json({ ok: true });
});

// =============================================================================
// Organisation (Social Links, Einstellungen)
// =============================================================================

// Impressum/Datenschutz: öffentlich (ohne Anmeldung) lesbar.
const LEGAL_KEYS = Object.keys(DEFAULT_LEGAL);
const legalInfo = () => ({ ...DEFAULT_LEGAL, ...(org().legal || {}) });
// fileStore: welcher Dateispeicher aktiv ist -> Dienstleister-Liste in der Datenschutzerklärung.
router.get('/legal', (_req, res) => res.json({ legal: legalInfo(), fileStore: useR2() ? 'r2' : 'supabase' }));

router.get('/org', requireAuth, (_req, res) => {
  const o = org();
  res.json({
    org: {
      name: o.name,
      shortName: o.shortName,
      primaryColor: o.primaryColor,
      socialLinks: o.socialLinks,
      lateAfterMinutes: o.lateAfterMinutes,
      checkinAutoClose: o.checkinAutoClose || '16:00',
      audioRetentionDays: o.audioRetentionDays ?? 0,
      gradeWeights: gradeWeights(),
      penaltyDueDays: o.penaltyDueDays ?? 7,
      penaltySurchargePages: o.penaltySurchargePages ?? 0,
      penaltySurchargeMoney: o.penaltySurchargeMoney ?? 0,
      leitungNeedsApproval: o.leitungNeedsApproval === true,
    },
  });
});

router.patch('/org', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const o = db.all('organizations')[0];
  if (!o) return res.status(404).json({ error: 'Organisation nicht gefunden' });
  const before = JSON.parse(JSON.stringify(o));
  const { socialLinks, lateAfterMinutes, name, audioRetentionDays, gradeWeights: gw, checkinAutoClose } = req.body || {};
  if (socialLinks && typeof socialLinks === 'object') o.socialLinks = { ...o.socialLinks, ...socialLinks };
  if (Number.isFinite(lateAfterMinutes)) o.lateAfterMinutes = Math.max(0, Math.min(60, lateAfterMinutes));
  if (typeof checkinAutoClose === 'string' && /^\d{1,2}:\d{2}$/.test(checkinAutoClose)) o.checkinAutoClose = checkinAutoClose;
  if (Number.isFinite(audioRetentionDays)) o.audioRetentionDays = Math.max(0, Math.min(3650, audioRetentionDays));
  // Impressum-Angaben: nur der Administrator.
  if (req.body?.legal && typeof req.body.legal === 'object') {
    if (req.user.role !== ROLES.SUPER_ADMIN) return res.status(403).json({ error: 'Nur der System-Administrator kann das ändern' });
    const next = { ...legalInfo() };
    for (const k of LEGAL_KEYS) {
      const v = req.body.legal[k];
      if (v === undefined) continue;
      if (typeof v !== 'string' || v.length > 200) return res.status(400).json({ error: 'Ungültige Angabe' });
      next[k] = v.trim();
    }
    if (next.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) return res.status(400).json({ error: 'Ungültige E-Mail-Adresse' });
    o.legal = next;
  }
  // Bestätigungspflicht für die Leitung: nur der Administrator schaltet sie.
  if (typeof req.body?.leitungNeedsApproval === 'boolean') {
    if (req.user.role !== ROLES.SUPER_ADMIN) return res.status(403).json({ error: 'Nur der System-Administrator kann das ändern' });
    o.leitungNeedsApproval = req.body.leitungNeedsApproval;
  }
  if (name && name.trim()) o.name = name.trim();
  const { penaltyDueDays, penaltySurchargePages, penaltySurchargeMoney } = req.body || {};
  if (Number.isFinite(penaltyDueDays)) o.penaltyDueDays = Math.max(0, Math.min(365, penaltyDueDays));
  if (Number.isFinite(penaltySurchargePages)) o.penaltySurchargePages = Math.max(0, Math.min(1000, penaltySurchargePages));
  if (Number.isFinite(penaltySurchargeMoney)) o.penaltySurchargeMoney = Math.max(0, Math.min(1000, penaltySurchargeMoney));
  if (gw && typeof gw === 'object') {
    const next = { ...gradeWeights() };
    for (const k of WEIGHT_KEYS) if (typeof gw[k] === 'number' && gw[k] >= 0 && gw[k] <= 1) next[k] = Math.round(gw[k] * 100) / 100;
    if (WEIGHT_KEYS.some((k) => next[k] > 0)) o.gradeWeights = next; // mind. ein Gewicht > 0
  }
  db.commit();
  audit(req.user.id, 'org.update', 'organization', o.id, before, o);
  res.json({ ok: true });
});

// =============================================================================
// Klassen
// =============================================================================

function classView(c, user) {
  return {
    id: c.id,
    name: c.name,
    type: c.type,
    active: c.active !== false,
    kind: c.kind === 'extra' ? 'extra' : 'regular',
    language: c.language,
    weekday: c.weekday,
    startTime: c.startTime,
    endTime: c.endTime,
    studentCount: db.all('users').filter((u) => STUDENT_ROLES.includes(u.role) && u.status !== 'disabled' && (u.classIds || []).includes(c.id)).length,
    ...(canManageClass(user, c.id) ? { rules: classRules(c), canEdit: true,reportVersion:c.reportVersion,reportSubjects:c.reportSubjects } : {}),
  };
}
router.get('/classes', requireAuth, (req, res) => {
  const classes = visibleClasses(req.user)
    .map((c) => classView(c, req.user))
    .sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
  res.json({ classes });
});

router.get('/classes/:id/students', requireAuth, (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  const students = db
    .all('users')
    .filter(u => activeStudentIn(u, klass.id));
  // Verwalter sehen Details, andere Klassenmitglieder nur eine minimale Liste.
  if (canManageClass(req.user, klass.id)) {
    return res.json({ students: students.map(publicUser) });
  }
  const isMember = (req.user.classIds || []).includes(klass.id);
  if (!isMember) return res.status(403).json({ error: 'Kein Zugriff auf diese Klasse' });
  res.json({ students: students.map(minimalStudent) });
});

// Klassensprecher ernennen/zurückstufen. Anders als der allgemeine Rollenwechsel
// (nur Admin/Leitung) darf das der Klassenlehrer/die Vertretung direkt für
// Schüler der EIGENEN Klasse machen – braucht keine Admin-Bestätigung, weil
// Klassensprecher fachlich ein Schüler mit Zusatzrechten bleibt, kein
// Rollenwechsel mit neuen Systemrechten.
router.post('/students/:id/klassensprecher', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const target = findUserById(req.params.id);
  if (!target || !STUDENT_ROLES.includes(target.role)) return res.status(404).json({ error: 'Schüler nicht gefunden' });
  if (!(target.classIds || []).some((c) => canManageClass(req.user, c)))
    return res.status(403).json({ error: 'Kein Zugriff' });

  const promote = Boolean(req.body?.promote);
  const before = target.role;
  target.role = promote ? ROLES.KLASSENSPRECHER : ROLES.SCHUELER;
  db.commit();
  audit(req.user.id, 'user.klassensprecher_toggle', 'user', target.id, { role: before }, { role: target.role });
  notify(target.id, {
    type: 'approval', level: 'info',
    title: promote ? 'Du bist jetzt Klassensprecher(in)' : 'Klassensprecher-Rolle entfernt',
    body: promote ? 'Deine Lehrkraft hat dich zum Klassensprecher/zur Klassensprecherin ernannt.' : 'Du bist jetzt wieder regulär als Schüler eingetragen.',
    deepLink: '/dashboard',
  });
  res.json({ user: publicUser(target) });
});

// =============================================================================
// Unterrichtssitzungen & Anwesenheit
// =============================================================================

// Heutige Sitzung(en) für den Nutzer.
router.get('/sessions/today', requireAuth, (req, res) => {
  const classes = visibleClasses(req.user).filter(c => c.active !== false);
  const managed = classes.filter((c) => canManageClass(req.user, c.id));
  // Für Verwalter: Sitzung sicher anlegen; für Schüler nur vorhandene zeigen.
  const source = managed.length ? managed : classes;
  const sessions = source.map((c) => {
    const s = canManageClass(req.user, c.id)
      ? ensureTodaySession(c)
      : db.all('sessions').find((x) => x.classId === c.id && x.date === todayKey());
    if (!s) return null;
    return sessionView(s, c, req.user);
  }).filter(Boolean);
  res.json({ sessions });
});

function sessionView(s, klass, user) {
  const view = {
    id: s.id,
    classId: s.classId,
    className: klass?.name,
    date: s.date,
    scheduledStart: s.scheduledStart,
    scheduledEnd: s.scheduledEnd,
    status: s.status,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    cancelled:noClass(s),
    hasActiveQr:!noClass(s)&&
      s.status === 'active' && s.date === todayKey() && !!s.qr && !s.qr.revoked && new Date(s.qr.expiresAt).getTime() > Date.now(),
    checkinOpenUntil: s.status !== 'ended' && s.date === todayKey() && Date.parse(s.checkinOpenUntil) > Date.now() ? s.checkinOpenUntil : null,
    doorOpen: doorCheckinOpen(s).open,
    lateFrom:new Date(Date.parse(s.scheduledStart)+(sessionRules(s).lateAfterMinutes+1)*60000).toJSON(),
  };
  // eigener Anwesenheitsstatus des Schülers
  if (user && STUDENT_ROLES.includes(user.role)) {
    const rec = db.all('attendance').find((a) => a.sessionId === s.id && a.studentId === user.id);
    view.myAttendance = rec ? { status: rec.status, minutesLate: rec.minutesLate } : null;
  }
  return view;
}

// Vergangene Tage bleiben für Korrekturen zugänglich, nie für Live-Codes.
function liveSession(req, res, next) {
  const s = byId('sessions', req.params.id);
  if (!s) return res.status(404).json({ error: 'Sitzung nicht gefunden' });
  if (!canManageClass(req.user, s.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  if (s.date !== todayKey() || !activeClass(s.classId))
    return res.status(409).json({ error: 'Diese Unterrichtsstunde ist nicht mehr aktuell. Bitte neu laden.' });
  if(noClass(s)&&!req.path.endsWith('/end'))return res.status(409).json({error:'Unterricht entfällt.'});
  req.lesson = s;
  next();
}

router.post('/sessions/:id/start', requireAuth, liveSession, (req, res) => {
  const s = req.lesson;
  if (s.status === 'ended') return res.status(409).json({ error: 'Der Unterricht ist bereits beendet.' });
  s.status = 'active';
  s.startedAt = s.startedAt || new Date().toISOString();
  s.expectedIds ??= targetStudentsOfClass(s.classId);
  s.autoFinish = Date.parse(s.scheduledEnd) > Date.now() || Date.parse(s.checkinOpenUntil)>Date.now();
  db.commit();
  audit(req.user.id, 'session.start', 'session', s.id);
  res.json({ session: sessionView(s, findClass(s.classId), req.user) });
});

function provisional(s,studentId,approved) {
  if(noClass(s)||s.status!=='active' || !s.expectedIds?.includes(studentId)) return null;
  if(approved.includes('absent')) return 'excused';
  if(approved.includes('late')) return 'expected';
  if(Date.now() < Date.parse(s.scheduledStart)+(sessionRules(s).lateAfterMinutes+1)*60000) return null;
  return 'missing';
}
function pendingAbsences(s) {
  return new Set(db.all('absence_requests')
    .filter(r => r.classId === s.classId && r.sessionDate === s.date && ['pending','needs_info'].includes(r.status))
    .map(r => r.studentId));
}
function finishLesson(s,actor) {
  const now=new Date().toISOString();
  const taken=new Set(db.all('attendance').filter(a=>a.sessionId===s.id).map(a=>a.studentId));
  const approved=approvedFor(s.classId,s.date);
  const pending = pendingAbsences(s);
  let added=0;
  for(const studentId of noClass(s)?[]:s.expectedIds||[]){
    if(taken.has(studentId)||pending.has(studentId)||!activeStudentIn(findUserById(studentId),s.classId))continue;
    const status=approved.get(studentId)?.includes('absent')?'excused':'unexcused';
    db.all('attendance').push({id:newId('att'),sessionId:s.id,classId:s.classId,studentId,status,minutesLate:0,source:'closing',updatedAt:now,checkInAt:null});
    added++;
  }
  Object.assign(s,{status:'ended',endedAt:now,checkinOpenUntil:null,autoFinish:false});
  if(s.qr)s.qr.revoked=true;
  db.commit();
  audit(actor,'session.end','session',s.id,null,{added});
}
export function finishDueLessons(now=Date.now()){
  for(const s of db.all('sessions')) if(s.autoFinish && ['active','scheduled'].includes(s.status) && Date.parse(s.scheduledEnd)<=now && !(Date.parse(s.checkinOpenUntil)>now)) finishLesson(s,'system');
}
router.post('/sessions/:id/end', requireAuth, liveSession, (req, res) => {
  const s = req.lesson;
  if (s.status === 'ended') return res.json({ session: sessionView(s, findClass(s.classId), req.user) });
  finishLesson(s,req.user.id);
  res.json({ session: sessionView(s, findClass(s.classId), req.user) });
});

// QR-Token erzeugen (nur Verwalter). Klartext wird einmalig zurückgegeben.
router.post('/sessions/:id/qr', requireAuth, liveSession, (req, res) => {
  const s = req.lesson;
  if (s.status !== 'active') return res.status(400).json({ error: 'Sitzung ist nicht aktiv' });
  const token = issueQrToken(s, org().qrTokenTtlSeconds);
  db.commit();
  res.json({ token, expiresAt: s.qr.expiresAt });
});

// Fester Tür-QR-Code der Klasse (zum Aufhängen). Stabil; Gültigkeit ist zeitgesteuert.
router.get('/classes/:id/checkin-qr', requireAuth, (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const code = ensureClassCheckinCode(klass);
  const session = ensureTodaySession(klass);
  res.json({
    code,
    className: klass.name,
    startTime: schoolTime.format(new Date(session.scheduledStart)),
    endTime: schoolTime.format(new Date(session.scheduledEnd)),
    sessionId: session.id,
    window: doorCheckinOpen(session),
    checkinOpenUntil: session.checkinOpenUntil || null,
    autoClose: new Date(session.scheduledEnd).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }),
  });
});

// Lehrkraft öffnet/verlängert das Check-in-Fenster aus der Ferne (z. B. vom Handy).
// Heutiges Datum mit einer Uhrzeit "HH:MM" als Date (lokale Serverzeit).
function todayAt(hhmm) {
  const [h, m] = String(hhmm || '16:00').split(':').map((x) => parseInt(x, 10) || 0);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d;
}

// Check-in öffnen: bleibt bis zur automatischen Schließzeit (Standard 16:00) offen
// – der Lehrer kann jederzeit vorher „Beenden". Die Schüler bekommen eine
// Benachrichtigung, sobald der Check-in offen ist.
router.post('/sessions/:id/checkin-open', requireAuth, liveSession, (req, res) => {
  const s = req.lesson;
  // Schließt automatisch zum Unterrichtsende DIESER Klasse (jede Klasse hat eigene Zeiten).
  const close = s.scheduledEnd ? new Date(s.scheduledEnd) : todayAt(org().checkinAutoClose || '16:00');
  if (s.status !== 'ended' && Date.parse(s.checkinOpenUntil) > Date.now())
    return res.json({ session: sessionView(s, findClass(s.classId), req.user) });
  const until = close.getTime() > Date.now() ? close : new Date(Date.now() + 2 * 3600000);
  s.checkinOpenUntil = until.toISOString();
  if (s.status === 'ended') {
    const rows=db.all('attendance');
    for(let i=rows.length-1;i>=0;i--) if(rows[i].sessionId===s.id && rows[i].source==='closing') rows.splice(i,1);
    Object.assign(s, { status:'scheduled', endedAt:null, startedAt:null, qr:null,expectedIds:null });
  }
  s.expectedIds ??= targetStudentsOfClass(s.classId);
  s.autoFinish=true;
  db.commit();
  audit(req.user.id, 'session.checkin_open', 'session', s.id, null, { until: s.checkinOpenUntil });
  // Schüler der Klasse benachrichtigen (außer man hat schon eingecheckt).
  const klass = findClass(s.classId);
  const registered = new Set(db.all('attendance').filter(a => a.sessionId === s.id).map(a => a.studentId));
  notifyBatch(targetStudentsOfClass(s.classId).filter(id => !registered.has(id)).map(userId => ({
    userId, type: 'checkin_open', level: 'info', title: 'Check-in ist offen',
    body: `Du kannst dich jetzt für ${klass?.name || 'den Unterricht'} einchecken.`, deepLink: '/checkin',
  })));
  res.json({ session: sessionView(s, klass, req.user) });
});

// Tür-Code neu erzeugen – alte Fotos/Ausdrucke werden dadurch ungültig.
router.post('/classes/:id/checkin-qr/rotate', requireAuth, (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  klass.checkinCode = 'TUR-' + crypto.randomBytes(6).toString('base64url');
  db.commit();
  audit(req.user.id, 'class.checkin_code_rotate', 'class', klass.id);
  res.json({ code: klass.checkinCode });
});

// Schüler-Check-in per QR-Token (Serverzeit, Verspätung serverseitig berechnet).
// Klassensprecher ist auch Schüler -> muss genauso einchecken können.
router.post('/checkin', requireAuth, requireRole(STUDENT_ROLES), async (req, res, next) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ error: 'Kein QR-Code übermittelt' });
  const myClassIds = req.user.classIds || [];
  let session = null;

  if (String(token).startsWith('SCH-')) {
    // Gemeinsamer QR-Code der ganzen Schule (nur am angelegten Schultag gültig).
    const sd = db.all('school_days').find((d) => d.code === token);
    if (!sd || sd.date !== todayKey()) return res.status(400).json({ error: 'Dieser Schul-QR-Code gilt heute nicht.' });
    const klass = findClass(regularClassId(req.user));
    if (!klass) return res.status(400).json({ error: 'Du bist noch keiner Klasse zugeordnet.' });
    session = ensureTodaySession(klass);
  } else if (String(token).startsWith('TUR-')) {
    // Fester Tür-QR der Klasse: gültig nur im automatischen/geöffneten Zeitfenster.
    const klass = db.all('classes').find((c) => c.active !== false && c.checkinCode === token && myClassIds.includes(c.id));
    if (!klass) return res.status(400).json({ error: 'Dieser QR-Code gehört nicht zu deiner Klasse.' });
    session = ensureTodaySession(klass);
  } else {
    // Kurzlebiger Sitzungs-Code (auf dem Lehrer-Bildschirm angezeigt).
    const today = todayKey();
    const active = db
      .all('sessions')
      .filter(s => s.date === today && s.status === 'active' && myClassIds.includes(s.classId) && activeClass(s.classId));
    session = active.find((s) => verifyQrToken(s, token).ok);
    if (!session)
      return res.status(400).json({ error: 'QR-Code ungültig oder abgelaufen' });
  }

  const win = doorCheckinOpen(session);
  if (!win.open) return res.status(400).json({ error: win.reason || 'Check-in geschlossen.' });
  const existing = db
    .all('attendance')
    .find((a) => a.sessionId === session.id && a.studentId === req.user.id);
  if (existing) {
    try { await db.pendingCheckins(); } catch (error) { return next(error); }
    return res.json({ status: existing.status, minutesLate: existing.minutesLate, lateUnexcused: existing.status === 'late' && !!existing.lateUnexcused, className: findClass(session.classId)?.name, already: true });
  }

  const now = new Date().toISOString();
  const rules = sessionRules(session);
  const { status, minutesLate } = attendanceStatusFor({
    checkInAt: now,
    scheduledStart: session.scheduledStart,
    lateAfterMinutes: rules.lateAfterMinutes,
  });
  // Ab der von der Lehrkraft festgelegten Grenze gilt die Verspätung als unentschuldigt.
  const lateUnexcused = status === 'late' && !approvedFor(session.classId,session.date).get(req.user.id)?.includes('late') && rules.unexcusedLateAfterMinutes != null && minutesLate > rules.unexcusedLateAfterMinutes;
  const rec = {
    id: newId('att'),
    sessionId: session.id,
    classId: session.classId,
    studentId: req.user.id,
    status,
    checkInAt: now,
    minutesLate,
    lateUnexcused,
    source: 'qr',
    confirmedBy: null,
    note: null,
    updatedAt: now,
  };
  if(session.status==='scheduled'){
    session.status='active';
    session.expectedIds=targetStudentsOfClass(session.classId);
    session.startedAt=now;
    session.autoFinish=Date.parse(session.scheduledEnd)>Date.now() || Date.parse(session.checkinOpenUntil)>Date.now();
  }
  const log = auditEntry(req.user.id, 'attendance.checkin', 'attendance', rec.id, null, { status, minutesLate });
  try { await db.recordCheckin(rec, log); } catch (error) { return next(error); }
  res.json({ status, minutesLate, lateUnexcused, className: findClass(session.classId)?.name });
});

// Sitzung für ein beliebiges (vergangenes) Datum holen oder anlegen -- zum
// Nachtragen/Korrigieren der Anwesenheit und für Protokolle im Nachhinein.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function validDay(date) {
  return typeof date === 'string' && DATE_RE.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date;
}
const BACKFILL_MAX_DAYS = 800; // so weit zurück lassen sich Tage nachtragen (gut zwei Schuljahre)
function validPastDate(date, maxDaysBack = 400) {
  if (!validDay(date)) return 'Ungültiges Datum';
  const today = todayKey();
  if (date > today) return 'Das Datum liegt in der Zukunft';
  const min = new Date(`${today}T12:00:00`);
  min.setDate(min.getDate() - maxDaysBack);
  if (date < localDateKey(min)) return 'Das Datum liegt zu weit zurück';
  return null;
}
function sessionForDate(klass, date) {
  if (date === todayKey()) return ensureTodaySession(klass);
  let s = db.all('sessions').find((x) => x.classId === klass.id && x.date === date);
  if (!s) {
    s = {
      id: newId('sess'), classId: klass.id, subjectId: null, date, schoolDayId: schoolDayOn(date)?.id || null,
      scheduledStart: combineDateTime(date, klass.startTime), scheduledEnd: combineDateTime(date, klass.endTime),
      status: 'ended', qr: null, startedAt: null, endedAt: null, createdAt: new Date().toISOString(), retroactive: true,
    };
    db.insert('sessions', s);
  }
  return s;
}

router.post('/classes/:id/days', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const date = String(req.body?.date || '');
  const err = validPastDate(date, BACKFILL_MAX_DAYS);
  if (err) return res.status(400).json({ error: err });
  const s = sessionForDate(klass, date);
  res.json({ session: sessionView(s, klass, req.user) });
});

// --- Anwesenheit für viele Tage nachtragen (z. B. ab Schuljahresbeginn) ------
// Legt für jeden Unterrichtstag (Wochentag der Klasse) im Zeitraum einen Tag an
// und trägt ein, was sich sicher ableiten lässt:
//  * vorhandene Einträge bleiben unverändert;
//  * Entschuldigung zum Datum -> „entschuldigt" (offene nur auf Wunsch),
//    „früher gehen" -> „früher gegangen", gemeldete Verspätung -> „da" (Verspätungen
//    werden bewusst noch nicht nachgetragen);
//  * wer sonst fehlt -> „unentschuldigt", aber NUR an Tagen, an denen schon
//    jemand eingetragen ist. Tage ganz ohne Einträge (App noch nicht genutzt)
//    bleiben offen, damit nicht die ganze Klasse fälschlich als unentschuldigt gilt.
// Jeder Nachtrag bekommt eine Kennung und lässt sich vollständig zurücknehmen.
const isoDay = (d) => d.toISOString().slice(0, 10);
function lessonDates(klass, from, to) {
  const weekday = Number.isInteger(klass.weekday) ? klass.weekday : 6;
  const out = [];
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (d <= end && out.length < 200) {
    if (d.getUTCDay() === weekday) out.push(isoDay(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
/**
 * War der Schüler an diesem Tag in der Klasse? (laut Klassenverlauf bzw. Kurs-Mitgliedschaft)
 * Der automatisch angelegte Anfang ('start') kennt nur das Anlagedatum des Kontos;
 * hat der Schüler schon früher Einträge in der Klasse, zählt der erste Eintrag.
 */
function memberOn(student, klass, date, firstSeen) {
  const seen = firstSeen?.get(student.id);
  if (klass.kind === 'extra') {
    const since = [String(student.createdAt || '').slice(0, 10), seen].filter(Boolean).sort()[0];
    return (student.classIds || []).includes(klass.id) && (!since || since <= date);
  }
  return enrollmentsOf(student).some((e) => {
    if (e.classId !== klass.id) return false;
    const from = e.reason === 'start' && !e.by && seen && seen < e.from ? seen : e.from;
    return from <= date && (!e.to || e.to > date);
  });
}
router.post('/classes/:id/late-import',requireAuth,requireRole(ROLES.KLASSENLEHRER,ROLES.SUPER_ADMIN),(req,res)=>{
  const c=findClass(req.params.id);
  if(!c||!activeClass(c.id)||!canManageClass(req.user,c.id)||!visibleClasses(req.user).some(x=>x.id===c.id))return res.sendStatus(403);
  const rows=req.body?.rows;
  if(!Array.isArray(rows)||!rows.length||rows.length>300)return res.status(400).json({error:'Bitte 1 bis 300 Zeilen eingeben.'});
  const seen=new Set(),pending=[];
  const pupils=db.all('users').filter(u=>activeStudentIn(u,c.id));
  const preview=rows.map((r,i)=>{
    const bad=error=>({line:i+1,error});
    if(!r||typeof r.date!=='string'||!validDay(r.date)||r.date>=todayKey()||!Number.isInteger(r.minutes)||r.minutes<1||r.minutes>600)return bad('Datum oder Minuten ungültig');
    const matches=pupils.filter(u=>u.name===r.name||u.id===r.name);
    if(matches.length!==1)return bad('Name fehlt oder ist nicht eindeutig');
    const u=matches[0];
    if(cannotAssess(req.user,u.id)||!memberOn(u,c,r.date))return bad('Zugehörigkeit am Unterrichtstag nicht bestätigt');
    const lessons=db.all('sessions').filter(x=>x.classId===c.id&&x.date===r.date);
    if(lessons.length>1)return bad('Mehrere Stunden am selben Tag. Bitte in der passenden Stunde nachtragen.');
    const [s]=lessons;
    if(!s||!['scheduled','ended'].includes(s.status))return bad('Abgeschlossener oder vergangener Unterrichtstag fehlt');
    if(s.expectedIds && !s.expectedIds.includes(u.id))return bad('Schüler fehlt auf der damaligen Teilnehmerliste');
    const duration=Date.parse(s.scheduledEnd)-Date.parse(s.scheduledStart);
    if(!Number.isFinite(duration)||duration<=0)return bad('Unterrichtszeiten bitte zuerst prüfen');
    const key=s.id+'|'+u.id;
    if(seen.has(key)||db.all('attendance').some(a=>a.sessionId===s.id&&a.studentId===u.id))return bad('Doppelter oder bereits erfasster Eintrag');
    seen.add(key);
    const rules=sessionRules(s);
    if(r.minutes<=rules.lateAfterMinutes||r.minutes*60000>=duration)return bad('Innerhalb der Toleranz oder nach Unterrichtsende');
    if(db.all('absence_requests').some(a=>a.studentId===u.id&&a.classId===c.id&&a.sessionDate===s.date&&a.status!=='rejected'&&!(a.status==='approved'&&a.requestType==='late')))return bad('Abmeldung bitte zuerst prüfen');
    const lateUnexcused=rules.unexcusedLateAfterMinutes!=null&&r.minutes>rules.unexcusedLateAfterMinutes&&!approvedFor(c.id,s.date).get(u.id)?.includes('late');
    pending.push({studentId:u.id,classId:c.id,sessionId:s.id,minutesLate:r.minutes,lateUnexcused});
    return {line:i+1,date:s.date,name:u.name,minutes:r.minutes,lateUnexcused};
  });
  const ready=pending.length===rows.length;
  const stamp=JSON.stringify(pending);
  if(req.body.confirm!==undefined){
    if(!ready||stamp!==req.body.confirm)return res.status(409).json({error:'Daten wurden geändert. Bitte nochmals prüfen.'});
    const batch=newId('import');
    for(const entry of pending)db.all('attendance').push({...entry,id:newId('att'),status:'late',checkInAt:null,source:'import',backfillBatch:batch,confirmedBy:req.user.id,updatedAt:new Date().toISOString()});
    const dates=rows.map(r=>r.date).sort();
    c.backfills=[...(c.backfills||[]),{id:batch,at:new Date().toISOString(),by:req.user.id,byName:req.user.name,from:dates[0],to:dates.at(-1),days:new Set(dates).size,entries:pending.length}].slice(-20);
    db.commit();
    audit(req.user.id,'attendance.lateImport','class',c.id,null,{batch,count:pending.length});
  }
  res.json({preview,confirm:ready?stamp:null});
});
function planBackfill(klass, dates, { unexcused = true, pendingAsExcused = false } = {}) {
  const students = db.all('users').filter((u) => STUDENT_ROLES.includes(u.role));
  const requests = db.all('absence_requests').filter((r) => r.classId === klass.id && r.sessionDate && r.status !== 'rejected');
  // Erster eigener Eintrag je Schüler in dieser Klasse (siehe memberOn).
  const sessionDate = new Map(db.all('sessions').filter((x) => x.classId === klass.id).map((x) => [x.id, x.date]));
  const firstSeen = new Map();
  for (const a of db.all('attendance')) {
    const d = sessionDate.get(a.sessionId);
    if (d && (!firstSeen.has(a.studentId) || d < firstSeen.get(a.studentId))) firstSeen.set(a.studentId, d);
  }
  // Auch eine Abmeldung für einen Unterrichtstag belegt, dass jemand zur Klasse gehört.
  for (const r of requests) {
    const d = String(r.sessionDate).slice(0, 10);
    if (!firstSeen.has(r.studentId) || d < firstSeen.get(r.studentId)) firstSeen.set(r.studentId, d);
  }
  const days = dates.map((date) => {
    const session = db.all('sessions').find((x) => x.classId === klass.id && x.date === date) || null;
    const recs = session ? db.all('attendance').filter((a) => a.sessionId === session.id) : [];
    const taken = recs.length > 0;
    const add = [];
    let open = 0;
    let pendingSkipped = 0;
    for (const st of students) {
      if (!memberOn(st, klass, date, firstSeen) || recs.some((a) => a.studentId === st.id)) continue;
      const mine = requests.filter((r) => r.studentId === st.id && String(r.sessionDate).slice(0, 10) === date);
      const req = mine.find((r) => r.status === 'approved') || mine.find((r) => r.status !== 'approved');
      if (req && (req.status === 'approved' || pendingAsExcused)) {
        const sick = /krank/i.test(req.reasonCategory || '');
        if (req.requestType === 'leave_early') add.push({ studentId: st.id, status: 'left_early', note: 'Früher gegangen (Abmeldung)' });
        else if (req.requestType === 'late') add.push({ studentId: st.id, status: 'present', note: 'Verspätung gemeldet' });
        else add.push({ studentId: st.id, status: 'excused', note: sick ? 'Krank' : 'Entschuldigt (Abmeldung)' });
      } else if (req) {
        pendingSkipped++;
        open++;
      } else if (taken && unexcused) {
        add.push({ studentId: st.id, status: 'unexcused', note: null });
      } else {
        open++;
      }
    }
    const n = (k) => add.filter((a) => a.status === k).length;
    return {
      date, hasSession: Boolean(session), existing: recs.length, taken, open, pendingSkipped, add,
      counts: { excused: n('excused'), unexcused: n('unexcused'), leftEarly: n('left_early'), present: n('present') },
    };
  });
  return days;
}
function canBackfill(user, klass) {
  return isAdmin(user) || canDecideForClass(user, klass.id);
}
router.post('/classes/:id/backfill', requireAuth, requireRole(CLASS_MANAGERS), async (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (req.user.isDemo && !klass.isDemo) return res.status(403).json({ error: 'Demo-Konten dürfen nur Demo-Daten bearbeiten, keine echten Konten/Klassen' });
  if (!canBackfill(req.user, klass)) return res.status(403).json({ error: 'Nachtragen darf die Klassenlehrkraft, die Leitung oder der Administrator' });
  const b = req.body || {};
  const yesterday = localDateKey(new Date(Date.now() - 86400000));
  const from = String(b.from || '');
  const to = String(b.to || yesterday);
  for (const d of [from, to]) {
    const err = validPastDate(d, BACKFILL_MAX_DAYS);
    if (err) return res.status(400).json({ error: err });
  }
  if (from > to) return res.status(400).json({ error: 'Der Beginn liegt nach dem Ende' });
  // Heute nur, wenn der Unterricht schon vorbei ist (sonst läuft die Live-Erfassung).
  const todaySess = db.all('sessions').find((x) => x.classId === klass.id && x.date === todayKey());
  const todayOver = Boolean(todaySess && (todaySess.status === 'ended' || new Date(todaySess.scheduledEnd).getTime() < Date.now()));
  if (to > todayKey() || (to === todayKey() && !todayOver)) return res.status(400).json({ error: 'Heute wird live erfasst – nachtragen bis gestern' });
  let dates = lessonDates(klass, from, to);
  // Auswahl einzelner Tage (z. B. Ferien abwählen). Vorhandene Unterrichtstage an
  // anderen Wochentagen (z. B. Sondertermin) dürfen ausdrücklich dazugenommen werden.
  if (Array.isArray(b.dates)) {
    const wanted = new Set(b.dates.map(String).slice(0, 400));
    const held = new Set(db.all('sessions').filter((x) => x.classId === klass.id && x.date >= from && x.date <= to).map((x) => x.date));
    dates = [...new Set([...dates, ...held])].filter((d) => wanted.has(d)).sort();
  }
  const opts = { unexcused: b.unexcused !== false, pendingAsExcused: b.pendingAsExcused === true };
  const plan = planBackfill(klass, dates, opts);
  const view = plan.map(({ add, ...rest }) => rest);
  const totals = view.reduce((t, d) => {
    Object.keys(d.counts).forEach((k) => { t[k] = (t[k] || 0) + d.counts[k]; });
    t.newDays += d.hasSession ? 0 : 1;
    t.emptyDays += d.taken ? 0 : 1;
    t.pendingSkipped += d.pendingSkipped;
    return t;
  }, { newDays: 0, emptyDays: 0, pendingSkipped: 0 });
  if (b.dryRun !== false) return res.json({ dryRun: true, weekday: Number.isInteger(klass.weekday) ? klass.weekday : 6, days: view, totals });

  if (!dates.length) return res.status(400).json({ error: 'Keine Tage ausgewählt' });
  if (!(await safeguard('anwesenheit-nachtragen'))) return res.status(503).json({ error: BACKUP_FAILED });
  const batch = newId('nachtrag');
  const now = new Date().toISOString();
  let entries = 0;
  for (const day of plan) {
    let session = db.all('sessions').find((x) => x.classId === klass.id && x.date === day.date);
    if (!session) {
      session = sessionForDate(klass, day.date);
      session.backfillBatch = batch;
    }
    for (const a of day.add) {
      db.insert('attendance', {
        id: newId('att'), sessionId: session.id, classId: klass.id, studentId: a.studentId, status: a.status,
        checkInAt: null, minutesLate: 0, source: 'backfill', backfillBatch: batch, confirmedBy: req.user.id,
        note: a.note, updatedAt: now,
      });
      entries++;
    }
  }
  klass.backfills = [...(klass.backfills || []), { id: batch, at: now, by: req.user.id, byName: req.user.name, from, to, days: plan.length, entries }].slice(-20);
  db.commit();
  audit(req.user.id, 'attendance.backfill', 'class', klass.id, null, { batch, from, to, days: plan.length, entries, ...opts });
  res.json({ ok: true, batch, days: plan.length, entries, totals });
});
router.get('/classes/:id/backfill', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canBackfill(req.user, klass)) return res.status(403).json({ error: 'Kein Zugriff' });
  res.json({ backfills: [...(klass.backfills || [])].reverse(), canBackfill: true, weekday: Number.isInteger(klass.weekday) ? klass.weekday : 6 });
});
// --- Vorschläge für Lehrkräfte (Phase 0 des Assistenten, ohne KI) ------------
// „Anwesenheit vervollständigen“: an erfassten Unterrichtstagen der letzten drei
// Wochen fehlen Einträge -> mit Abmeldung entschuldigt, sonst unentschuldigt.
// Übernommen wird über den Nachtrag oben (Sicherung, rücknehmbar).
const SUGGEST_DAYS = 21;
router.get('/assistant/suggestions', requireAuth, (req, res) => {
  const u = req.user;
  const classes = db.all('classes').filter((c) => canDecideForClass(u, c.id) || (isAdmin(u) && (u.classIds || []).includes(c.id)));
  const today = todayKey();
  const from = localDateKey(new Date(Date.now() - SUGGEST_DAYS * 86400000));
  const out = [];
  for (const klass of classes) {
    const dates = db.all('sessions')
      .filter((x) => x.classId === klass.id && x.date >= from && x.date <= today
        && (x.date < today || x.status === 'ended' || new Date(x.scheduledEnd).getTime() < Date.now()))
      .map((x) => x.date);
    if (!dates.length) continue;
    const days = planBackfill(klass, [...new Set(dates)].sort(), { unexcused: true })
      .filter((d) => d.taken && d.add.length)
      .map((d) => ({ date: d.date, counts: d.counts, names: d.add.map((a) => findUserById(a.studentId)?.name).filter(Boolean) }));
    if (!days.length) continue;
    out.push({
      kind: 'attendance', classId: klass.id, className: klass.name, from: days[0].date, to: days[days.length - 1].date,
      dates: days.map((d) => d.date), days, total: days.reduce((t, d) => t + Object.values(d.counts).reduce((a, b) => a + b, 0), 0),
    });
  }
  res.json({ suggestions: out });
});

// Nachtrag zurücknehmen: nur die damals eingetragenen, seither NICHT geänderten
// Einträge; dabei angelegte Tage nur, wenn danach nichts anderes daran hängt.
router.delete('/classes/:id/backfill/:batch', requireAuth, requireRole(CLASS_MANAGERS), async (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (req.user.isDemo && !klass.isDemo) return res.status(403).json({ error: 'Demo-Konten dürfen nur Demo-Daten bearbeiten, keine echten Konten/Klassen' });
  if (!canBackfill(req.user, klass)) return res.status(403).json({ error: 'Kein Zugriff' });
  const batch = req.params.batch;
  const info = (klass.backfills || []).find((x) => x.id === batch);
  if (!info || info.undoneAt) return res.status(404).json({ error: 'Nachtrag nicht gefunden' });
  if (!(await safeguard('nachtrag-zuruecknehmen'))) return res.status(503).json({ error: BACKUP_FAILED });
  const att = db.all('attendance');
  let entries = 0;
  for (let i = att.length - 1; i >= 0; i--) {
    if (att[i].backfillBatch === batch && ['backfill','import'].includes(att[i].source)) { att.splice(i, 1); entries++; }
  }
  const used = new Set([...db.all('attendance'), ...db.all('protocols')].map((x) => x.sessionId));
  const sess = db.all('sessions');
  let days = 0;
  for (let i = sess.length - 1; i >= 0; i--) {
    if (sess[i].backfillBatch === batch && sess[i].classId === klass.id && !used.has(sess[i].id)) { sess.splice(i, 1); days++; }
  }
  info.undoneAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'attendance.backfill_undo', 'class', klass.id, null, { batch, entries, days });
  res.json({ ok: true, entries, days });
});

// Live-Anwesenheit einer Sitzung (Verwalter).
// Eine Erlaubnis ist noch kein Check-in. Beide Informationen separat führen.
// Der Klassensprecher erhält nur den Typ, niemals einen Abwesenheitsgrund.
function approvedFor(classId, date) {
  const result = new Map();
  for (const r of db.all('absence_requests')) {
    if (r.classId !== classId || r.status !== 'approved' || (r.sessionDate || localDateKey(new Date(r.createdAt))) !== date) continue;
    if (!result.has(r.studentId)) result.set(r.studentId, []);
    result.get(r.studentId).push(r.requestType);
  }
  return result;
}
const attendanceVersion = r => r ? `${r.id}.${r.revision || 0}.${r.updatedAt || ''}` : 'open';
function attendanceConflict(res) {
  return res.status(409).json({ error: 'Der Eintrag wurde inzwischen geändert. Bitte den neuen Stand prüfen.' });
}

function liveRollCall(s) {
  return s.status === 'active' && s.date === todayKey() && !noClass(s);
}
function unverifiedScan(rec) {
  return rec?.source === 'qr' && !rec.confirmedBy && ['present','late'].includes(rec.status);
}

router.post('/sessions/:id/attendance/confirm', requireAuth, requireRole(TEACHING_ROLES), (req, res) => {
  const s = byId('sessions', req.params.id);
  if (!s || !canManageClass(req.user, s.classId)) return res.status(403).json({error:'Kein Zugriff'});
  const {studentId, version} = req.body || {};
  if (!activeStudentIn(findUserById(studentId), s.classId) || cannotAssess(req.user, studentId))
    return res.status(403).json(independent);
  const rec = db.all('attendance').find(a => a.sessionId === s.id && a.studentId === studentId);
  if (!liveRollCall(s) || !unverifiedScan(rec) || version !== attendanceVersion(rec)) return attendanceConflict(res);
  rec.confirmedBy = req.user.id;
  rec.updatedAt = new Date().toISOString();
  rec.revision = (rec.revision || 0) + 1;
  db.commit();
  audit(req.user.id, 'attendance.confirm', 'attendance', rec.id, {confirmed:false}, {confirmed:true});
  res.json({ok:true});
});

router.get('/sessions/:id/attendance', requireAuth, (req, res) => {
  const s = byId('sessions', req.params.id);
  if (!s) return res.status(404).json({ error: 'Sitzung nicht gefunden' });
  if (!canManageClass(req.user, s.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const students = db
    .all('users')
    .filter(u => activeStudentIn(u, s.classId));
  const records = new Map();
  for (const a of db.all('attendance')) {
    if (a.sessionId === s.id && !records.has(a.studentId)) records.set(a.studentId, a);
  }
  const pending = pendingAbsences(s);
  const excluded = assessmentExclusions(req.user);
  const teaching = TEACHING_ROLES.includes(req.user.role) && liveRollCall(s);
  const canDecide = canDecideForClass(req.user, s.classId);
  const approved = approvedFor(s.classId, s.date);
  const list = students.map((st) => {
    const rec = records.get(st.id);
    return {
      studentId: st.id,
      name: st.name,
      version: attendanceVersion(rec),
      qrConfirmed: rec?.source === 'qr' && Boolean(rec.confirmedBy),
      readOnly: excluded.has(st.id),
      canConfirm: teaching && unverifiedScan(rec) && !excluded.has(st.id),
      pendingExcuse: pending.has(st.id),
      canDecide,
      provisional:rec || pending.has(st.id)?null:provisional(s,st.id,approved.get(st.id)||[]),
      approved: approved.get(st.id) || [],
      status: rec ? rec.status : 'open',
      minutesLate: rec ? rec.minutesLate : null,
      lateUnexcused: rec?.status === 'late' && Boolean(rec.lateUnexcused),
      checkInAt: rec ? rec.checkInAt : null,
      source: rec ? rec.source : null,
      note: rec ? rec.note || null : null,
    };
  });
  res.json({ session: sessionView(s, findClass(s.classId), req.user), attendance: list, draftKey:s.date===todayKey()&&s.status!=='ended'&&!inSandbox()?attendanceKey(req.user,s):undefined });
});

// Manuelle Anwesenheit setzen/korrigieren (Verwalter, auditiert).
router.post('/sessions/:id/attendance', requireAuth, (req, res) => {
  const s = byId('sessions', req.params.id);
  if (!s) return res.status(404).json({ error: 'Sitzung nicht gefunden' });
  if (!canManageClass(req.user, s.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  if(noClass(s)&&s.date===todayKey()&&s.status!=='ended')return res.status(409).json({error:'Der Unterricht entfällt. Es werden keine neuen Anwesenheiten eingetragen.'});
  if(req.body?.offline && (noClass(s)||req.body.actor!==req.user.id||s.status==='ended'||s.date!==todayKey()||typeof req.body.version!=='string'))
    return res.status(409).json({error:'Konto oder Unterricht hat sich geändert. Bitte Einträge prüfen.'});
  const { studentId, status, note } = req.body || {};
  const valid = ['present', 'late', 'excused', 'unexcused', 'left_early', 'remote', 'other'];
  if (!valid.includes(status)) return res.status(400).json({ error: 'Ungültiger Status' });
  // Entschuldigt/unentschuldigt ist eine Entscheidung der Klassenlehrkraft.
  if (['excused', 'unexcused'].includes(status) && !canDecideForClass(req.user, s.classId))
    return res.status(403).json({ error: 'Ob jemand entschuldigt ist, entscheidet die Klassenlehrkraft' });
  const student = findUserById(studentId);
  if (!activeStudentIn(student, s.classId))
    return res.status(400).json({ error: 'Schüler gehört nicht zur Klasse' });

  let mins = 0;
  if (status === 'late' && req.body?.minutesLate !== undefined && req.body?.minutesLate !== null && req.body?.minutesLate !== '') {
    mins = Number(req.body.minutesLate);
    if (!Number.isInteger(mins) || mins < 0 || mins > 600) return res.status(400).json({ error: 'Ungültige Minutenzahl' });
  }
  let rec = db.all('attendance').find((a) => a.sessionId === s.id && a.studentId === studentId);
  const version = req.body?.version;
  if (version != null ? version !== attendanceVersion(rec) : rec?.confirmedBy && rec.confirmedBy !== req.user.id)
    return attendanceConflict(res);
  const before = rec ? { status: rec.status, minutesLate: rec.minutesLate } : null;
  if (status === 'late' && req.body?.minutesLate === undefined && rec?.status === 'late') mins = rec.minutesLate || 0;
  const limit = sessionRules(s).unexcusedLateAfterMinutes;
  const lateUnexcused = status === 'late' && !approvedFor(s.classId,s.date).get(studentId)?.includes('late') && limit != null && mins > limit;
  if (!rec) {
    rec = {
      id: newId('att'),
      sessionId: s.id,
      classId: s.classId,
      studentId,
      status,
      checkInAt: null,
      minutesLate: mins,
      lateUnexcused,
      source: 'manual',
      confirmedBy: req.user.id,
      note: note || null,
      updatedAt: new Date().toISOString(),
    };
    db.insert('attendance', rec);
  } else {
    rec.revision = (rec.revision || 0) + 1;
    rec.status = status;
    rec.minutesLate = mins;
    rec.lateUnexcused = lateUnexcused;
    rec.note = note !== undefined ? (note || null) : rec.note;
    rec.source = 'manual';
    rec.confirmedBy = req.user.id;
    rec.updatedAt = new Date().toISOString();
    db.commit();
  }
  audit(req.user.id, 'attendance.correct', 'attendance', rec.id, before, { status, minutesLate: mins });
  res.json({ ok: true });
});

// Anwesenheitsstatistik eines Schülers.
// Datumsvergleich (nur Tag) für optionale Zeitfenster { from, to } (YYYY-MM-DD).
function inWindow(iso, win) {
  if (!win) return true;
  const d = typeof iso === 'string' && DATE_RE.test(iso) ? iso
    : iso && Number.isFinite(Date.parse(iso)) ? schoolDate.format(new Date(iso)) : null;
  if (!d) return false;
  if (win.from && d < win.from) return false;
  if (win.to && d > win.to) return false;
  return true;
}

function attendanceStats(studentId, givenWin, opts = {}) {
  const win = givenWin || (opts.allTime ? null : yearWin()); // Standard: laufendes Schuljahr
  const sdateMap = new Map(db.all('sessions').map((s) => [s.id, s.date]));
  const dateOf = (a) => sdateMap.get(a.sessionId) || String(a.checkInAt || a.updatedAt || '').slice(0, 10);
  // Zusatzkurse zählen nicht in die Quote (opts.includeExtra: alles zeigen).
  const recs = db.all('attendance').filter((a) => a.studentId === studentId
    && (!opts.lessonMap || opts.lessonMap.has(a.sessionId))
    && (!opts.classId || a.classId === opts.classId)
    && (!opts.classIds || opts.classIds.includes(a.classId))
    && (opts.includeExtra || countsForGrade(a.classId))
    && (!win || inWindow(dateOf(a), win)));
  const count = (st) => recs.filter((a) => a.status === st).length;
  const lateMinutes = recs.filter((a) => a.status === 'late').map((a) => a.minutesLate || 0);
  const out = {
    sessions: recs.length,
    present: count('present'),
    late: count('late'),
    excused: count('excused'),
    unexcused: count('unexcused'),
    remote:count('remote'), other:count('other'),
    lateUnexcused:recs.filter(a=>a.status==='late'&&a.lateUnexcused).length,
    unexcusedMinutes:recs.reduce((sum,a)=>sum+(a.status==='late'&&a.lateUnexcused?a.minutesLate||0:0),0),
    leftEarly: count('left_early'),
    avgMinutesLate: lateMinutes.length
      ? Math.round(lateMinutes.reduce((a, b) => a + b, 0) / lateMinutes.length)
      : 0,
    // Kumulierte Gesamt-Verspätung in Minuten (Summe über alle Sitzungen).
    totalMinutesLate: lateMinutes.reduce((a, b) => a + b, 0),
  };
  if (opts.withRecords) {
    // Einzelnachweis: wann genau, welcher Status, wie viele Minuten verspätet.
    out.records = recs
      .map((a) => ({
        date: dateOf(a),
        status: a.status,
        lateUnexcused:Boolean(a.lateUnexcused),
        minutesLate: a.status === 'late' ? (a.minutesLate || 0) : 0,
        checkInAt: a.checkInAt || null,
        note: a.note || null,
      }))
      .sort((x, y) => String(y.date).localeCompare(String(x.date)));
  }
  return out;
}

// Einzelnen Anwesenheitseintrag löschen (z. B. Probe-/Testlauf): der Schüler
// hat danach für diese Sitzung wieder "keinen Eintrag" und zählt nicht mehr.
router.delete('/sessions/:id/attendance/:studentId', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const s = byId('sessions', req.params.id);
  if (!s) return res.status(404).json({ error: 'Sitzung nicht gefunden' });
  if (!canManageClass(req.user, s.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  if (cannotAssess(req.user, req.params.studentId)) return res.status(403).json(independent);
  const list = db.all('attendance');
  const idx = list.findIndex((a) => a.sessionId === s.id && a.studentId === req.params.studentId);
  if (idx < 0) return res.status(404).json({ error: 'Kein Eintrag vorhanden' });
  if (req.query.version != null && req.query.version !== attendanceVersion(list[idx])) return attendanceConflict(res);
  const [removed] = list.splice(idx, 1);
  db.commit();
  audit(req.user.id, 'attendance.delete', 'attendance', removed.id, { status: removed.status, minutesLate: removed.minutesLate, studentId: removed.studentId }, null);
  res.json({ ok: true });
});

// Ganze Sitzung zurücksetzen: alle Anwesenheitseinträge dieser Sitzung
// löschen und die Sitzung wieder auf "geplant" stellen.
router.post('/sessions/:id/reset', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const s = byId('sessions', req.params.id);
  if (!s) return res.status(404).json({ error: 'Sitzung nicht gefunden' });
  if (!canManageClass(req.user, s.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const list = db.all('attendance');
  const excluded = assessmentExclusions(req.user);
  if (list.some(a => a.sessionId === s.id && excluded.has(a.studentId))) return res.status(403).json(independent);
  let removed = 0;
  for (let i = list.length - 1; i >= 0; i--) if (list[i].sessionId === s.id) { list.splice(i, 1); removed++; }
  Object.assign(s, { status: 'scheduled', qr: null, startedAt: null, endedAt: null, checkinOpenUntil: null,expectedIds:null,autoFinish:false });
  db.commit();
  audit(req.user.id, 'session.reset', 'session', s.id, { removed }, null);
  res.json({ ok: true, removed, session: s });
});

// --- Unterrichtszeiten & Regeln je Klasse ------------------------------------
// Jede Klasse hat eigene Zeiten (z. B. Klasse 3 samstags 14:00, Klasse 6
// freitags 18:45) und eigene Pünktlichkeitsregeln. Die Lehrkraft der Klasse
// stellt das selbst ein -- unabhängig von Leitung und anderen Klassen.
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
router.patch('/classes/:id/settings', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const b = req.body || {};
  const before = { weekday: klass.weekday, startTime: klass.startTime, endTime: klass.endTime, lateAfterMinutes: klass.lateAfterMinutes, unexcusedLateAfterMinutes: klass.unexcusedLateAfterMinutes };
  const startTime = b.startTime ?? klass.startTime;
  const endTime = b.endTime ?? klass.endTime;
  if (!HHMM.test(startTime) || !HHMM.test(endTime)) return res.status(400).json({ error: 'Uhrzeit bitte als HH:MM angeben' });
  if (endTime <= startTime) return res.status(400).json({ error: 'Das Unterrichtsende muss nach dem Beginn liegen' });
  const num = (v, min, max) => (v === null || v === '' ? null : Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Math.round(Number(v)))) : undefined);
  const next = {};
  if (b.weekday !== undefined) {
    const wd = Number(b.weekday);
    if (!Number.isInteger(wd) || wd < 0 || wd > 6) return res.status(400).json({ error: 'Ungültiger Wochentag' });
    next.weekday = wd;
  }
  if (b.lateAfterMinutes !== undefined) { const v = num(b.lateAfterMinutes, 0, 120); if (v !== undefined) next.lateAfterMinutes = v; }
  if (b.unexcusedLateAfterMinutes !== undefined) { const v = num(b.unexcusedLateAfterMinutes, 1, 300); if (v !== undefined) next.unexcusedLateAfterMinutes = v; }
  if (b.checkinOpensBefore !== undefined) { const v = num(b.checkinOpensBefore, 0, 120); if (v !== undefined) next.checkinOpensBefore = v; }
  // Erst prüfen, dann übernehmen (nichts Halbes speichern).
  const rules = classRules({ ...klass, ...next });
  if (rules.unexcusedLateAfterMinutes != null && rules.unexcusedLateAfterMinutes <= rules.lateAfterMinutes)
    return res.status(400).json({ error: '„Unentschuldigt zu spät" muss später liegen als die Pünktlichkeits-Toleranz' });
  Object.assign(klass, next, { startTime, endTime });
  // Heutige, noch nicht begonnene Sitzung sofort an die neuen Zeiten anpassen.
  const today = db.all('sessions').find((x) => x.classId === klass.id && x.date === todayKey());
  if (today && today.status === 'scheduled' && !today.schoolDayId) {
    if (before.startTime !== startTime || before.endTime !== endTime || before.weekday !== klass.weekday) today.checkinOpenUntil = null;
    today.scheduledStart = combineDateTime(today.date, klass.startTime);
    today.scheduledEnd = combineDateTime(today.date, klass.endTime);
  }
  db.commit();
  audit(req.user.id, 'class.settings', 'class', klass.id, before, { weekday: klass.weekday, startTime, endTime, ...rules });
  res.json({ class: classView(klass, req.user) });
});

// Vergangene Unterrichtstage einer Klasse (zum Prüfen und Löschen von Testläufen).
router.get('/classes/:id/sessions', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const att = db.all('attendance');
  const list = db.all('sessions').filter((x) => x.classId === klass.id)
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((x) => {
      const recs = att.filter((a) => a.sessionId === x.id);
      const c = (st) => recs.filter((a) => a.status === st).length;
      return { id: x.id, date: x.date, status: x.status, schoolDay: Boolean(x.schoolDayId), entries: recs.length, present: c('present'), late: c('late'), excused: c('excused'), unexcused: c('unexcused') };
    })
    // Leere, nie begonnene Tage (nur beim Öffnen der Seite angelegt) sind kein Unterricht.
    .filter((x) => x.entries > 0 || x.status !== 'scheduled' || x.date === todayKey());
  res.json({ sessions: list });
});

function deleteSessionCascade(sess) {
  const att = db.all('attendance');
  let removed = 0;
  for (let i = att.length - 1; i >= 0; i--) if (att[i].sessionId === sess.id) { att.splice(i, 1); removed++; }
  const list = db.all('sessions');
  const idx = list.findIndex((x) => x.id === sess.id);
  if (idx >= 0) list.splice(idx, 1);
  return removed;
}
router.post('/sessions/bulk-delete', requireAuth, requireRole(CLASS_MANAGERS), async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  if (!ids.length || ids.length > 500) return res.status(400).json({ error: 'Keine Auswahl' });
  if (!(await safeguard('unterricht-loeschen'))) return res.status(503).json({ error: BACKUP_FAILED });
  let sessions = 0; let entries = 0;
  for (const id of ids) {
    const sess = byId('sessions', id);
    if (!sess || !canManageClass(req.user, sess.classId)) continue;
    entries += deleteSessionCascade(sess);
    sessions++;
    audit(req.user.id, 'session.delete', 'session', id, { date: sess.date, classId: sess.classId }, null);
  }
  db.commit();
  res.json({ ok: true, sessions, entries });
});

// --- Gemeinsamer Schultag (ganze Koran-Schule) -------------------------------
function schoolDayView(d, withCode = false) {
  return {
    id: d.id, date: d.date, title: d.title, startTime: d.startTime, endTime: d.endTime,
    lateAfterMinutes: d.lateAfterMinutes ?? null, createdByName: d.createdByName,
    isToday: d.date === todayKey(),
    ...(withCode ? { code: d.code } : {}),
  };
}
router.get('/school-days', requireAuth, (req, res) => {
  const from = localDateKey(new Date(Date.now() - 14 * 86400000));
  const list = db.all('school_days').filter((d) => d.date >= from).sort((a, b) => a.date.localeCompare(b.date));
  res.json({ days: list.map((d) => schoolDayView(d, isAdmin(req.user))) });
});
router.post('/school-days', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const { date, startTime, endTime, title, lateAfterMinutes } = req.body || {};
  if (!validDay(date)) return res.status(400).json({ error: 'Bitte ein Datum wählen' });
  if (date < todayKey()) return res.status(400).json({ error: 'Das Datum liegt in der Vergangenheit' });
  if (!HHMM.test(startTime || '') || !HHMM.test(endTime || '') || endTime <= startTime) return res.status(400).json({ error: 'Bitte gültige Zeiten angeben (Ende nach Beginn)' });
  if (schoolDayOn(date)) return res.status(409).json({ error: 'Für diesen Tag gibt es schon einen gemeinsamen Unterricht' });
  const d = {
    id: newId('sday'), date, startTime, endTime,
    title: String(title || '').trim() || 'Gemeinsamer Unterricht',
    lateAfterMinutes: Number.isFinite(Number(lateAfterMinutes)) && lateAfterMinutes !== '' && lateAfterMinutes !== null ? Math.max(0, Math.min(120, Number(lateAfterMinutes))) : null,
    code: 'SCH-' + crypto.randomBytes(6).toString('base64url'),
    createdBy: req.user.id, createdByName: req.user.name, createdAt: new Date().toISOString(),
  };
  db.insert('school_days', d);
  audit(req.user.id, 'school_day.create', 'school_day', d.id, null, { date });
  // Heute schon bestehende, noch nicht begonnene Klassen-Sitzungen übernehmen die Zeiten.
  if (date === todayKey()) db.all('classes').filter((c) => c.active !== false).forEach((c) => ensureTodaySession(c));
  const when = new Date(`${date}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
  notifyBatch(db.all('users').filter(u => activeAccount(u) && (STUDENT_ROLES.includes(u.role) || TEACHING_ROLES.includes(u.role) || u.role === ROLES.ELTERN))
    .map(u => ({ userId: u.id, type: 'event', level: 'info', title: `${d.title}: ${when}`, body: `Die ganze Schule hat gemeinsam Unterricht, ${startTime}–${endTime} Uhr. Eingecheckt wird mit dem gemeinsamen QR-Code.`, deepLink: '/kalender' })));
  res.json({ day: schoolDayView(d, true) });
});
router.delete('/school-days/:id', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const list = db.all('school_days');
  const idx = list.findIndex((d) => d.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Nicht gefunden' });
  const [d] = list.splice(idx, 1);
  // Noch nicht begonnene Sitzungen dieses Tages fallen auf die Klassenzeiten zurück.
  db.all('sessions').filter((x) => x.schoolDayId === d.id && x.status === 'scheduled').forEach((x) => {
    const c = findClass(x.classId);
    x.schoolDayId = null;
    x.checkinOpenUntil = null;
    if (c) { x.scheduledStart = combineDateTime(x.date, c.startTime); x.scheduledEnd = combineDateTime(x.date, c.endTime); }
  });
  db.commit();
  audit(req.user.id, 'school_day.delete', 'school_day', d.id, { date: d.date }, null);
  res.json({ ok: true });
});

// Tagesüberblick für die Leitung: je Klasse nur ZAHLEN (keine Namen) --
// wie viele sind da, wie viele zu spät, wie viele fehlen noch.
router.get('/school/today', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const date = todayKey();
  const users = db.all('users').filter((u) => STUDENT_ROLES.includes(u.role) && u.status === 'active');
  const rows = db.all('classes').filter((c) => c.active !== false).map((c) => {
    const sess = db.all('sessions').find((x) => x.classId === c.id && x.date === date);
    const members = new Set(users.filter(u => (u.classIds || []).includes(c.id)).map(u => u.id));
    const recs = sess ? db.all('attendance').filter(a => a.sessionId === sess.id && members.has(a.studentId)) : [];
    const n = (st) => recs.filter((a) => a.status === st).length;
    const students = members.size;
    const timing = schoolDayOn(date) || c;
    return {
      id: c.id, name: c.name, weekday: c.weekday, startTime: timing.startTime, endTime: timing.endTime,
      // Eine nur beim Öffnen der Seite angelegte, leere Sitzung ist kein Unterricht.
      lessonToday: c.weekday === new Date().getDay() || Boolean(schoolDayOn(date)) || Boolean(sess && (sess.status !== 'scheduled' || recs.length)),
      status: sess?.status || null, students,
      present: n('present'), late: n('late'), excused: n('excused'), unexcused: n('unexcused'),
      lateUnexcused: recs.filter((a) => a.status === 'late' && a.lateUnexcused).length,
      open: Math.max(0, students - recs.length),
    };
  }).sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
  res.json({ date, schoolDay: schoolDayOn(date) ? schoolDayView(schoolDayOn(date), true) : null, classes: rows });
});

// "Klasse neu starten": Test-/Probedaten einer Klasse gezielt löschen, damit
// der echte Betrieb bei null beginnt. Schüler, Klassenzuordnung, Materialien,
// Regeln und Einstellungen bleiben unangetastet. Vorher wird automatisch eine
// Sicherung angelegt. Nur Lehrkräfte der Klasse sowie Leitung/Admin.
const CLASS_RESET_SCOPES = ['attendance', 'absences', 'assignments', 'behavior', 'penalties', 'protocols'];
router.post('/classes/:id/reset-data', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, async (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const scopes = (Array.isArray(req.body?.scopes) ? req.body.scopes : []).filter((x) => CLASS_RESET_SCOPES.includes(x));
  if (!scopes.length) return res.status(400).json({ error: 'Bitte auswählen, was gelöscht werden soll' });
  if (String(req.body?.confirmName || '').trim() !== klass.name) return res.status(400).json({ error: 'Zur Bestätigung bitte den Klassennamen genau eingeben' });
  const excluded = assessmentExclusions(req.user);
  if (scopes.includes('attendance')) {
    const ids = new Set(db.all('sessions').filter(s => s.classId === klass.id).map(s => s.id));
    if (db.all('attendance').some(a => (ids.has(a.sessionId) || a.classId === klass.id) && excluded.has(a.studentId)))
      return res.status(403).json(independent);
  }
  if (scopes.includes('absences') && db.all('absence_requests').some(r => r.classId === klass.id && excluded.has(r.studentId)))
    return res.status(403).json(independent);
  if (!(await safeguard(`reset-${klass.name}`))) return res.status(503).json({ error: BACKUP_FAILED });
  const inClass = (x) => x.classId === klass.id;
  const drop = (collection, pred) => {
    const list = db.all(collection);
    let n = 0;
    for (let i = list.length - 1; i >= 0; i--) if (pred(list[i])) { trashFilesOf(list[i]); list.splice(i, 1); n++; }
    return n;
  };
  const counts = {};
  if (scopes.includes('attendance')) {
    const sessionIds = new Set(db.all('sessions').filter(inClass).map((x) => x.id));
    counts.attendance = drop('attendance', (a) => sessionIds.has(a.sessionId) || inClass(a));
    counts.sessions = drop('sessions', inClass);
  }
  if (scopes.includes('absences')) counts.absences = drop('absence_requests', inClass);
  if (scopes.includes('assignments')) {
    const list = db.all('assignments').filter(inClass);
    list.forEach(deleteAssignmentCascade);
    counts.assignments = list.length;
  }
  if (scopes.includes('behavior')) {
    counts.behavior = drop('behavior_records', inClass);
    counts.activities = drop('activities', inClass);
  }
  if (scopes.includes('penalties')) counts.penalties = drop('penalties', inClass);
  if (scopes.includes('protocols')) counts.protocols = drop('protocols', inClass);
  db.commit();
  audit(req.user.id, 'class.reset_data', 'class', klass.id, null, { scopes, counts });
  res.json({ ok: true, counts });
});

router.get('/me/attendance', requireAuth, (req, res) => {
  res.json({ stats: attendanceStats(req.user.id, null, { withRecords: true }) });
});

// Zusammengeführtes Schüler-/Kind-Profil (Lehrer für Klassenschüler, Eltern für
// eigene Kinder, Schüler für sich selbst). Sichtbarkeit serverseitig erzwungen.
function studentAssignments(studentId, classIds, activeOnly = false) {
  const pupil = findUserById(studentId);
  return db
    .all('assignments')
    .filter((a) => (!activeOnly || !a.archived) && (!classIds || classIds.includes(a.classId)) && assignedTo(a, pupil))
    .map((a) => {
      const sub = db.all('submissions').find((s) => s.assignmentId === a.id && s.studentId === studentId);
      const review = sub && sub.status !== 'submitted' ? db.all('reviews').find((r) => r.submissionId === sub.id) : null;
      const due = effectiveDue(a, studentId);
      const overdue = due ? new Date(due).getTime() < Date.now() : false;
      let status = 'not_opened';
      if (sub)
        status = sub.status === 'passed' ? 'passed' : sub.status === 'revision_required' ? 'revision_required' : 'submitted';
      else if (overdue) status = 'missed';
      return {
        id: a.id,
        title: a.title,
        subjectName: findSubject(a.subjectId)?.name || null,
        dueAt: due,
        createdAt: a.createdAt,
        status,
        gradeLabel: review?.gradeLabel || null,
      };
    })
    .sort((x, y) => (y.dueAt || '').localeCompare(x.dueAt || ''));
}

router.get('/students/:id/profile', requireAuth, (req, res) => {
  const student = findUserById(req.params.id);
  if (!student || !STUDENT_ROLES.includes(student.role))
    return res.status(404).json({ error: 'Schüler nicht gefunden' });
  if (!canViewStudent(req.user, student)) return res.status(403).json({ error: 'Kein Zugriff' });

  const scoped = TEACHING_ROLES.includes(req.user.role);
  const classes = (student.classIds || []).filter(id => !scoped || req.user.classIds?.includes(id));
  const classIds = scoped ? classes : null;
  let behavior = db.all('behavior_records').filter(r => r.studentId === student.id && (!scoped || classes.includes(r.classId)));
  if (req.user.role === ROLES.VERTRETUNG) behavior = behavior.filter(r => r.createdBy === req.user.id);
  if (req.user.role === ROLES.ELTERN) behavior = behavior.filter((r) => r.visibleToParent);
  else if (req.user.id === student.id) behavior = behavior.filter((r) => r.visibleToStudent);
  behavior = behavior
    .map((r) => ({
      id: r.id,
      category: r.category,
      categoryLabel: BEHAVIOR_CATEGORIES.find((c) => c.id === r.category)?.label || r.category,
      tone: r.tone,
      note: r.note,
      createdAt: r.createdAt,
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  res.json({
    student: {
      id: student.id,
      name: student.name,
      classNames: classes.map((c) => findClass(c)?.name).filter(Boolean),
    },
    showFamilyCode: isAdmin(req.user) || (req.user.role === ROLES.KLASSENLEHRER && classes.some(id => !isExtraClass(id))),
    attendance: attendanceStats(student.id, null, { withRecords: true, classIds, includeExtra: scoped && classes.every(isExtraClass) }),
    assignments: studentAssignments(student.id, classIds, true),
    behavior,
    viewerRole: req.user.role,
  });
});

// Live-Übersicht für HEUTE: grün/rot je Schüler + wer krank gemeldet und vom
// Lehrer bestätigt ist. Anders als /attendance-overview (volle Historie, nur
// Verwalter) darf hier auch der Klassensprecher der eigenen Klasse LESEND
// zugreifen – entlastet die Lehrkraft, ohne dass er selbst etwas ändern kann
// (Korrekturen bleiben Verwaltersache).
router.get('/classes/:id/today-status', requireAuth, (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  const isKlassensprecher = req.user.role === ROLES.KLASSENSPRECHER && (req.user.classIds || []).includes(klass.id);
  if (!canManageClass(req.user, klass.id) && !isKlassensprecher) return res.status(403).json({ error: 'Kein Zugriff' });

  const students = db.all('users').filter(u => activeStudentIn(u, klass.id));
  const session = db.all('sessions').find((s) => s.classId === klass.id && s.date === todayKey());
  const records = session ? db.all('attendance').filter((a) => a.sessionId === session.id) : [];
  const approved = approvedFor(klass.id, todayKey());
  const rows = students.map(s => {
    const rec = records.find(a => a.studentId === s.id);
    return {
      id: s.id, name: s.name, status: rec?.status || 'open',
      minutesLate: rec?.minutesLate ?? null, approved: approved.get(s.id) || [],
    };
  });
  res.json({ hasSession: Boolean(session), rows });
});

router.get('/classes/:id/attendance-overview', requireAuth, (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const overview = classAttendance(klass, req.query.schoolYear);
  if (!overview) return res.status(400).json({ error: 'Ungültiges Schuljahr' });
  res.json(overview);
});

function classAttendance(klass, year) {
  // Früheres Schuljahr (?schoolYear=2025): wer damals laut Klassenverlauf in der
  // Klasse war, und nur die Einträge dieser Klasse.
  const past = year && schoolYearWin(year);
  if (year && !past) return null;
  const win = past || schoolYearWin(schoolYearStart().slice(0, 4));
  const historical = win.from !== schoolYearStart();
  const today = todayKey();
  const lessons = db.all('sessions')
    .filter(x => x.classId === klass.id && x.date <= today && inWindow(x.date, win) && ['active', 'ended'].includes(x.status))
    .sort((a,b) => b.date.localeCompare(a.date) || String(b.scheduledStart).localeCompare(String(a.scheduledStart)));
  const bySession = new Map(lessons.map(x => [x.id, new Map()]));
  const recorded = new Set();
  for (const entry of db.all('attendance')) {
    if (entry.classId !== klass.id || !bySession.has(entry.sessionId)) continue;
    bySession.get(entry.sessionId).set(entry.studentId, entry);
    recorded.add(entry.studentId);
  }
  const history = new Map();
  for (const e of db.all('enrollments')) {
    if (!history.has(e.studentId)) history.set(e.studentId, []);
    if (e.classId === klass.id) history.get(e.studentId).push(e);
  }
  const rows = [];
  for (const student of db.all('users')) {
    if (!STUDENT_ROLES.includes(student.role)) continue;
    const { id, name, role } = student;
    const periods = history.get(id) ?? (homeClassId(student) === klass.id && student.createdAt && klass.kind !== 'extra'
      ? [{ from: student.createdAt.slice(0,10) }] : []);
    if (historical ? !recorded.has(id) && !periods.some(e => e.from <= win.to && (!e.to || e.to > win.from))
      : !activeStudentIn(student, klass.id)) continue;
    const days = lessons.map(lesson => {
      const entry = bySession.get(lesson.id).get(id);
      if (entry) return { status: entry.status, minutes: entry.status === 'late' ? entry.minutesLate || 0 : 0 };
      // Die damalige Liste hat Vorrang. Keine Fehlzeit aus einer fehlenden Buchung ableiten.
      const expected = lesson.expectedIds?.includes(id) ??
        periods.some(e => e.from <= lesson.date && (!e.to || e.to > lesson.date));
      if (!expected) return null;
      return { status: lesson.status === 'ended' ? 'missing' : 'open' };
    });
    const missing = days.filter(d => d?.status === 'missing').length;
    rows.push({ id, name, role, ...attendanceStats(id, win, { classId: klass.id, includeExtra: true, lessonMap: bySession }), days, missing });
  }
  return { rows, schoolYear: Number(win.from.slice(0,4)),
    lessons: lessons.map(({ date, scheduledStart }) => ({ date, scheduledStart })) };

}

// Klassenliste mit Kennzahlen (Verwalter/Leitung): Anwesenheit, offene Aufgaben,
// offene Strafen und negative Verhaltensvermerke je Schüler – für einen schnellen
// Überblick und Sprung ins Schülerprofil.
router.get('/classes/:id/roster', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });

  const students = db
    .all('users')
    .filter(u => activeStudentIn(u, klass.id));
  const assignments = db.all('assignments').filter(a => a.classId === klass.id && !a.archived);
  const submissions = db.all('submissions');
  const penalties = db.all('penalties').filter(p => p.classId === klass.id);
  const behavior = db.all('behavior_records').filter(b => b.classId === klass.id);
  const now = Date.now();

  const rows = students.map((s) => {
    const att = attendanceStats(s.id, null, { classId: klass.id, includeExtra: true });
    const attendanceRate = att.sessions ? Math.round(((att.present + att.late) / att.sessions) * 100) : null;

    let openAssignments = 0;
    let overdueAssignments = 0;
    let doneAssignments = 0;
    let totalAssignments = 0;
    for (const a of assignments) {
      if (!assignedTo(a, s)) continue;
      totalAssignments += 1;
      const sub = submissions.find((x) => x.assignmentId === a.id && x.studentId === s.id);
      const done = sub && ['submitted', 'passed'].includes(sub.status);
      if (done) { doneAssignments += 1; continue; }
      openAssignments += 1;
      const due = effectiveDue(a, s.id);
      if (due && new Date(due).getTime() < now) overdueAssignments += 1;
    }

    const openPen = penalties.filter((p) => p.studentId === s.id && p.status === 'approved');
    const penaltyMoney = openPen.filter((p) => p.type === 'money').reduce((x, p) => x + p.amount, 0);
    const penaltyPages = openPen.filter((p) => p.type === 'pages').reduce((x, p) => x + p.amount, 0);
    const negativeBehavior = behavior.filter((b) => b.studentId === s.id && b.tone === 'negative').length;

    return {
      id: s.id,
      name: s.name,
      role: s.role,
      attendanceRate,
      sessions: att.sessions,
      unexcused: att.unexcused,
      late: att.late,
      totalMinutesLate: att.totalMinutesLate,
      openAssignments,
      overdueAssignments,
      doneAssignments,
      totalAssignments,
      penaltyMoney,
      penaltyPages,
      negativeBehavior,
      lastSeenAt: s.lastSeenAt || null,
      // Nur für die Klassenlehrkraft sichtbar (nicht für Leitung/Admin/Klassensprecher):
      // "wer ist auf Probezeit" bleibt Sache des Lehrers, nicht Teil der allgemeinen Klassenliste.
      ...(TEACHING_ROLES.includes(req.user.role) ? { probation: Boolean(s.probation) } : {}),
    };
  });
  rows.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  res.json({ class: { id: klass.id, name: klass.name }, rows });
});

// Gesamte Koran-Schule alphabetisch (Leitung/Admin): wer ist in welcher
// Klasse, Online oder Präsenz, und wann zuletzt in der App.
router.get('/school/roster', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const classes = db.all('classes');
  const rows = db.all('users')
    .filter((u) => STUDENT_ROLES.includes(u.role) && u.status !== 'disabled' && (!req.user.isDemo || u.isDemo))
    .map((u) => {
      const cls = (u.classIds || []).map((c) => classes.find((x) => x.id === c)).filter(Boolean);
      const att = attendanceStats(u.id);
      return {
        id: u.id,
        name: u.name,
        role: u.role,
        classNames: cls.map((c) => c.name),
        classType: cls[0]?.type || null,
        status: u.status,
        attendanceRate: att.sessions ? Math.round(((att.present + att.late) / att.sessions) * 100) : null,
        lastSeenAt: u.lastSeenAt || null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  res.json({ rows });
});

// Schüler(in) aus der eigenen Klasse entfernen (nicht das ganze Konto
// löschen -- nur die Klassenmitgliedschaft). Bisher konnte nur Admin/Leitung
// Klassenmitgliedschaften ändern; die Klassenlehrkraft sollte das für die
// eigene Klasse direkt können, ohne den Umweg über die Verwaltung.
router.delete('/classes/:id/students/:studentId', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const student = findUserById(req.params.studentId);
  if (!student || !STUDENT_ROLES.includes(student.role)) return res.status(404).json({ error: 'Schüler nicht gefunden' });
  if (!(student.classIds || []).includes(klass.id)) return res.status(400).json({ error: 'Nicht Mitglied dieser Klasse' });
  if (isExtraClass(klass.id)) {
    student.classIds = student.classIds.filter((c) => c !== klass.id);
  } else {
    // Stammklasse: Wechsel und Austritt entscheiden nur Leitung und Administrator.
    if (!isAdmin(req.user)) return res.status(403).json({ error: 'Einen Schüler aus der Stammklasse nehmen oder versetzen können nur Leitung und Administrator.' });
    setHomeClass(student, null, { by: req.user.id, reason: 'left' });
  }
  db.commit();
  audit(req.user.id, 'class.student.remove', 'class', klass.id, { studentId: student.id, name: student.name }, null);
  res.json({ ok: true });
});

// Probezeit markieren/entfernen – NUR die Klassenlehrkraft/Vertretung der
// eigenen Klasse, nicht Admin/Leitung (soll bewusst nur in der Lehreransicht
// sichtbar/steuerbar sein, nicht in der allgemeinen Schülerliste).
router.post('/students/:id/probation', requireAuth, requireRole(TEACHING_ROLES), noSubstitute, (req, res) => {
  const target = findUserById(req.params.id);
  if (!target || !STUDENT_ROLES.includes(target.role)) return res.status(404).json({ error: 'Schüler nicht gefunden' });
  if (!(target.classIds || []).some((c) => canManageClass(req.user, c)))
    return res.status(403).json({ error: 'Kein Zugriff' });
  target.probation = Boolean(req.body?.probation);
  db.commit();
  audit(req.user.id, 'user.probation_toggle', 'user', target.id, null, { probation: target.probation });
  res.json({ ok: true, probation: target.probation });
});

// Pro Prozess maximal 200 Messungen je Bereich. Keine Texte, Konten, URLs
// oder IDs. Die Demo darf die Live-Messungen weder sehen noch verändern.
const recent = { messages: [], attendance: [], dashboard: [], homework: [], review: [], notifications: [] };
function serviceStats() {
  if (inSandbox()) return null;
  return Object.entries(recent).map(([name, rows]) => {
    const times = rows.map(r => r.ms).sort((a,b) => a-b);
    return { name, count: rows.length, conflicts: rows.filter(r => r.status === 409).length,
      errors: rows.filter(r => r.status >= 500).length, p95: times[Math.ceil(times.length * 0.95)-1] ?? null };
  });
}

// Schulweite Übersicht für die Leitung: Kennzahlen, offene Freigaben und eine
// Aufstellung je Klasse. Bündelt Anwesenheit, Strafen und Registrierungen.
router.get('/leadership/overview', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (_req, res) => {
  const users = db.all('users');
  const students = users.filter((u) => STUDENT_ROLES.includes(u.role));
  const classes = db.all('classes');
  const penalties = db.all('penalties');
  const openPen = penalties.filter((p) => p.status === 'approved');
  const rateOf = (s, classId) => {
    const a = attendanceStats(s.id, null, {classId, includeExtra: true});
    return a.sessions ? ((a.present + a.late) / a.sessions) * 100 : null;
  };

  // "students" zählt ALLE Schüler-Konten org-weit (auch ohne Klassenzuordnung,
  // z. B. frisch angelegt/noch nicht zugeteilt) -- das kann höher sein als die
  // Summe der Klassenlisten. unassignedStudents macht diese Differenz explizit
  // sichtbar, statt sie stillschweigend in der Gesamtzahl zu verstecken.
  const counts = {
    classes: classes.length,
    students: students.length,
    unassignedStudents: students.filter((s) => !(s.classIds || []).length).length,
    parents: users.filter((u) => u.role === ROLES.ELTERN).length,
    teachers: users.filter((u) => [ROLES.KLASSENLEHRER, ROLES.VERTRETUNG].includes(u.role)).length,
    pendingUsers: users.filter((u) => u.status === 'pending').length,
  };
  const penaltySummary = {
    pendingApprovals: penalties.filter((p) => p.status === 'pending').length,
    openCount: openPen.length,
    openMoney: openPen.filter((p) => p.type === 'money').reduce((x, p) => x + p.amount, 0),
    openPages: openPen.filter((p) => p.type === 'pages').reduce((x, p) => x + p.amount, 0),
  };
  const classRows = classes
    .map((c) => {
      const cs = students.filter((s) => (s.classIds || []).includes(c.id));
      const rates = cs.map(s => rateOf(s, c.id)).filter((r) => r !== null);
      const cids = new Set(cs.map((s) => s.id));
      const cp = openPen.filter((p) => p.classId === c.id && cids.has(p.studentId));
      return {
        id: c.id,
        name: c.name,
        students: cs.length,
        attendanceRate: rates.length ? Math.round(rates.reduce((a, b) => a + b, 0) / rates.length) : null,
        openMoney: cp.filter((p) => p.type === 'money').reduce((x, p) => x + p.amount, 0),
        openPages: cp.filter((p) => p.type === 'pages').reduce((x, p) => x + p.amount, 0),
        unexcused: cs.reduce((x, s) => x + attendanceStats(s.id, null, {classId: c.id, includeExtra: true}).unexcused, 0),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));

  const coverage = {
    unstaffed: classes.filter(c => c.active !== false && !boxMembers('klasse:' + c.id).length).map(c => c.name),
    undated: users.filter(u => u.role === ROLES.VERTRETUNG && activeAccount(u) && !u.validUntil).length,
  };
  res.json({ counts, penalties: penaltySummary, classes: classRows, coverage, diagnostics: serviceStats() });
});

// =============================================================================
// Kalender / Stundenplan
// =============================================================================

// Liefert Termine (Unterricht aus dem Klassen-Stundenplan + Hausaufgaben-Fristen)
// für einen Datumsbereich, rollenabhängig gefiltert.
// --- Gemeinsame Termine: Klasse / ganze Schule --------------------------------
// scope 'class': nur für diese Klasse (Schüler, Eltern, Lehrkräfte der Klasse);
//   anlegen/ändern/löschen NUR Lehrkräfte dieser Klasse. Der Klassensprecher
//   kann Termine vorschlagen (status 'pending'), die erst nach Bestätigung
//   durch eine Lehrkraft sichtbar werden. Leitung/Admin sehen Klassen-Termine
//   (farbig nach Klasse), mischen sich aber nicht ein (nur lesen).
// scope 'school': von Leitung/Admin, sichtbar für die ganze Schule.
const CLASS_COLORS = ['#2563EB', '#DB2777', '#D97706', '#7C3AED', '#0D9488', '#DC2626', '#4F46E5', '#65A30D'];
function classColor(classId) {
  const ids = db.all('classes').map((c) => c.id).sort();
  const i = Math.max(0, ids.indexOf(classId));
  return CLASS_COLORS[i % CLASS_COLORS.length];
}
const isClassTeacher = (user, classId) => TEACHING_ROLES.includes(user.role) && (user.classIds || []).includes(classId);
function viewerClassIds(user) {
  if (STUDENT_ROLES.includes(user.role) || TEACHING_ROLES.includes(user.role)) return user.classIds || [];
  if (user.role === ROLES.ELTERN) return familyClassIds(user);
  return null; // Leitung/Admin: alle
}
function addQuizDeadlines(user,add){
  for(const g of db.all('quiz_games')){
    if(g.mode!=='homework'||g.closed||!activeClass(g.classId))continue;
    const eligible=s=>activeStudentIn(s,g.classId)&&(!g.roster||g.roster.includes(s.id));
    if(eligible(user)||canManageClass(user,g.classId)&&visibleClasses(user).some(c=>c.id===g.classId))add(g,g.deadline);
    else if(user.role==='eltern')for(const id of user.childIds||[]){
      const child=findUserById(id);
      if(eligible(child))add({...g,id:g.id+'-'+id},g.deadline,child.name);
    }
  }
}

function canSeeSharedEvent(user, ev) {
  if (ev.scope === 'school') return true;
  if (ev.scope !== 'class') return ev.userId === user.id;
  if (ev.status === 'pending') return ev.userId === user.id || isClassTeacher(user, ev.classId);
  const ids = viewerClassIds(user);
  return ids === null || ids.includes(ev.classId);
}
function canEditSharedEvent(user, ev) {
  if (ev.scope === 'school') return isAdmin(user);
  if (ev.scope === 'class') return isClassTeacher(user, ev.classId) || (ev.status === 'pending' && ev.userId === user.id);
  return ev.userId === user.id;
}
function classAudienceIds(classId) {
  const users = db.all('users').filter((u) => u.status !== 'disabled');
  const students = users.filter((u) => STUDENT_ROLES.includes(u.role) && (u.classIds || []).includes(classId));
  const sIds = new Set(students.map((u) => u.id));
  const parents = users.filter((u) => u.role === ROLES.ELTERN && (u.childIds || []).some((c) => sIds.has(c)));
  const teachers = users.filter((u) => TEACHING_ROLES.includes(u.role) && (u.classIds || []).includes(classId));
  return [...students, ...parents, ...teachers].map((u) => u.id);
}
function announceSharedEvent(ev, actor, action='Neuer Termin') {
  const when = new Date(`${ev.date}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' });
  const time = ev.allDay ? '' : ev.startTime ? `, ${ev.startTime} Uhr` : '';
  const who = ev.scope === 'school' ? 'DBZ' : findClass(ev.classId)?.name || 'Klasse';
  const recipients = ev.scope === 'school'
    ? db.all('users').filter((u) => u.status !== 'disabled').map((u) => u.id)
    : classAudienceIds(ev.classId);
  notifyBatch(recipients.filter(id=>id!==actor.id&&activeAccount(findUserById(id))).map(userId=>({
    userId,type: 'event', level: 'info', title: `${action} (${who}): ${ev.title}`, body: `${when}${time}`, deepLink: '/kalender?datum='+ev.date, refId: ev.id,
  })));
}

// Ein gemeinsamer Schultag ersetzt alle regulären Stunden, auch bei Geschwistern.
function* lessonsFor(classes, from, to) {
  const active = classes.filter(c => c.active !== false);
  if (!active.length) return;
  for (let d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) {
    const date = localDateKey(d);
    if(schoolHoliday(date))continue;
    const shared = schoolDayOn(date);
    if (shared) {
      yield { date, id: shared.id, title: shared.title, startTime: shared.startTime, endTime: shared.endTime };
    } else {
      for (const c of active) if (c.weekday === d.getDay())
        yield { date, id: c.id, classId: c.id, title: c.name, startTime: c.startTime, endTime: c.endTime };
    }
  }
}

function lessonEvent({ date, title, startTime, endTime }) {
  return { date, type: 'lesson', title, time: `${startTime}–${endTime}` };
}

router.get('/calendar', requireAuth, (req, res) => {
  const from = (req.query.from || todayKey()).slice(0, 10);
  const to = (req.query.to || from).slice(0, 10);
  const fromD = new Date(`${from}T00:00:00`);
  let toD = new Date(`${to}T23:59:59`);
  // Sicherheitslimit: höchstens ~1 Jahr berechnen (für die Jahresansicht)
  const maxTo = new Date(fromD.getTime() + 372 * 86400000);
  if (toD > maxTo) toD = maxTo;

  const classes = visibleClasses(req.user);
  const events = [];

  const planned=timetable.events(req.user,fromD,toD);
  events.push(...planned);
  for (const lesson of lessonsFor(classes, fromD, toD)) {
    if(planned.some(x=>x.date===lesson.date&&x.classId===lesson.classId&&x.startTime===lesson.startTime&&x.endTime===lesson.endTime&&x.planKind==='lesson'))continue;
    const sess = lesson.classId && db.all('sessions').find(s => s.classId === lesson.classId && s.date === lesson.date);
    events.push({ ...lessonEvent(lesson), status: sess?.status || 'scheduled' });
  }

  // Hausaufgaben-Fristen
  const add = (a, due, who) => {
    if (a.archived || !due) return;
    const d = new Date(due);
    if (d < fromD || d > toD) return;
    events.push({
      date: schoolDate.format(d),
      type: 'deadline',
      title: who ? `${a.title} · ${who}` : a.title,
      time: schoolTime.format(d),
    });
  };
  if (STUDENT_ROLES.includes(req.user.role)) {
    db.all('assignments').filter((a) => assignedTo(a, req.user)).forEach((a) => add(a, effectiveDue(a, req.user.id)));
  } else if (req.user.role === ROLES.ELTERN) {
    (req.user.childIds || []).forEach((cid) => {
      const child = findUserById(cid);
      db.all('assignments').filter((a) => assignedTo(a, child)).forEach((a) => add(a, effectiveDue(a, cid), child?.name));
    });
  } else if (isClassManager(req.user)) {
    db.all('assignments').filter((a) => canManageClass(req.user, a.classId)).forEach((a) => add(a, a.dueAt));
  }

  addQuizDeadlines(req.user,add);
  // Persönliche Termine (nur eigene) sowie Klassen-/Schultermine inkl. Wiederholung
  for (const ev of db.all('events').filter((e) => canSeeSharedEvent(req.user, e))) {
    const shared = ev.scope === 'class' || ev.scope === 'school';
    for (const occ of expandEvent(ev, fromD, toD)) {
      events.push({
        id: ev.id,
        date: occ,
        type: shared ? ev.scope : 'personal',
        scope: ev.scope || 'personal',
        classId: ev.classId || null,
        className: ev.classId ? findClass(ev.classId)?.name || null : null,
        color: ev.scope === 'class' ? classColor(ev.classId) : null,
        status: ev.status || 'approved',
        editable: canEditSharedEvent(req.user, ev),
        canApprove: ev.scope === 'class' && ev.status === 'pending' && isClassTeacher(req.user, ev.classId),
        createdByName: shared ? (ev.createdByLabel || null) : null,
        reminders:ev.reminders || [], originalDate:ev.date,
        recurrence: ev.recurrence || null,
        title: ev.title,
        time: ev.allDay ? '' : [ev.startTime, ev.endTime].filter(Boolean).join('–'),
        startTime: ev.startTime || null,
        endTime: ev.endTime || null,
        allDay: !!ev.allDay,
        category: ev.category || 'other',
        note: ev.note || '',
        recurring: !!(ev.recurrence && ev.recurrence.freq),
      });
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
  res.json({ events });
});

// --- Persönliche Kalendertermine --------------------------------------------

const EVENT_CATS = ['exam', 'holiday', 'dbz', 'personal', 'school', 'work', 'sport', 'other'];

/** Expandiert einen Termin (inkl. Wiederholung) zu den Vorkommen im Bereich. */
function expandEvent(ev, fromD, toD) {
  const base = new Date(`${ev.date}T00:00:00`);
  const rec = ev.recurrence && ev.recurrence.freq ? ev.recurrence : null;
  const out = [];
  if (!rec) {
    if (base >= fromD && base <= toD) out.push(ev.date);
    return out;
  }
  const until = rec.until ? new Date(`${rec.until}T23:59:59`) : toD;
  const end = until < toD ? until : toD;
  let cap = 0;
  for (const d = new Date(base); d <= end && cap < 400; cap++) {
    if (d >= fromD) out.push(localDateKey(d));
    if (rec.freq === 'daily') d.setDate(d.getDate() + 1);
    else if (rec.freq === 'weekly') d.setDate(d.getDate() + 7);
    else if (rec.freq === 'monthly') d.setMonth(d.getMonth() + 1);
    else break;
  }
  return out;
}

function normalizeRecurrence(r) {
  if (r && ['daily', 'weekly', 'monthly'].includes(r.freq)) {
    return { freq: r.freq, until: /^\d{4}-\d{2}-\d{2}$/.test(r.until || '') ? r.until : null };
  }
  return null;
}

router.get('/events', requireAuth, (req, res) => {
  const list = db.all('events').filter((e) => e.userId === req.user.id).sort((a, b) => a.date.localeCompare(b.date));
  res.json({ events: list });
});

router.post('/events', requireAuth, (req, res) => {
  const { title, date, startTime, endTime, allDay, category, note, recurrence } = req.body || {};
  if (typeof title!=='string'||(note!=null&&typeof note!=='string')||(!allDay&&startTime&&endTime&&endTime<=startTime)||!validDay(date) || [startTime,endTime].some(t=>t&&!HHMM.test(t))) return res.status(400).json({error:'Ungültiger Termin'});
  const scope = ['class', 'school'].includes(req.body?.scope) ? req.body.scope : 'personal';
  if (!title || !title.trim()) return res.status(400).json({ error: 'Titel erforderlich' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return res.status(400).json({ error: 'Gültiges Datum erforderlich' });
  let classId = null;
  let status = 'approved';
  if (scope === 'school' && !isAdmin(req.user)) return res.status(403).json({ error: 'Schulweite Termine dürfen nur die DBZ-Leitung und die Systembetreuung eintragen' });
  if (scope === 'class') {
    classId = String(req.body?.classId || '');
    if (!findClass(classId)) return res.status(404).json({ error: 'Klasse nicht gefunden' });
    const isSprecher = req.user.role === ROLES.KLASSENSPRECHER && (req.user.classIds || []).includes(classId);
    if (!isClassTeacher(req.user, classId) && !isSprecher)
      return res.status(403).json({ error: 'Klassentermine dürfen nur die Lehrkräfte dieser Klasse eintragen' });
    if (isSprecher) status = 'pending';
  }
  const ev = {
    id: newId('evt'),
    userId: req.user.id,
    scope,
    classId,
    status,
    createdByLabel: scope === 'school' ? 'DBZ-Leitung' : scope === 'class' ? (status === 'pending' ? 'Klassensprecher' : 'Klassenleitung') : null,
    title: title.trim(),
    date,
    allDay: !!allDay,
    startTime: allDay ? null : startTime || null,
    endTime: allDay ? null : endTime || null,
    category: EVENT_CATS.includes(category) ? category : 'other',
    note: (note || '').trim(),
    reminders:reminderTimes(req.body.reminders),
    recurrence: normalizeRecurrence(recurrence),
    createdAt: new Date().toISOString(),
  };
  db.insert('events', ev);
  if (scope !== 'personal') audit(req.user.id, 'event.create', 'event', ev.id, null, { scope, classId, status });
  if (status === 'approved' && scope !== 'personal') announceSharedEvent(ev, req.user);
  if (status === 'pending') {
    classAudienceIds(classId).filter((id) => TEACHING_ROLES.includes(findUserById(id)?.role)).forEach((id) => notify(id, {
      type: 'event_proposal', level: 'warning', title: `Terminvorschlag vom Klassensprecher: ${ev.title}`, body: 'Bitte im Kalender bestätigen oder ablehnen.', deepLink: '/kalender', refId: ev.id,
    }));
  }
  res.json({ event: ev });
});

// Terminvorschlag des Klassensprechers bestätigen (wird dann für die Klasse
// sichtbar + alle werden benachrichtigt) oder ablehnen (wird gelöscht).
router.post('/events/:id/decide', requireAuth, (req, res) => {
  const ev = byId('events', req.params.id);
  if (!ev || ev.scope !== 'class' || ev.status !== 'pending') return res.status(404).json({ error: 'Kein offener Vorschlag' });
  if (!isClassTeacher(req.user, ev.classId)) return res.status(403).json({ error: 'Nur Lehrkräfte dieser Klasse' });
  const approve = req.body?.approve === true;
  if (approve) {
    ev.status = 'approved';
    ev.approvedBy = req.user.id;
    announceSharedEvent(ev, req.user);
  } else {
    const list = db.all('events');
    list.splice(list.indexOf(ev), 1);
  }
  notify(ev.userId, { type: 'event', level: approve ? 'info' : 'warning', title: approve ? `Dein Terminvorschlag wurde bestätigt: ${ev.title}` : `Dein Terminvorschlag wurde abgelehnt: ${ev.title}`, body: '', deepLink: '/kalender', refId: ev.id });
  db.commit();
  audit(req.user.id, approve ? 'event.approve' : 'event.reject', 'event', ev.id);
  res.json({ ok: true });
});

router.patch('/events/:id', requireAuth, (req, res) => {
  const ev = byId('events', req.params.id);
  if (!ev || !canSeeSharedEvent(req.user, ev)) return res.status(404).json({ error: 'Termin nicht gefunden' });
  if (!canEditSharedEvent(req.user, ev)) return res.status(403).json({ error: 'Diesen Termin darfst du nicht ändern' });
  const b = req.body || {};
  const updated={...ev,...b};
  const previous=JSON.stringify(ev);
  if ((!(b.allDay??ev.allDay)&&updated.startTime&&updated.endTime&&updated.endTime<=updated.startTime)||(b.date!==undefined && !validDay(b.date)) || [b.startTime,b.endTime].some(t=>t&&!HHMM.test(t))) return res.status(400).json({error:'Ungültiger Termin'});
  if (b.title !== undefined) ev.title = String(b.title).trim() || ev.title;
  if (b.date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(b.date)) ev.date = b.date;
  if (b.allDay !== undefined) ev.allDay = !!b.allDay;
  if (b.startTime !== undefined) ev.startTime = ev.allDay ? null : b.startTime || null;
  if (b.endTime !== undefined) ev.endTime = ev.allDay ? null : b.endTime || null;
  if (b.category !== undefined && EVENT_CATS.includes(b.category)) ev.category = b.category;
  if (b.note !== undefined) ev.note = String(b.note).trim();
  if (b.reminders !== undefined) ev.reminders=reminderTimes(b.reminders);
  if (b.recurrence !== undefined) ev.recurrence = normalizeRecurrence(b.recurrence);
  if (ev.status==='approved'&&['school','class'].includes(ev.scope)&&previous!==JSON.stringify(ev))announceSharedEvent(ev,req.user,'Termin geändert');
  db.commit();
  res.json({ event: ev });
});

router.delete('/events/:id', requireAuth, (req, res) => {
  const list = db.all('events');
  const idx = list.findIndex((e) => e.id === req.params.id && canSeeSharedEvent(req.user, e));
  if (idx < 0) return res.status(404).json({ error: 'Termin nicht gefunden' });
  if (!canEditSharedEvent(req.user, list[idx])) return res.status(403).json({ error: 'Diesen Termin darfst du nicht löschen' });
  const [removed] = list.splice(idx, 1);
  const notes = db.all('notifications');
  for (let i = notes.length - 1; i >= 0; i--) if (notes[i].refId === removed.id) notes.splice(i, 1);
  db.commit();
  if(removed.status==='approved'&&['school','class'].includes(removed.scope))announceSharedEvent(removed,req.user,'Termin abgesagt');
  if (removed.scope && removed.scope !== 'personal') audit(req.user.id, 'event.delete', 'event', removed.id, { title: removed.title, scope: removed.scope }, null);
  res.json({ ok: true });
});

// --- iCal-Abo: Kalender in Apple/Google/Samsung abonnieren -------------------
// Ein geheimer, pro Nutzer eigener Link liefert einen .ics-Feed. Kalender-Apps
// können keine Cookies senden, darum steckt die Berechtigung im Token (wie bei
// Google/Apple). Der Link ist rotierbar.

function icsEscape(s) {
  return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
// „Floating" lokale Zeit: die Kalender-App zeigt sie in der Zeitzone des Nutzers
// (für uns Europe/Berlin). So stimmen die Unterrichtszeiten ohne UTC-Umrechnung.
function icsLocal(dateKey, time) {
  const [h, m] = String(time || '00:00').split(':');
  return `${String(dateKey).replace(/-/g, '')}T${String(h).padStart(2, '0')}${String(m || '00').padStart(2, '0')}00`;
}
const icsDate = (dateKey) => String(dateKey).replace(/-/g, '');
const icsStamp = () => new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

function buildCalendarIcs(user) {
  const today = new Date();
  const fromD = new Date(today.getTime() - 30 * 86400000);
  const toD = new Date(today.getTime() + 180 * 86400000);
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//DBZ-App//Kalender//DE',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:DBZ – ${icsEscape(user.name)}`, 'X-WR-TIMEZONE:Europe/Berlin',
  ];
  const push = ({ uid, start, end, allDay, summary, desc }) => {
    lines.push('BEGIN:VEVENT', `UID:${uid}@dbz-app`, `DTSTAMP:${icsStamp()}`);
    if (allDay) {
      lines.push(`DTSTART;VALUE=DATE:${start}`);
      if (end) lines.push(`DTEND;VALUE=DATE:${end}`);
    } else {
      lines.push(`DTSTART:${start}`);
      if (end) lines.push(`DTEND:${end}`);
    }
    lines.push(`SUMMARY:${icsEscape(summary)}`);
    if (desc) lines.push(`DESCRIPTION:${icsEscape(desc)}`);
    lines.push('END:VEVENT');
  };

  const classes = visibleClasses(user);
  const planned=timetable.events(user,fromD,toD);
  for(const x of planned)push({uid:'plan-'+x.planId,start:icsLocal(x.date,x.startTime),end:icsLocal(x.date,x.endTime),summary:x.className+' · '+x.title});
  for (const l of lessonsFor(classes, fromD, toD)) {
    if(planned.some(x=>x.date===l.date&&x.classId===l.classId&&x.startTime===l.startTime&&x.endTime===l.endTime&&x.planKind==='lesson'))continue;
    push({ uid: `lesson-${l.id}-${l.date}`, start: icsLocal(l.date, l.startTime), end: icsLocal(l.date, l.endTime), summary: `Unterricht: ${l.title}` });
  }
  // Persönliche Termine sowie Klassen-/Schultermine (inkl. Wiederholung)
  for (const ev of db.all('events').filter((e) => canSeeSharedEvent(user, e) && e.status !== 'pending')) {
    for (const occ of expandEvent(ev, fromD, toD)) {
      if (ev.allDay) push({ uid: `ev-${ev.id}-${occ}`, start: icsDate(occ), allDay: true, summary: ev.title, desc: ev.note });
      else push({ uid: `ev-${ev.id}-${occ}`, start: icsLocal(occ, ev.startTime), end: ev.endTime ? icsLocal(occ, ev.endTime) : undefined, summary: ev.title, desc: ev.note });
    }
  }
  // Hausaufgaben-Fristen (Ganztagestermin, Uhrzeit im Titel)
  const addDue = (a, due, who) => {
    if (a.archived || !due) return;
    const d = new Date(due);
    if (d < fromD || d > toD) return;
    const t = d.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
    push({ uid: `due-${a.id}-${who || 'me'}`, start: icsDate(schoolDate.format(d)), allDay: true, summary: `Frist ${t}: ${a.title}${who ? ' · ' + who : ''}` });
  };
  if (STUDENT_ROLES.includes(user.role)) db.all('assignments').filter((a) => assignedTo(a, user)).forEach((a) => addDue(a, effectiveDue(a, user.id)));
  else if (user.role === ROLES.ELTERN) (user.childIds || []).forEach((cid) => { const ch = findUserById(cid); db.all('assignments').filter((a) => assignedTo(a, ch)).forEach((a) => addDue(a, effectiveDue(a, cid), ch?.name)); });
  else if (isClassManager(user)) db.all('assignments').filter((a) => canManageClass(user, a.classId)).forEach((a) => addDue(a, a.dueAt));

  addQuizDeadlines(user,addDue);
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function calendarUrls(req) {
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0];
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const https = `${proto}://${host}/api/calendar/${req.user.calendarToken}.ics`;
  return { url: https, webcal: https.replace(/^https?:/, 'webcal:') };
}

// Abo-Link anzeigen (erzeugt bei Bedarf ein Token).
router.get('/me/calendar-token', requireAuth, (req, res) => {
  if (!req.user.calendarToken) { req.user.calendarToken = 'cal_' + crypto.randomBytes(18).toString('base64url'); db.commit(); }
  res.json(calendarUrls(req));
});

// Neues Token erzeugen – alte Abos werden ungültig.
router.post('/me/calendar-token/rotate', requireAuth, (req, res) => {
  req.user.calendarToken = 'cal_' + crypto.randomBytes(18).toString('base64url');
  db.commit();
  audit(req.user.id, 'calendar.token_rotate', 'user', req.user.id);
  res.json(calendarUrls(req));
});

// Öffentlicher .ics-Feed (kein Login – Berechtigung steckt im geheimen Token).
router.get('/calendar/:token', (req, res) => {
  const token = String(req.params.token).replace(/\.ics$/i, '');
  const user = token && token.startsWith('cal_')
    ? db.all('users').find((u) => u.calendarToken === token)
    : null;
  if (!activeAccount(user)) return res.status(404).type('text/plain').send('Nicht gefunden');
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="dbz-kalender.ics"');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(buildCalendarIcs(user));
});

// =============================================================================
// Abwesenheitsanträge
// =============================================================================

router.get('/absence-reasons', requireAuth, (_req, res) => res.json({ reasons: ABSENCE_REASONS }));

function absenceFamily(item) {
  const parents = db.all('users').filter((u) => u.role === ROLES.ELTERN && u.status === 'active'
    && u.childIds?.includes(item.studentId));
  return [item.studentId, ...parents.map((p) => p.id)];
}

router.post('/absence-requests', requireAuth, (req, res) => {
  const { studentId, classId, requestType, reasonCategory, comment, sessionDate } = req.body || {};
  // Echte inhaltliche Mindestlänge statt reiner Zeichenzahl (sonst reicht eine
  // Grußformel als Lückenfüller, ohne dass eine echte Begründung dasteht).
  if (!comment || meaningfulContentWords(comment) < ABSENCE_REASON_MIN_WORDS)
    return res.status(400).json({ error: `Bitte kurz begründen, was los ist (mindestens ${ABSENCE_REASON_MIN_WORDS} aussagekräftige Wörter, Grußformeln zählen nicht mit).` });
  // Schüler stellt für sich; Eltern für ihr Kind.
  let targetStudentId = req.user.id;
  if (req.user.role === ROLES.ELTERN) {
    if (!(req.user.childIds || []).includes(studentId))
      return res.status(403).json({ error: 'Kein verknüpftes Kind' });
    targetStudentId = studentId;
  } else if (!STUDENT_ROLES.includes(req.user.role)) {
    return res.status(403).json({ error: 'Nur Schüler oder Eltern können Anträge stellen' });
  }
  const student = findUserById(targetStudentId);
  if (!student) return res.status(404).json({ error: 'Schüler nicht gefunden' });
  const cid = classId || homeClassId(student);
  if (!cid) return res.status(400).json({ error: 'Keine Klasse zugeordnet' });
  // Nur an die EIGENE Klasse: sonst bekämen fremde Lehrkräfte die Meldung.
  if (!(student.classIds || []).includes(cid)) return res.status(403).json({ error: 'Diese Klasse gehört nicht zu diesem Schüler' });
  const valid = ['absent', 'late', 'leave_early', 'other'];
  if (!valid.includes(requestType)) return res.status(400).json({ error: 'Ungültiger Antragstyp' });

  const day = sessionDate || todayKey();
  if (typeof day !== 'string' || !DATE_RE.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day)
    return res.status(400).json({ error: 'Ungültiges Datum' });
  const duplicate = db.all('absence_requests').find((r) =>
    r.studentId === targetStudentId && r.classId === cid && r.requestType === requestType &&
    r.status !== 'rejected' && (r.sessionDate || localDateKey(new Date(r.createdAt))) === day);
  if (duplicate) return res.status(409).json({ error: 'Für diesen Tag liegt bereits eine solche Meldung vor. Siehe „Meine Meldungen“.', requestId: duplicate.id });

  const reqItem = {
    id: newId('absreq'),
    studentId: targetStudentId,
    studentName: student.name,
    classId: cid,
    requestType,
    reasonCategory: reasonCategory || 'sonstiges',
    comment: comment || '',
    sessionDate: day,
    status: 'pending',
    decidedBy: null,
    decidedAt: null,
    createdAt: new Date().toISOString(),
  };
  db.insert('absence_requests', reqItem);
  // Verwalter der Klasse benachrichtigen.
  db.all('users')
    .filter((u) => canDecideForClass(u, cid) && activeAccount(u))
    .forEach((t) =>
      notify(t.id, {
        type: 'absence_pending', refId: reqItem.id,
        level: 'warning',
        title: student.name,
        body: 'Abwesenheit gemeldet – wartet auf deine Entscheidung',
        deepLink: `/entschuldigungen?antrag=${reqItem.id}`,
      }),
    );
  res.json({ request: reqItem });
});

router.get('/absence-requests', requireAuth, (req, res) => {
  let list = db.all('absence_requests');
  if (STUDENT_ROLES.includes(req.user.role)) {
    list = thisYearFor(req.user, list.filter((r) => r.studentId === req.user.id), (r) => r.createdAt);
  } else if (req.user.role === ROLES.ELTERN) {
    list = thisYearFor(req.user, list.filter((r) => (req.user.childIds || []).includes(r.studentId)), (r) => r.createdAt);
  } else if (isClassManager(req.user)) {
    list = list.filter((r) => canManageClass(req.user, r.classId));
    // Zähler: wie oft war der Schüler insgesamt schon abwesend – Kontext für die Entscheidung.
    list = list.map((r) => {
      const recs = db.all('attendance').filter((a) => a.studentId === r.studentId);
      const absences = recs.filter((a) => a.status === 'excused' || a.status === 'unexcused').length;
      const requestCount = db.all('absence_requests').filter((x) => x.studentId === r.studentId).length;
      return {
        ...r,
        className: findClass(r.classId)?.name || 'Ohne Klasse',
        studentAbsences: absences,
        studentAbsenceRequests: requestCount,
        // Leitung/Admin: nur ansehen, nicht entscheiden.
        readOnly: !canDecideForClass(req.user, r.classId),
      };
    }).map((r) => (r.readOnly
      // Leitung/Admin sehen nur DASS und WIE jemand entschuldigt ist -- der
      // Freitext und die Rückfragen bleiben zwischen Familie und Lehrkraft.
      ? { ...r, comment: '', comments: [] }
      : r));
  } else {
    list = [];
  }
  // pending zuerst, dann nach Datum
  list = [...list].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
    return b.createdAt.localeCompare(a.createdAt);
  });
  res.json({ requests: list });
});

router.post('/absence-requests/:id/decide', requireAuth, (req, res) => {
  const item = byId('absence_requests', req.params.id);
  if (!item) return res.status(404).json({ error: 'Antrag nicht gefunden' });
  if (cannotAssess(req.user,item.studentId)) return res.status(403).json(independent);
  // Entscheiden darf NUR die Lehrkraft der Klasse -- Leitung/Admin sehen die
  // Anträge, haben aber bewusst keinen Einfluss auf die Entscheidung.
  if (!canDecideForClass(req.user, item.classId)) return res.status(403).json({ error: 'Über Entschuldigungen entscheidet die Klassenlehrkraft' });
  const { decision } = req.body || {};
  const map = { approve: 'approved', reject: 'rejected', needs_info: 'needs_info' };
  if (!Object.hasOwn(map, decision)) return res.status(400).json({ error: 'Ungültige Entscheidung' });
  if (item.status !== 'pending' || (item.revision ?? 0) !== (req.body?.revision ?? 0))
    return res.status(409).json({ error: 'Dieser Antrag wurde inzwischen bearbeitet. Bitte den aktuellen Stand prüfen.' });
  const before = { status: item.status };
  item.revision = (item.revision ?? 0) + 1;
  item.status = map[decision];
  const lesson=db.all('sessions').find(s=>s.classId===item.classId && s.date===item.sessionDate);
  const entry=lesson && db.all('attendance').find(a=>a.sessionId===lesson.id && a.studentId===item.studentId);
  if(lesson && (item.requestType==='absent' || item.requestType==='late')){
    const next=item.status==='approved' && item.requestType==='absent'?'excused':'unexcused';
    if(entry && item.status==='approved' && ((item.requestType==='absent'&&entry.status==='unexcused') || (item.requestType==='late'&&entry.lateUnexcused))){
      const prior={status:entry.status,lateUnexcused:entry.lateUnexcused};
      if(item.requestType==='absent') entry.status='excused';
      entry.lateUnexcused=false;
      entry.revision=(entry.revision||0)+1;
      entry.updatedAt=new Date().toISOString();
      entry.confirmedBy=req.user.id;
      entry.source='decision';
      audit(req.user.id,'attendance.reconcile','attendance',entry.id,prior,{requestId:item.id,status:entry.status});
    } else if(!entry && lesson.status==='ended' && lesson.expectedIds?.includes(item.studentId) && ['approved','rejected'].includes(item.status)){
      db.all('attendance').push({id:newId('att'),sessionId:lesson.id,classId:item.classId,studentId:item.studentId,status:next,minutesLate:0,source:'decision',updatedAt:new Date().toISOString()});
    }
  }
  item.decidedBy = req.user.id;
  item.decidedAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'absence.decide', 'absence_request', item.id, before, { status: item.status });
  absenceFamily(item).forEach((id) => notify(id, {
    type: 'absence_decided', refId: item.id,
    level: decision === 'approve' ? 'info' : 'warning',
    title: `Abwesenheit · ${item.studentName}`,
    body:
      decision === 'approve'
        ? 'Deine Abwesenheit wurde genehmigt.'
        : decision === 'reject'
          ? 'Deine Abwesenheit wurde abgelehnt.'
          : 'Zu deiner Abwesenheit gibt es eine Rückfrage.',
    deepLink: '/abwesenheit',
  }));
  res.json({ ok: true, status: item.status });
});

// Rückfrage-Antwort direkt in der App statt außerhalb (WhatsApp/Telefon) klären
// zu müssen. Antwortet die Familie auf eine Rückfrage, geht der Antrag
// automatisch zurück auf "offen", damit die Lehrkraft erneut entscheidet.
router.post('/absence-requests/:id/comments', requireAuth, (req, res) => {
  const item = byId('absence_requests', req.params.id);
  if (!item) return res.status(404).json({ error: 'Antrag nicht gefunden' });
  const isOwner = item.studentId === req.user.id;
  const isParent = req.user.role === ROLES.ELTERN && (req.user.childIds || []).includes(item.studentId);
  const isManager = canDecideForClass(req.user, item.classId);
  if (!isOwner && !isParent && !isManager) return res.status(403).json({ error: 'Kein Zugriff' });

  const body = (req.body?.body || '').trim();
  if (!body) return res.status(400).json({ error: 'Text erforderlich' });
  const comment = { id: newId('arc'), authorId: req.user.id, authorName: req.user.name, isManager, body, createdAt: new Date().toISOString() };
  item.comments = item.comments || [];
  item.comments.push(comment);
  item.revision = (item.revision ?? 0) + 1;
  if (!isManager && item.status === 'needs_info') {
    item.status = 'pending';
    item.decidedBy = null;
    item.decidedAt = null;
  }
  db.commit();
  audit(req.user.id, 'absence.comment', 'absence_request', item.id);
  const recipients = isManager ? absenceFamily(item) : db.all('users').filter((u) => canDecideForClass(u, item.classId) && activeAccount(u)).map((u) => u.id);
  recipients.forEach((id) => notify(id, {
    type: 'absence_decided', refId: item.id, level: 'info',
    title: isManager ? 'Rückfrage zu deiner Abwesenheit' : 'Antwort auf Rückfrage',
    body: `Neue Nachricht zur Abwesenheit von ${item.studentName}.`,
    deepLink: isManager ? '/abwesenheit' : `/entschuldigungen?antrag=${item.id}`,
  }));
  res.json({ ok: true, request: item });
});

// =============================================================================
// Hausaufgaben
// =============================================================================

router.get('/subjects', requireAuth, (_req, res) => res.json({ subjects: SUBJECTS }));

const ASSIGNMENT_TYPES = ['audio', 'text', 'file', 'quran', 'mixed'];
function createAssignment(actor, { classId, title, description, subjectId, type, dueAt, targetStudentIds }, extra = {}) {
  const a = {
    id: newId('asg'),
    classId,
    subjectId: findSubject(subjectId) ? subjectId : null,
    title: title.trim(),
    description: description || '',
    type: ASSIGNMENT_TYPES.includes(type) ? type : 'mixed',
    opensAt: new Date().toISOString(),
    dueAt: dueAt || null,
    targetType: targetStudentIds?.length ? 'students' : 'class',
    targetStudentIds: targetStudentIds || [],
    createdBy: actor.id,
    createdAt: new Date().toISOString(),
    ...extra,
  };
  db.insert('assignments', a);
  // Zielschüler (Pflicht-Benachrichtigung inkl. Push) informieren.
  notifyBatch(targetsFor(a).map(userId => ({
    userId,
    type: 'assignment_new',
    level: 'info',
    title: 'Neue Hausaufgabe',
    body: `${a.title}${a.dueAt ? ` · bis ${new Date(a.dueAt).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })}` : ''}`,
    deepLink: `/aufgaben/${a.id}`,
    refId: a.id,
  })));
  audit(actor.id, 'assignment.create', 'assignment', a.id);
  return a;
}

router.post('/assignments', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const body = req.body || {};
  if (!canManageClass(req.user, body.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  if (!body.title || !body.title.trim()) return res.status(400).json({ error: 'Titel ist erforderlich' });
  if (body.dueAt && Number.isNaN(new Date(body.dueAt).getTime())) return res.status(400).json({ error: 'Ungültige Frist' });
  // Einzelne Zielschüler müssen zur Klasse gehören.
  if (body.targetStudentIds !== undefined && body.targetStudentIds !== null) {
    if (!Array.isArray(body.targetStudentIds)) return res.status(400).json({ error: 'Ungültige Auswahl der Schüler' });
    const inClass = new Set(db.all('users').filter((u) => STUDENT_ROLES.includes(u.role) && (u.classIds || []).includes(body.classId)).map((u) => u.id));
    if (body.targetStudentIds.some((id) => !inClass.has(id))) return res.status(400).json({ error: 'Mindestens ein ausgewählter Schüler gehört nicht zu dieser Klasse' });
  }
  res.json({ assignment: createAssignment(req.user, body) });
});

// --- Hausaufgabe nachträglich bearbeiten (z. B. Tippfehler, falsche Frist) ----
// Übernimmt nur erlaubte Felder; benachrichtigt die Schüler, wenn sich etwas
// für sie Sichtbares geändert hat. Abgaben bleiben unverändert erhalten.
const EDITABLE_FIELDS = ['title', 'description', 'subjectId', 'type', 'dueAt'];
function cleanAssignmentEdits(edits = {}) {
  const out = {};
  if (edits.title !== undefined) {
    const t = String(edits.title || '').trim();
    if (!t) throw Object.assign(new Error('Titel ist erforderlich'), { status: 400 });
    out.title = t;
  }
  if (edits.description !== undefined) out.description = String(edits.description || '');
  if (edits.subjectId !== undefined) out.subjectId = findSubject(edits.subjectId) ? edits.subjectId : null;
  if (edits.type !== undefined) {
    if (!ASSIGNMENT_TYPES.includes(edits.type)) throw Object.assign(new Error('Ungültige Art'), { status: 400 });
    out.type = edits.type;
  }
  if (edits.dueAt !== undefined) {
    if (edits.dueAt && Number.isNaN(new Date(edits.dueAt).getTime())) throw Object.assign(new Error('Ungültige Frist'), { status: 400 });
    out.dueAt = edits.dueAt ? new Date(edits.dueAt).toISOString() : null;
  }
  return out;
}
function applyAssignmentEdits(actor, a, edits) {
  const before = {};
  const changed = EDITABLE_FIELDS.filter((k) => edits[k] !== undefined && (edits[k] ?? null) !== (a[k] ?? null));
  if (!changed.length) return [];
  changed.forEach((k) => { before[k] = a[k] ?? null; a[k] = edits[k]; });
  a.updatedAt = new Date().toISOString();
  a.updatedBy = actor.id;
  db.commit();
  audit(actor.id, 'assignment.update', 'assignment', a.id, before, Object.fromEntries(changed.map((k) => [k, a[k]])));
  const parts = [];
  if (changed.includes('dueAt')) parts.push(a.dueAt ? `neue Frist: ${new Date(a.dueAt).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' })}` : 'keine Frist mehr');
  if (changed.some((k) => k !== 'dueAt')) parts.push('Inhalt aktualisiert');
  notifyBatch(targetsFor(a).map(userId => ({
    userId, type: 'assignment_updated', level: 'info', title: `Hausaufgabe geändert: ${a.title}`,
    body: parts.join(' · '), deepLink: `/aufgaben/${a.id}`, refId: a.id,
  })));
  return changed;
}

router.patch('/assignments/:id', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const a = byId('assignments', req.params.id);
  if (!a) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
  if (!canManageClass(req.user, a.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  try {
    if (a.archived) return res.status(409).json({ error: 'Diese Aufgabe wurde archiviert.' });
    const changed = applyAssignmentEdits(req.user, a, cleanAssignmentEdits(req.body || {}));
    res.json({ assignment: a, changed });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// Klassensprecher: Korrektur an einer bestehenden Hausaufgabe vorschlagen.
// Wirksam erst, wenn eine Lehrkraft der Klasse sie bestätigt.
router.post('/assignments/:id/change-proposal', requireAuth, requireRole(ROLES.KLASSENSPRECHER), (req, res) => {
  const a = byId('assignments', req.params.id);
  if (!a) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
  if (!assignedTo(a, req.user)) return res.status(403).json({ error: 'Nur für eigene Aufgaben' });
  if (a.archived) return res.status(409).json({ error: 'Diese Aufgabe wurde archiviert.' });
  let changes;
  try { changes = cleanAssignmentEdits(req.body || {}); } catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
  Object.keys(changes).forEach((k) => { if ((changes[k] ?? null) === (a[k] ?? null)) delete changes[k]; });
  const note = String(req.body?.note || '').trim().slice(0, 500);
  if (!Object.keys(changes).length && !note) return res.status(400).json({ error: 'Keine Änderung angegeben' });
  // Ein offener Änderungsvorschlag pro Aufgabe und Klassensprecher – ein neuer ersetzt den alten.
  db.all('assignment_proposals')
    .filter((x) => x.kind === 'edit' && x.assignmentId === a.id && x.proposedBy === req.user.id && x.status === 'pending')
    .forEach((x) => { x.status = 'replaced'; });
  const p = {
    id: newId('aprop'), kind: 'edit', assignmentId: a.id, classId: a.classId, title: changes.title || a.title,
    changes, note, proposedBy: req.user.id, proposedByName: req.user.name, status: 'pending', createdAt: new Date().toISOString(),
  };
  db.insert('assignment_proposals', p);
  classManagersOfClasses([a.classId]).filter((u) => TEACHING_ROLES.includes(u.role)).forEach((u) => notify(u.id, {
    type: 'assignment_proposal', level: 'warning', title: `Korrekturvorschlag vom Klassensprecher: ${a.title}`,
    body: 'Bitte unter „Aufgaben" übernehmen oder ablehnen.', deepLink: '/aufgaben', refId: p.id,
  }));
  res.json({ proposal: p });
});

// --- Aufgaben-Vorschläge des Klassensprechers ---------------------------------
// Getrennt von echten Aufgaben gespeichert: ein unbestätigter Vorschlag zählt
// nirgends (Statistik, Klassenliste, Schüleransicht). Erst die Lehrkraft macht
// daraus per Bestätigung eine echte Aufgabe (optional mit Änderungen).
router.post('/assignment-proposals', requireAuth, requireRole(ROLES.KLASSENSPRECHER), (req, res) => {
  const { classId, title, description, subjectId, type, dueAt } = req.body || {};
  if (!(req.user.classIds || []).includes(classId)) return res.status(403).json({ error: 'Nur für die eigene Klasse' });
  if (!title || !title.trim()) return res.status(400).json({ error: 'Titel ist erforderlich' });
  const p = {
    id: newId('aprop'), classId, title: title.trim(), description: description || '', subjectId: subjectId || null,
    type: ASSIGNMENT_TYPES.includes(type) ? type : 'mixed', dueAt: dueAt || null,
    proposedBy: req.user.id, proposedByName: req.user.name, status: 'pending', createdAt: new Date().toISOString(),
  };
  db.insert('assignment_proposals', p);
  classManagersOfClasses([classId]).filter((u) => TEACHING_ROLES.includes(u.role)).forEach((u) => notify(u.id, {
    type: 'assignment_proposal', level: 'warning', title: `Aufgabenvorschlag vom Klassensprecher: ${p.title}`,
    body: 'Bitte unter „Aufgaben" bestätigen oder ablehnen.', deepLink: '/aufgaben', refId: p.id,
  }));
  res.json({ proposal: p });
});

router.get('/assignment-proposals', requireAuth, (req, res) => {
  let list = db.all('assignment_proposals').filter((p) => p.status === 'pending');
  if (req.user.role === ROLES.KLASSENSPRECHER) list = list.filter((p) => p.proposedBy === req.user.id);
  else if (TEACHING_ROLES.includes(req.user.role)) list = list.filter((p) => (req.user.classIds || []).includes(p.classId));
  else list = [];
  res.json({ proposals: list.map((p) => {
    const a = p.kind === 'edit' ? byId('assignments', p.assignmentId) : null;
    return { ...p, className: findClass(p.classId)?.name || null, ...(a ? { current: Object.fromEntries(EDITABLE_FIELDS.map((k) => [k, a[k] ?? null])) } : {}) };
  }) });
});

router.post('/assignment-proposals/:id/decide', requireAuth, (req, res) => {
  const p = byId('assignment_proposals', req.params.id);
  if (!p || p.status !== 'pending') return res.status(404).json({ error: 'Kein offener Vorschlag' });
  if (!(TEACHING_ROLES.includes(req.user.role) && (req.user.classIds || []).includes(p.classId)))
    return res.status(403).json({ error: 'Nur Lehrkräfte dieser Klasse' });
  const approve = req.body?.approve === true;
  if (p.kind === 'edit') {
    const a = byId('assignments', p.assignmentId);
    if (approve && !a) return res.status(404).json({ error: 'Die Aufgabe gibt es nicht mehr' });
    if (approve && (a.archived || !assignedTo(a, findUserById(p.proposedBy))))
      return res.status(409).json({ error: 'Die Aufgabe oder die Zuordnung hat sich geändert.' });
    let changed = [];
    if (approve) {
      try { changed = applyAssignmentEdits(req.user, a, cleanAssignmentEdits({ ...p.changes, ...(req.body?.edits || {}) })); }
      catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    }
    p.status = approve ? 'approved' : 'rejected';
    p.decidedBy = req.user.id;
    p.decidedAt = new Date().toISOString();
    notify(p.proposedBy, {
      type: 'assignment_proposal', level: approve ? 'info' : 'warning',
      title: approve ? `Deine Korrektur wurde übernommen: ${a?.title || p.title}` : `Deine Korrektur wurde abgelehnt: ${a?.title || p.title}`,
      body: '', deepLink: a ? `/aufgaben/${a.id}` : '/aufgaben', refId: p.id,
    });
    db.commit();
    audit(req.user.id, approve ? 'assignment_change.approve' : 'assignment_change.reject', 'assignment_proposal', p.id);
    return res.json({ ok: true, assignment: a || null, changed });
  }
  p.status = approve ? 'approved' : 'rejected';
  p.decidedBy = req.user.id;
  p.decidedAt = new Date().toISOString();
  let assignment = null;
  if (approve) {
    const edits = req.body?.edits || {};
    assignment = createAssignment(req.user, {
      classId: p.classId,
      title: String(edits.title || p.title),
      description: edits.description ?? p.description,
      subjectId: edits.subjectId ?? p.subjectId,
      type: edits.type || p.type,
      dueAt: edits.dueAt ?? p.dueAt,
    }, { proposedBy: p.proposedBy });
    p.assignmentId = assignment.id;
  }
  notify(p.proposedBy, {
    type: 'assignment_proposal', level: approve ? 'info' : 'warning',
    title: approve ? `Dein Aufgabenvorschlag wurde bestätigt: ${p.title}` : `Dein Aufgabenvorschlag wurde abgelehnt: ${p.title}`,
    body: '', deepLink: '/aufgaben', refId: p.id,
  });
  db.commit();
  audit(req.user.id, approve ? 'assignment_proposal.approve' : 'assignment_proposal.reject', 'assignment_proposal', p.id);
  res.json({ ok: true, assignment });
});

// Aufgabe endgültig löschen -- z. B. alte Test-Einträge, die fälschlich als
// "offen" in der Klassenliste/beim Schüler mitgezählt werden. Nur die
// erstellende Lehrkraft oder Admin/Leitung dürfen löschen (gleiches Muster
// wie DELETE /materials/:id). Zugehörige Abgaben werden mitgelöscht, damit
// nichts verwaist zurückbleibt.
// Endgültig löschen: die Aufgabe verschwindet komplett -- samt Abgaben,
// Bewertungen und Fristverlängerungen, sie zählt nirgends mehr (als hätte es
// sie nie gegeben). Jede Lehrkraft der Klasse darf das (nicht nur die
// erstellende -- sonst blieben z. B. Aufgaben ehemaliger/Test-Konten für
// immer stehen).
function deleteAssignmentCascade(a) {
  const list = db.all('assignments');
  const idx = list.findIndex((x) => x.id === a.id);
  if (idx >= 0) list.splice(idx, 1);
  trashFilesOf(a);
  const subs = db.all('submissions');
  const removedSubIds = new Set();
  for (let i = subs.length - 1; i >= 0; i--) {
    if (subs[i].assignmentId !== a.id) continue;
    removedSubIds.add(subs[i].id);
    trashFilesOf(subs[i]);
    subs.splice(i, 1);
  }
  const reviews = db.all('reviews');
  for (let i = reviews.length - 1; i >= 0; i--) if (removedSubIds.has(reviews[i].submissionId)) { trashFilesOf(reviews[i]); reviews.splice(i, 1); }
  const exts = db.all('extensions');
  for (let i = exts.length - 1; i >= 0; i--) if (exts[i].assignmentId === a.id) exts.splice(i, 1);
  const notes = db.all('notifications');
  for (let i = notes.length - 1; i >= 0; i--) if (notes[i].refId === a.id) notes.splice(i, 1);
}

router.delete('/assignments/:id', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const a = byId('assignments', req.params.id);
  if (!a) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
  if (!canManageClass(req.user, a.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  deleteAssignmentCascade(a);
  db.commit();
  audit(req.user.id, 'assignment.delete', 'assignment', a.id, { title: a.title }, null);
  res.json({ ok: true });
});

// Mehrfachauswahl: archivieren (aus den aktiven Ansichten ausblenden --
// alle Daten, Abgaben und Statistiken bleiben erhalten, jederzeit
// wiederherstellbar), wiederherstellen oder endgültig löschen.
router.post('/assignments/bulk', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const { ids, action } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 1000) return res.status(400).json({ error: 'Keine Auswahl' });
  if (!['archive', 'unarchive', 'delete'].includes(action)) return res.status(400).json({ error: 'Unbekannte Aktion' });
  const results = [];
  for (const id of ids) {
    const a = byId('assignments', String(id));
    if (!a) { results.push({ id, ok: false, error: 'nicht gefunden' }); continue; }
    if (!canManageClass(req.user, a.classId)) { results.push({ id, ok: false, error: 'Kein Zugriff' }); continue; }
    if (action === 'delete') {
      deleteAssignmentCascade(a);
      audit(req.user.id, 'assignment.delete', 'assignment', a.id, { title: a.title }, null);
    } else {
      a.archived = action === 'archive';
      a.archivedAt = a.archived ? new Date().toISOString() : null;
      audit(req.user.id, `assignment.${action}`, 'assignment', a.id);
    }
    results.push({ id, ok: true });
  }
  db.commit();
  res.json({ results });
});

// Eine Einzelzuweisung gehört weiterhin zur ursprünglichen Klasse.
// Nach einem Wechsel bleiben Abgaben gespeichert, aber außerhalb des aktiven Unterrichts.
function assignedTo(a, student) {
  return Boolean(a && STUDENT_ROLES.includes(student?.role) && activeAccount(student) &&
    student.classIds?.includes(a.classId) && (a.targetType !== 'students' || a.targetStudentIds?.includes(student.id)));
}

function targetsFor(a) {
  return db.all('users').filter(u => assignedTo(a, u)).map(u => u.id);
}

function activeSubmission(sub, a = byId('assignments', sub.assignmentId)) {
  return a && !a.archived && a.classId === sub.classId && assignedTo(a, findUserById(sub.studentId));
}

function inReviewQueue(user, sub) {
  return !sub.hiddenInQueue && canManageClass(user, sub.classId) && activeSubmission(sub);
}

function effectiveDue(assignment, studentId) {
  let due = assignment.dueAt;
  if (!due) return null;
  for (const e of db.all('extensions')) {
    if (e.assignmentId === assignment.id && e.studentId === studentId) due = laterDue(due, e.newDueAt);
  }
  return due;
}

// --- Audio-Hausaufgaben: "eine Hausaufgabe pro Tag" ---------------------------
// Innerhalb EINER Hausaufgabe darf ein Schüler am selben Tag mehrere Audios
// schicken (abgebrochen, neu angefangen ...). Verschiedene Hausaufgaben sollen
// aber an verschiedenen Tagen gemacht werden. Die Lehrkraft legt je Klasse
// (und bei Bedarf je Schüler) fest: 'mark' = erlaubt, aber rot markiert
// (Standard), 'block' = gesperrt, 'off' = egal.
const AUDIO_DAY_RULES = ['mark', 'block', 'off'];
const fileDay = (f, sub) => f.day || localDateKey(new Date(f.uploadedAt || sub.submittedAt));

function audioDayRuleFor(classId, studentId) {
  const k = findClass(classId);
  const o = k?.audioDayOverrides?.[studentId];
  if (AUDIO_DAY_RULES.includes(o)) return o;
  return AUDIO_DAY_RULES.includes(k?.audioDayRule) ? k.audioDayRule : 'mark';
}

// Art eines Eintrags: Audio oder schriftlich (Text, Foto, PDF). Eine Audio-
// und eine schriftliche Hausaufgabe am selben Tag sind ok – nur mehrere
// Hausaufgaben DERSELBEN Art an einem Tag fallen unter die Regel.
const entryKind = (f) => (String(f?.mediaType || f?.mimetype || '').startsWith('audio') ? 'audio' : 'schrift');
const KIND_LABEL = { audio: 'Audio', schrift: 'schriftlich' };

// Alle Einträge (Tag + Art) einer Abgabe.
function subEntries(sub) {
  const out = (sub.files || []).filter((f) => !f.deleted).map((f) => ({ day: fileDay(f, sub), kind: entryKind(f) }));
  if (sub.text) out.push({ day: sub.textDay || localDateKey(new Date(sub.submittedAt)), kind: 'schrift' });
  return out;
}

// Andere Hausaufgaben, zu denen der Schüler am Tag `day` etwas derselben Art abgegeben hat.
function otherHomeworkOn(studentId, assignmentId, day, kind) {
  const classId = byId('assignments', assignmentId)?.classId;
  return db.all('submissions')
    .filter((s) => s.studentId === studentId && s.assignmentId !== assignmentId && s.classId === classId && activeSubmission(s) && subEntries(s).some((e) => e.day === day && e.kind === kind))
    .map((s) => ({ assignmentId: s.assignmentId, title: byId('assignments', s.assignmentId)?.title || 'Hausaufgabe' }));
}

// Für die Lehrkraft: an welchen Tagen wurde zusammen mit dieser Abgabe eine
// ANDERE Hausaufgabe derselben Art abgegeben? -> rot markieren.
function sameDayInfo(sub) {
  if (audioDayRuleFor(sub.classId, sub.studentId) === 'off') return [];
  const seen = new Set();
  return subEntries(sub)
    .filter((e) => { const k = `${e.day}|${e.kind}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((e) => ({ day: e.day, kind: e.kind, kindLabel: KIND_LABEL[e.kind], with: otherHomeworkOn(sub.studentId, sub.assignmentId, e.day, e.kind).map((x) => x.title) }))
    .filter((x) => x.with.length);
}

router.get('/classes/:id/homework-rules', requireAuth, (req, res) => {
  const k = findClass(req.params.id);
  if (!k) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, k.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const students = db.all('users')
    .filter((u) => STUDENT_ROLES.includes(u.role) && u.status !== 'disabled' && (u.classIds || []).includes(k.id))
    .map((u) => ({ id: u.id, name: u.name, rule: k.audioDayOverrides?.[u.id] || null }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  res.json({ rule: AUDIO_DAY_RULES.includes(k.audioDayRule) ? k.audioDayRule : 'mark', students });
});

router.patch('/classes/:id/homework-rules', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const k = findClass(req.params.id);
  if (!k) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, k.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const { rule, overrides } = req.body || {};
  if (rule !== undefined) {
    if (!AUDIO_DAY_RULES.includes(rule)) return res.status(400).json({ error: 'Ungültige Regel' });
    k.audioDayRule = rule;
  }
  if (overrides && typeof overrides === 'object') {
    k.audioDayOverrides = { ...(k.audioDayOverrides || {}) };
    for (const [sid, r] of Object.entries(overrides)) {
      const st = findUserById(sid);
      if (!st || !(st.classIds || []).includes(k.id)) continue;
      if (r === null || r === '') delete k.audioDayOverrides[sid];
      else if (AUDIO_DAY_RULES.includes(r)) k.audioDayOverrides[sid] = r;
    }
  }
  db.commit();
  audit(req.user.id, 'class.homework_rules', 'class', k.id, null, { rule: k.audioDayRule });
  res.json({ ok: true });
});

router.get('/assignments', requireAuth, (req, res) => {
  if (STUDENT_ROLES.includes(req.user.role)) {
    const list = thisYearFor(req.user, db.all('assignments').filter((a) => !a.archived && assignedTo(a, req.user)), (a) => effectiveDue(a, req.user.id) || a.createdAt)
      .map((a) => decorateForStudent(a, req.user.id));
    return res.json({ assignments: list.sort(byDueThenNew) });
  }
  if (req.user.role === ROLES.ELTERN) {
    const children = [...new Set(req.user.childIds || [])].map(findUserById)
      .filter(c => STUDENT_ROLES.includes(c?.role));
    const today = schoolDate.format(new Date());
    const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
    const list = children.flatMap(child => {
      // Dieselbe Frist und derselbe Status wie in der Familienwoche.
      // Für Eltern keine Abgabetexte, Dateien, Einzelwerte oder privaten Kommentare laden.
      const work = currentWork(req.user, child);
      const subs = new Map(db.all('submissions').filter(s => s.studentId === child.id)
        .map(s => [s.assignmentId, s]));
      return work.map(({ id, title, subjectId, dueAt, studentStatus, open, day }) => {
        const sub = subs.get(id);
        const review = sub && sub.status !== 'submitted' ? db.all('reviews').find(r => r.submissionId === sub.id) : null;
        return {
          id, title, subjectName: findSubject(subjectId)?.name || null, dueAt, studentStatus,
          childId: child.id, childName: child.name, readOnly: true,
          open, dueSoon: open && (day === today || day === tomorrow),
          gradeLabel: review?.gradeLabel || null,
          feedbackText: review?.shareWithParents === true ? review.feedbackText : '',
        };
      });
    });
    return res.json({ children: children.map(({ id, name }) => ({ id, name })), assignments: list.sort(byDueThenNew) });
  }
  if (isClassManager(req.user)) {
    const showArchived = req.query.archived === '1';
    const list = db
      .all('assignments')
      .filter((a) => canManageClass(req.user, a.classId) && Boolean(a.archived) === showArchived)
      .map((a) => {
        const targets = targetsFor(a);
        const subs = db.all('submissions').filter(s => s.assignmentId === a.id && targets.includes(s.studentId));
        return {
          ...a,
          className: findClass(a.classId)?.name,
          subjectName: findSubject(a.subjectId)?.name || null,
          targetCount: targets.length,
          submittedCount: subs.length,
          pendingReview: subs.filter((s) => s.status === 'submitted').length,
        };
      });
    return res.json({ assignments: list.sort(byDueThenNew) });
  }
  res.json({ assignments: [] });
});

function byDueThenNew(a, b) {
  const da = a.dueAt || '9999';
  const dbb = b.dueAt || '9999';
  if (da !== dbb) return da.localeCompare(dbb);
  return (b.createdAt || '').localeCompare(a.createdAt || '');
}

function decorateForStudent(a, studentId) {
  const sub = db.all('submissions').find((s) => s.assignmentId === a.id && s.studentId === studentId);
  const due = effectiveDue(a, studentId);
  const isOverdue = due ? new Date(due).getTime() < Date.now() : false;
  const isRevision = sub && sub.status === 'revision_required';
  // Nach dem Absenden gesperrt (10-Min-Kulanz), außer der Lehrer gab zur Überarbeitung frei.
  const GRACE_MS = 10 * 60 * 1000;
  const today = localDateKey();
  // Am Tag der Abgabe dürfen weitere Aufnahmen/Fotos dazukommen.
  const todayKinds = new Set(sub ? subEntries(sub).filter((e) => e.day === today).map((e) => e.kind) : []);
  const audioToday = todayKinds.size > 0;
  const locked =
    !!sub && sub.status === 'submitted' && !isRevision && sub.submittedAt && !audioToday
      ? Date.now() - new Date(sub.submittedAt).getTime() > GRACE_MS
      : false;
  const othersFor = (kind) => (todayKinds.has(kind) ? [] : otherHomeworkOn(studentId, a.id, today, kind).map((x) => x.title));
  const otherToday = othersFor('audio');
  const otherWrittenToday = othersFor('schrift');
  const studentStatus = assignmentStatus(sub, isOverdue);
  return {
    id: a.id,
    classId: a.classId,
    className: findClass(a.classId)?.name,
    title: a.title,
    description: a.description,
    type: a.type,
    subjectName: findSubject(a.subjectId)?.name || null,
    dueAt: due,
    canSubmit: sub?.status !== 'passed' && (isRevision || (!isOverdue && !locked)),
    locked,
    studentStatus,
    audioToday,
    otherAudioToday: otherToday,
    otherWrittenToday,
    audioDayRule: audioDayRuleFor(a.classId, studentId),
  };
}

router.get('/assignments/:id', requireAuth, (req, res) => {
  const a = byId('assignments', req.params.id);
  if (!a) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
  if (STUDENT_ROLES.includes(req.user.role)) {
    if (!assignedTo(a, req.user)) return res.status(403).json({ error: 'Kein Zugriff' });
    if (a.archived) return res.status(404).json({ error: 'Diese Aufgabe wurde archiviert.' });
    const sub = db.all('submissions').find((s) => s.assignmentId === a.id && s.studentId === req.user.id);
    const review = sub && sub.status !== 'submitted' ? db.all('reviews').find((r) => r.submissionId === sub.id) : null;
    return res.json({ assignment: decorateForStudent(a, req.user.id), submission: sub || null, review });
  }
  if (!canManageClass(req.user, a.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  res.json({ assignment: a });
});

// Individuelle Fristverlängerung (Verwalter).
router.post('/assignments/:id/extend', requireAuth, requireRole(TEACHING_ROLES), (req, res) => {
  const a = byId('assignments', req.params.id);
  if (!a) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
  if (!canManageClass(req.user, a.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const { studentId, newDueAt, reason } = req.body || {};
  if (a.archived) return res.status(409).json({ error: 'Diese Aufgabe wurde archiviert.' });
  if (!assignedTo(a, findUserById(studentId))) return res.status(400).json({ error: 'Schüler ist kein Ziel der Aufgabe' });
  const next = typeof newDueAt === 'string' ? Date.parse(newDueAt) : NaN;
  const previous = effectiveDue(a, studentId);
  if (db.all('submissions').some(s => s.assignmentId === a.id && s.studentId === studentId && s.status === 'passed'))
    return res.status(409).json({ error: 'Bereits bestanden. Die Lehrkraft kann die Aufgabe zur Überarbeitung zurückgeben.' });
  if (!previous || !Number.isFinite(next) || next <= Math.max(Date.now(), Date.parse(previous)))
    return res.status(400).json({ error: 'Bitte eine spätere Frist in der Zukunft wählen.' });
  const ext = {
    id: newId('ext'),
    assignmentId: a.id,
    studentId,
    newDueAt: new Date(next).toISOString(),
    reason: reason || '',
    grantedBy: req.user.id,
    createdAt: new Date().toISOString(),
  };
  db.insert('extensions', ext);
  audit(req.user.id, 'assignment.extend', 'assignment', a.id, null, { studentId, newDueAt });
  notify(studentId, {
    type: 'extension_granted', refId: a.id,
    level: 'info',
    title: 'Fristverlängerung',
    body: `Für „${a.title}“ gilt jetzt ${new Date(next).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}.`,
    deepLink: `/aufgaben/${a.id}`,
  });
  res.json({ extension: ext });
});

// Abgabe (Schüler): Text + Datei(en). Deadline serverseitig geprüft.
router.post(
  '/assignments/:id/submit',
  requireAuth,
  requireRole(STUDENT_ROLES),
  upload.array('files', 10),
  async (req, res) => {
    const a = byId('assignments', req.params.id);
    if (!a) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
    if (!assignedTo(a, req.user)) return res.status(403).json({ error: 'Kein Zugriff' });
    if (a.archived) return res.status(409).json({ error: 'Diese Aufgabe wurde archiviert.' });

    const due = effectiveDue(a, req.user.id);
    let sub = db.all('submissions').find((s) => s.assignmentId === a.id && s.studentId === req.user.id);
    if (sub?.status === 'passed')
      return res.status(409).json({ error: 'Bereits bestanden. Die Lehrkraft kann die Aufgabe zur Überarbeitung zurückgeben.' });
    if (req.body?.revision !== undefined && Number(req.body.revision) !== (sub ? sub.revision ?? 0 : -1))
      return res.status(409).json({ error: 'Die Abgabe wurde geändert. Bitte aktualisieren.' });
    const isRevision = sub && sub.status === 'revision_required';
    // Nach Deadline gesperrt – außer Überarbeitung nach Aufforderung.
    if (due && new Date(due).getTime() < Date.now() && !isRevision)
      return res.status(400).json({ error: 'Die Abgabefrist ist abgelaufen' });
    // Nach dem Absenden gesperrt (10-Min-Kulanz), außer der Lehrer gibt sie zur Überarbeitung frei.
    // Audio-Hausaufgabe: am selben Tag dürfen weitere Aufnahmen nachgereicht werden.
    const GRACE_MS = 10 * 60 * 1000;
    const today = localDateKey();
    const audioToday = !!sub && subEntries(sub).some((e) => e.day === today);
    if (sub && sub.status === 'submitted' && !isRevision && !audioToday &&
        Date.now() - new Date(sub.submittedAt).getTime() > GRACE_MS)
      return res.status(400).json({
        error: 'Diese Abgabe ist gesperrt. Bitte deine Lehrkraft, sie zurückzusetzen oder die Frist zu verlängern.',
      });
    // Eine Hausaufgabe pro Tag und Art (Regel der Lehrkraft): Audio + schriftlich
    // am selben Tag ist ok, zwei Audio-Hausaufgaben (oder zwei schriftliche) nicht.
    if (audioDayRuleFor(a.classId, req.user.id) === 'block') {
      const kinds = new Set((req.files || []).map(entryKind));
      if ((req.body?.text || '').trim()) kinds.add('schrift');
      for (const kind of kinds) {
        const others = otherHomeworkOn(req.user.id, a.id, today, kind);
        if (others.length) {
          return res.status(400).json({
            error: `Heute hast du schon „${others[0].title}" abgegeben (${KIND_LABEL[kind]}). Pro Tag nur eine Hausaufgabe dieser Art – diese bitte an einem anderen Tag machen.`,
          });
        }
      }
    }

    // afterUpload hat alle Dateien bereits gesichert. Prüfung und Übernahme
    // bleiben synchron, damit keine Korrektur dazwischen gespeichert wird.
    const files = (req.files || []).map((f) => ({
      id: newId('subfile'),
      filename: f.filename,
      originalName: f.originalname,
      mediaType: f.mimetype,
      size: f.size,
      uploadedAt: new Date().toISOString(),
      day: today,
    }));
    const text = (req.body?.text || '').trim();
    if (!files.length && !text)
      return res.status(400).json({ error: 'Bitte Text eingeben oder eine Datei hochladen' });

    if (!sub) {
      sub = {
        id: newId('sub'),
        assignmentId: a.id,
        classId: a.classId,
        studentId: req.user.id,
        studentName: req.user.name,
        text,
        ...(text ? { textDay: today } : {}),
        files,
        status: 'submitted',
        submittedAt: new Date().toISOString(),
      };
      db.insert('submissions', sub);
    } else {
      if (text) sub.textDay = today;
      sub.text = text || sub.text;
      sub.files = [...sub.files, ...files];
      clearFamilyReviewNotes(sub);
      sub.status = 'submitted';
      sub.revision = (sub.revision ?? 0) + 1;
      delete sub.reviewedAt;
      delete sub.hiddenInQueue;
      sub.submittedAt = new Date().toISOString();
      db.commit();
    }
    // Verwalter benachrichtigen.
    notifyBatch(classManagersOfClasses([a.classId]).map(t => ({
      userId: t.id, type: 'submission_new', refId: a.id, groupId: req.user.id,
      level: 'info', title: req.user.name, body: `„${a.title}“ abgegeben`,
      pushBody: 'Neue Abgabe zur Korrektur.', pushTag: `submission-${sub.id}`, deepLink: '/korrektur',
    })));
    res.json({ submission: sub });
  },
);

// Datei einer Abgabe herunterladen (autorisiert; signierter Zugriff simuliert).
// Buffer mit HTTP-Range-Unterstützung ausliefern – nötig, damit Safari/iOS
// <audio>/<video> abspielt (Safari verlangt 206 Partial Content).
function sendBufferWithRange(req, res, buf, mediaType, originalName) {
  const total = buf.length;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mediaType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(originalName || 'datei')}"`);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : total - 1;
    if (Number.isNaN(start)) start = 0;
    if (Number.isNaN(end) || end >= total) end = total - 1;
    if (start > end || start >= total) { res.status(416); res.setHeader('Content-Range', `bytes */${total}`); return res.end(); }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', end - start + 1);
    return res.end(buf.subarray(start, end + 1));
  }
  res.setHeader('Content-Length', total);
  return res.end(buf);
}

router.get('/submissions/:id/file/:fileId', requireAuth, async (req, res) => {
  const sub = byId('submissions', req.params.id);
  if (!sub) return res.status(404).json({ error: 'Nicht gefunden' });
  // Für Eltern gilt die Freigabe des Kommentars, nicht der Originaldateien.
  const allowed = activeSubmission(sub) &&
    (sub.studentId === req.user.id || canManageClass(req.user, sub.classId));
  if (!allowed) return res.status(403).json({ error: 'Kein Zugriff' });
  const file = sub.files.find((f) => f.id === req.params.fileId);
  if (!file || file.deleted) return res.status(404).json({ error: 'Datei fehlt' });
  const buf = await readFile(file.filename);
  if (!buf) return res.status(404).json({ error: 'Datei fehlt' });
  return sendBufferWithRange(req, res, buf, file.mediaType, file.originalName);
});

// Korrekturqueue einer Klasse (Verwalter).
router.get('/review-queue', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  // Ausgeblendete Abgaben und Abgaben archivierter Aufgaben erscheinen nicht
  // mehr in der Korrektur-Liste (Daten bleiben erhalten).
  const subs = db
    .all('submissions')
    .filter((s) => inReviewQueue(req.user, s))
    .map((s) => {
      const a = byId('assignments', s.assignmentId);
      const review = s.status !== 'submitted' && db.all('reviews').find((r) => r.submissionId === s.id);
      return {
        id: s.id,
        assignmentId: s.assignmentId,
        assignmentTitle: a?.title,
        assignmentDueAt: effectiveDue(a, s.studentId),
        classId: s.classId,
        className: findClass(s.classId)?.name,
        studentName: s.studentName,
        text: s.text,
        files: (s.files || []).filter((f) => !f.deleted),
        status: s.status,
        submittedAt: s.submittedAt, revision: s.revision ?? 0,
        review: review || null,
        sameDay: sameDayInfo(s),
      };
    })
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'submitted' ? -1 : 1;
      return (b.submittedAt || '').localeCompare(a.submittedAt || '');
    });
  res.json({ submissions: subs });
});

// --- Hausaufgaben-Übersicht pro Woche --------------------------------------
// Pro Schüler: "x von y" Hausaufgaben der Woche abgegeben, rot wenn eine Frist
// vorbei ist und noch etwas fehlt. Die Woche (Mo–So) richtet sich nach der Frist
// der Hausaufgabe (ohne Frist: nach dem Erstellungsdatum). Wie viele
// Hausaufgaben es pro Woche gibt und welcher Art, entscheidet die Lehrkraft
// einfach dadurch, was sie aufgibt.
const addDays = (key, n) => { const d = new Date(`${key}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mondayOf = (key) => addDays(key, -((new Date(`${key}T12:00:00Z`).getUTCDay() + 6) % 7));
const DONE_STATUSES = ['submitted', 'passed'];

router.get('/homework-overview', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const classes = db.all('classes').filter((c) => c.active !== false && canManageClass(req.user, c.id) && (!req.user.isDemo || c.isDemo))
    .sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
  const classId = classes.some((c) => c.id === req.query.classId) ? req.query.classId : classes[0]?.id;
  const ref = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.week || '')) ? req.query.week : localDateKey();
  const weekStart = mondayOf(ref);
  const weekEnd = addDays(weekStart, 6);
  const base = { classes: classes.map((c) => ({ id: c.id, name: c.name })), classId: classId || null, weekStart, weekEnd };
  if (!classId) return res.json({ ...base, weeks: [], assignments: [], students: [], summary: null });

  const assignments = db.all('assignments').filter(a => a.classId === classId && !a.archived);
  const pupils = db.all('users')
    .filter(u => STUDENT_ROLES.includes(u.role) && activeAccount(u) && u.classIds?.includes(classId))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const byStudent = new Map(pupils.map(u => [u.id, new Map()]));
  for (const sub of db.all('submissions')) {
    if (sub.classId === classId) byStudent.get(sub.studentId)?.set(sub.assignmentId, sub);
  }
  // Im Kalender jede Aufgabe pro betroffener Woche nur einmal zählen.
  // Nur bei einer Einzelverlängerung kann sie in mehreren Wochen liegen.
  const weeks = new Map();
  const selected = new Map();
  const extensions = new Map();
  for (const e of db.all('extensions')) {
    if (!byStudent.has(e.studentId)) continue;
    if (!extensions.has(e.assignmentId)) extensions.set(e.assignmentId, new Map());
    const perChild = extensions.get(e.assignmentId);
    perChild.set(e.studentId, laterDue(perChild.get(e.studentId), e.newDueAt));
  }
  const now = Date.now();
  const students = pupils.map(u => {
    const tasks = [];
    for (const a of assignments) {
      if (!assignedTo(a, u)) continue;
      const due = a.dueAt ? laterDue(a.dueAt, extensions.get(a.id)?.get(u.id)) : null;
      const week = mondayOf(schoolDate.format(new Date(due || a.createdAt || now)));
      if (!weeks.has(week)) weeks.set(week, new Set());
      weeks.get(week).add(a.id);
      if (week !== weekStart) continue;
      const entry = selected.get(a.id);
      if (!entry) selected.set(a.id, { id: a.id, title: a.title, type: a.type, dueAt: due });
      else if (due !== entry.dueAt) entry.multipleDeadlines = true;
      tasks.push({ a, due });
    }
    const items = tasks.sort((x, y) => (x.due || '').localeCompare(y.due || '')).map(({ a, due }) => {
      const sub = byStudent.get(u.id).get(a.id);
      const done = !!sub && DONE_STATUSES.includes(sub.status);
      const overdue = !!due && new Date(due).getTime() < now;
      const review = sub && sub.status !== 'submitted' ? db.all('reviews').find((r) => r.submissionId === sub.id) : null;
      return {
        assignmentId: a.id,
        state: done ? 'done' : sub?.status === 'revision_required' ? 'revision' : overdue ? 'missed' : 'open',
        dueAt: due || null,
        submission: sub ? {
          id: sub.id, assignmentId: a.id, assignmentTitle: a.title, studentName: u.name, className: findClass(classId)?.name,
          text: sub.text, files: (sub.files || []).filter((f) => !f.deleted), status: sub.status, submittedAt: sub.submittedAt,
          revision: sub.revision ?? 0, review: review || null, sameDay: sameDayInfo(sub),
        } : null,
      };
    });
    const done = items.filter((i) => i.state === 'done').length;
    return {
      id: u.id, name: u.name, items, done, total: items.length,
      missed: items.filter((i) => i.state === 'missed' || (i.state === 'revision' && i.dueAt && new Date(i.dueAt).getTime() < now)).length,
      toReview: items.filter((i) => i.submission?.status === 'submitted').length,
      sameDay: items.some((i) => i.submission?.sameDay?.length),
    };
  }).filter(student => student.total > 0);
  res.json({
    ...base,
    weeks: [...weeks].sort(([x], [y]) => x.localeCompare(y)).map(([start, ids]) => ({ start, count: ids.size })),
    assignments: [...selected.values()].sort(byDueThenNew),
    students,
    summary: {
      studentsTotal: students.length,
      studentsComplete: students.filter((x) => x.total > 0 && x.done === x.total).length,
      done: students.reduce((n, x) => n + x.done, 0),
      expected: students.reduce((n, x) => n + x.total, 0),
      toReview: students.reduce((n, x) => n + x.toReview, 0),
      missedStudents: students.filter((x) => x.missed > 0).length,
    },
  });
});

// Korrektur-Liste aufräumen: Abgaben nur aus der Liste ausblenden. Die Abgabe,
// ihre Bewertung und alle Statistiken bleiben unverändert erhalten.
router.post('/review-queue/hide', requireAuth, requireRole(TEACHING_ROLES), (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 2000) return res.status(400).json({ error: 'Keine Auswahl' });
  let hidden = 0;
  for (const id of ids) {
    const sub = byId('submissions', String(id));
    if (!sub || !inReviewQueue(req.user, sub)) continue;
    sub.hiddenInQueue = true;
    hidden++;
  }
  db.commit();
  res.json({ ok: true, hidden });
});

// Abgabe bewerten / Feedback (Verwalter, auditiert, bewusste Freigabe).
// Nur die aktuelle Korrektur ist für die Eltern relevant, immer je Kind
// und Aufgabe. Ein Geschwisterkind kann dieselbe Aufgabe erhalten haben.
function clearFamilyReviewNotes(sub) {
  const notes = db.all('notifications');
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    if (n.type === 'family_review' && n.refId === sub.assignmentId && n.groupId === sub.studentId) notes.splice(i, 1);
  }
}

router.post('/submissions/:id/review', requireAuth, requireRole(TEACHING_ROLES), (req, res) => {
  const sub = byId('submissions', req.params.id);
  if (!sub) return res.status(404).json({ error: 'Abgabe nicht gefunden' });
  if (cannotAssess(req.user,sub.studentId)) return res.status(403).json(independent);
  if (!canManageClass(req.user, sub.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const task = byId('assignments', sub.assignmentId);
  if (!activeSubmission(sub, task)) return res.status(409).json({ error: 'Diese Aufgabe ist nicht mehr aktiv.' });
  if ((req.body?.revision ?? 0) !== (sub.revision ?? 0))
    return res.status(409).json({ error: 'Abgabe oder Bewertung wurde geändert. Bitte die neue Fassung prüfen.' });
  const priorOutcome = sub.status;
  let review = db.all('reviews').find((r) => r.submissionId === sub.id);
  const previous = sub.status === 'submitted' ? null : review;
  const { gradeLabel, feedbackText, tajwid, pronunciation, fluency, memorization, errorCount } =
    { ...previous, ...req.body };
  const outcome = req.body?.outcome;
  if (!['passed', 'revision', 'revision_required'].includes(outcome)) return res.status(400).json({ error: 'Bitte „bestanden" oder „überarbeiten" wählen' });
  // Teilbewertungen sind Zahlen von 0 bis 100, die Fehlerzahl 0 bis 999.
  const scores = { tajwid, pronunciation, fluency, memorization };
  for (const v of Object.values(scores)) {
    const n = num(v);
    if (n !== null && !(Number.isFinite(n) && n >= 0 && n <= 100)) return res.status(400).json({ error: 'Ungültige Bewertung' });
  }
  const errs = num(errorCount);
  if (errs !== null && !(Number.isInteger(errs) && errs >= 0 && errs <= 999)) return res.status(400).json({ error: 'Ungültige Fehlerzahl' });
  const passed = outcome === 'passed';
  sub.revision = (sub.revision ?? 0) + 1;
  const payload = {
    submissionId: sub.id,
    teacherId: req.user.id,
    gradeLabel: gradeLabel || null,
    feedbackText: feedbackText || '',
    // Niemals aus einer früheren Bewertung oder aus Zeichenketten übernehmen.
    shareWithParents: req.body?.shareWithParents === true && typeof req.body.feedbackText === 'string'
      && Boolean(req.body.feedbackText.trim()),
    tajwid: num(tajwid),
    pronunciation: num(pronunciation),
    fluency: num(fluency),
    memorization: num(memorization),
    errorCount: num(errorCount),
    releasedAt: new Date().toISOString(),
  };
  if (!review) {
    review = { id: newId('rev'), ...payload };
    db.insert('reviews', review);
  } else {
    Object.assign(review, payload);
    db.commit();
  }
  sub.status = passed ? 'passed' : 'revision_required';
  sub.reviewedAt = new Date().toISOString(); // ab hier zählt die Aufbewahrungsfrist für Aufnahmen
  db.commit();
  audit(req.user.id, 'submission.review', 'submission', sub.id, { outcome: priorOutcome }, { outcome: sub.status });
  clearFamilyReviewNotes(sub);
  const pupil = findUserById(sub.studentId);
  const parents = db.all('users').filter(u =>
    u.role === ROLES.ELTERN && activeAccount(u) && u.childIds?.includes(sub.studentId));
  const query = new URLSearchParams({ kind: sub.studentId, aufgabe: task.id });
  notifyBatch([{
    userId: sub.studentId, type: 'review_released',
    level: passed ? 'info' : 'warning',
    title: passed ? 'Deine Abgabe wurde bewertet' : 'Überarbeitung angefordert',
    body: passed ? 'Es gibt neues Feedback zu deiner Abgabe.' : 'Bitte überarbeite deine Abgabe.',
    deepLink: `/aufgaben/${task.id}`, refId: task.id,
  }, ...parents.map(parent => ({
    userId: parent.id, type: 'family_review', refId: task.id, groupId: sub.studentId,
    level: passed ? 'info' : 'warning',
    title: 'Rückmeldung zur Hausaufgabe',
    body: `${pupil.name} · ${task.title} · ${passed ? 'Bestanden' : 'Überarbeiten'}`,
    pushBody: 'Öffne die App, um die Rückmeldung zu lesen.',
    // Web-Push ersetzt Hinweise mit identischem Tag, auch bei Geschwistern.
    pushTag: `family-review-${sub.id}`,
    deepLink: `/aufgaben?${query}`,
  }))]);
  res.json({ review, status: sub.status, revision: sub.revision });
});

const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

// Lehrkraft: eine Aufnahme dauerhaft behalten (fällt nicht unter die Aufbewahrungsfrist).
router.post('/submissions/:id/file/:fileId/keep', requireAuth, requireRole(TEACHING_ROLES), (req, res) => {
  const sub = byId('submissions', req.params.id);
  if (!sub) return res.status(404).json({ error: 'Abgabe nicht gefunden' });
  if (!canManageClass(req.user, sub.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  // Aufbewahrung gilt auch für ältere Aufnahmen ohne aktive Aufgabe.
  const student = findUserById(sub.studentId);
  if (!student?.classIds?.includes(sub.classId)) return res.status(409).json({ error: 'Die Klassenzuordnung hat sich geändert.' });
  const f = (sub.files || []).find((x) => x.id === req.params.fileId && !x.deleted);
  if (!f) return res.status(404).json({ error: 'Datei nicht gefunden' });
  const keep = req.body?.keep === true;
  if (keep) { f.retainPermanently = true; f.keptBy = req.user.id; } else { delete f.retainPermanently; delete f.keptBy; }
  db.commit();
  audit(req.user.id, keep ? 'file.keep' : 'file.unkeep', 'submission', sub.id, null, { fileId: f.id });
  res.json({ ok: true, keep });
});

// --- Speicherübersicht (nur Systemadministrator) ------------------------------
// Zählt alle hochgeladenen Dateien im Bestand nach Bereich und Art. Aufräumen
// betrifft nur bewertete Audio-Abgaben, die niemand behalten will; die Dateien
// gehen in die Löschliste (30 Tage), vorher wird der Bestand gesichert.
const STORAGE_AREAS = {
  submissions: 'Hausaufgaben-Abgaben', messages: 'Nachrichten', quran_goals: 'Hifz-Ziele', exams: 'Prüfungen',
  exam_attempts: 'Prüfungsabgaben', materials: 'Materialien', announcements: 'Ankündigungen', recitations: 'Rezitationen',
};
const fileKind = (t = '') => (t.startsWith('audio') ? 'audio' : t.startsWith('image') ? 'image' : t === 'application/pdf' ? 'pdf' : 'other');
function storageFiles() {
  const out = [];
  const visit = (v, area, owner) => {
    if (Array.isArray(v)) { v.forEach((x) => visit(x, area, owner)); return; }
    if (!v || typeof v !== 'object') return;
    if (typeof v.filename === 'string' && FILE_NAME_RE.test(v.filename)) {
      if (!v.deleted) out.push({ area, owner, file: v, size: Number(v.size) || 0, kind: fileKind(v.mediaType || '') });
      return;
    }
    Object.values(v).forEach((x) => visit(x, area, owner));
  };
  for (const name of db.collectionNames()) {
    if (['file_trash', 'audit', 'audit_log', 'notifications'].includes(name)) continue;
    db.all(name).forEach((rec) => visit(rec, name, rec));
  }
  return out;
}
function cleanableAudio(olderThanDays) {
  const cutoff = Date.now() - olderThanDays * 86400000;
  const list = [];
  for (const sub of db.all('submissions')) {
    if (!['passed', 'revision_required'].includes(sub.status)) continue;
    const since = sub.reviewedAt || sub.submittedAt;
    if (!since || new Date(since).getTime() > cutoff) continue;
    for (const f of sub.files || []) {
      if (!f.deleted && !f.retainPermanently && (f.mediaType || '').startsWith('audio')) list.push({ sub, f });
    }
  }
  return list;
}
router.get('/admin/storage', requireAuth, requireRole(ROLES.SUPER_ADMIN), (req, res) => {
  const files = storageFiles();
  const areas = {};
  for (const x of files) {
    const a = areas[x.area] || (areas[x.area] = { area: x.area, label: STORAGE_AREAS[x.area] || x.area, count: 0, bytes: 0, kinds: {} });
    a.count++; a.bytes += x.size;
    const k = a.kinds[x.kind] || (a.kinds[x.kind] = { count: 0, bytes: 0 });
    k.count++; k.bytes += x.size;
  }
  const byClass = {};
  for (const x of files.filter((y) => y.area === 'submissions')) {
    const cid = x.owner.classId || 'none';
    const c = byClass[cid] || (byClass[cid] = { classId: cid, name: findClass(cid)?.name || 'ohne Klasse', count: 0, bytes: 0 });
    c.count++; c.bytes += x.size;
  }
  const days = Math.max(0, Math.min(3650, parseInt(req.query.days, 10) || 30));
  const cleanable = cleanableAudio(days);
  res.json({
    totalBytes: files.reduce((t, x) => t + x.size, 0),
    totalCount: files.length,
    areas: Object.values(areas).sort((a, b) => b.bytes - a.bytes),
    classes: Object.values(byClass).sort((a, b) => b.bytes - a.bytes),
    kept: files.filter((x) => x.file.retainPermanently).length,
    cleanable: { days, count: cleanable.length, bytes: cleanable.reduce((t, x) => t + (Number(x.f.size) || 0), 0) },
    retentionDays: org().audioRetentionDays || 0,
    trash: db.all('file_trash').length,
  });
});
router.post('/admin/storage/cleanup', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req, res) => {
  if (req.user.isDemo) return res.status(403).json({ error: 'Im Demo-Modus nicht möglich' });
  if (req.body?.confirm !== 'AUFRÄUMEN') return res.status(400).json({ error: 'Zur Bestätigung AUFRÄUMEN eingeben' });
  const days = parseInt(req.body?.olderThanDays, 10);
  if (!Number.isInteger(days) || days < 0 || days > 3650) return res.status(400).json({ error: 'Ungültige Frist' });
  const list = cleanableAudio(days);
  if (!list.length) return res.json({ ok: true, count: 0, bytes: 0 });
  if (!(await safeguard('aufnahmen-aufraeumen'))) return res.status(503).json({ error: BACKUP_FAILED });
  const now = new Date().toISOString();
  let bytes = 0;
  trashFilesOf(list.map(({ f }) => ({ filename: f.filename })));
  // Dateiname aus dem Eintrag nehmen -- sonst hielte die Löschliste die Datei für
  // noch benutzt und gäbe den Platz nie frei. Bewertung, Name und Größe bleiben.
  for (const { f } of list) { f.deleted = true; f.deletedAt = now; f.removedBy = 'cleanup'; delete f.filename; bytes += Number(f.size) || 0; }
  db.commit();
  audit(req.user.id, 'storage.cleanup', 'submission', null, null, { days, count: list.length, bytes });
  res.json({ ok: true, count: list.length, bytes });
});

// Umzug der Dateien nach Cloudflare R2 (server/fileMigration.js): erst kopieren
// und prüfen, dann -- getrennt und mit Bestätigung -- Platz in Supabase freigeben.
router.get('/admin/storage/r2', requireAuth, requireRole(ROLES.SUPER_ADMIN), (req, res) => {
  if (inSandbox()) return res.json({ r2: false, supabase: false, job: { running: false } });
  res.json(migrationStatus());
});
router.post('/admin/storage/r2/copy', requireAuth, requireRole(ROLES.SUPER_ADMIN), (req, res) => {
  if (inSandbox() || req.user.isDemo) return res.status(403).json({ error: 'Im Demo-Modus nicht möglich' });
  const { status } = startMigration('copy');
  audit(req.user.id, 'storage.r2_copy', 'storage', null);
  res.json(status);
});
router.post('/admin/storage/r2/release', requireAuth, requireRole(ROLES.SUPER_ADMIN), (req, res) => {
  if (inSandbox() || req.user.isDemo) return res.status(403).json({ error: 'Im Demo-Modus nicht möglich' });
  if (req.body?.confirm !== 'FREIGEBEN') return res.status(400).json({ error: 'Zur Bestätigung FREIGEBEN eingeben' });
  const { status } = startMigration('release');
  audit(req.user.id, 'storage.r2_release', 'storage', null);
  res.json(status);
});

// =============================================================================
// Protokolle (Klassensprecher-Entwurf -> Lehrer-Freigabe)
// =============================================================================

const protocolDate = (p) => p.date || byId('sessions', p.sessionId)?.date || String(p.createdAt || '').slice(0, 10);
const isClassRep = (user, classId) => user.role === ROLES.KLASSENSPRECHER && (user.classIds || []).includes(classId);

function cleanProtocolContent(c) {
  const v = (x) => String(x || '').trim().slice(0, 5000);
  return { topics: v(c?.topics), homework: v(c?.homework), notes: v(c?.notes) };
}

function notifyProtocolApproved(p) {
  db.all('users')
    .filter((u) => STUDENT_ROLES.includes(u.role) && (u.classIds || []).includes(p.classId))
    .forEach((st) =>
      notify(st.id, {
        type: 'protocol_submitted',
        level: 'info',
        title: 'Neues Protokoll',
        body: `Unterrichtsprotokoll vom ${new Date(`${protocolDate(p)}T12:00:00`).toLocaleDateString('de-DE')} ist da.`,
        deepLink: '/protokolle',
      }),
    );
}

// Freigegebenes Protokoll wurde nachträglich geändert: Klasse (und Lehrkraft,
// wenn der Klassensprecher geändert hat) bekommen Bescheid – damit niemand mit
// der alten Fassung lernt.
function notifyProtocolUpdated(p, editor) {
  const day = new Date(`${protocolDate(p)}T12:00:00`).toLocaleDateString('de-DE');
  db.all('users')
    .filter((u) => STUDENT_ROLES.includes(u.role) && (u.classIds || []).includes(p.classId) && u.id !== editor.id)
    .forEach((st) => notify(st.id, {
      type: 'protocol_updated', level: 'info', title: 'Protokoll aktualisiert',
      body: `Das Unterrichtsprotokoll vom ${day} wurde geändert – bitte die neue Fassung ansehen.`,
      deepLink: '/protokolle', refId: p.id,
    }));
  if (!canManageClass(editor, p.classId)) {
    db.all('users').filter((u) => canManageClass(u, p.classId) && !isAdmin(u)).forEach((t) => notify(t.id, {
      type: 'protocol_updated', level: 'info', title: 'Protokoll vom Klassensprecher geändert',
      body: `${editor.name} hat das Protokoll vom ${day} nachträglich bearbeitet.`, deepLink: '/protokolle', refId: p.id,
    }));
  }
}

router.get('/protocols', requireAuth, (req, res) => {
  let list = db.all('protocols');
  if (req.user.role === ROLES.KLASSENSPRECHER || req.user.role === ROLES.SCHUELER) {
    list = list.filter((p) => (req.user.classIds || []).includes(p.classId));
    // Reine Schüler sehen Protokolle erst, nachdem die Lehrkraft sie freigegeben hat.
    if (req.user.role === ROLES.SCHUELER) list = list.filter((p) => p.status === 'approved');
    list = thisYearFor(req.user, list, (p) => protocolDate(p));
  } else if (isClassManager(req.user)) {
    list = list.filter((p) => canManageClass(req.user, p.classId));
  } else if (!isAdmin(req.user)) {
    list = [];
  }
  const out = list.map((p) => ({
    ...p,
    date: protocolDate(p),
    className: findClass(p.classId)?.name || 'Klasse',
    createdByName: findUserById(p.createdBy)?.name || null,
    canEdit: canManageClass(req.user, p.classId) || isClassRep(req.user, p.classId),
    updatedByName: p.editedAfterApproval ? findUserById(p.updatedBy)?.name || null : null,
  }));
  out.sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));
  res.json({ protocols: out });
});

// Protokoll für einen Tag schreiben -- auch rückwirkend. Lehrkraft: sofort
// freigegeben. Klassensprecher: Entwurf bzw. eingereicht (Lehrkraft bestätigt).
router.post('/classes/:id/protocols', requireAuth, (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  const teacher = canManageClass(req.user, klass.id);
  if (!teacher && !isClassRep(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const date = String(req.body?.date || todayKey());
  const err = validPastDate(date);
  if (err) return res.status(400).json({ error: err });
  const content = cleanProtocolContent(req.body?.content);
  if (!content.topics && !content.homework && !content.notes) return res.status(400).json({ error: 'Bitte mindestens ein Feld ausfüllen' });
  const s = sessionForDate(klass, date);
  let p = db.all('protocols').find((x) => x.sessionId === s.id);
  const now = new Date().toISOString();
  if (req.body?.revision !== undefined && (req.body.revision !== (p?.revision ?? 0) || (req.body.protocolId ?? null) !== (p?.id ?? null)))
    return res.status(409).json({ error: 'Protokoll geändert. Bitte die aktuelle Fassung öffnen.' });
  const wasApproved = p?.status === 'approved';
  const changed = !!p && JSON.stringify(p.content || {}) !== JSON.stringify(content);
  if (!p) {
    p = {
      id: newId('proto'), sessionId: s.id, classId: klass.id, date, protocolType: 'unterricht', content,
      status: 'draft', createdBy: req.user.id, submittedAt: null, reviewedBy: null, reviewedAt: null, createdAt: now,
    };
    db.insert('protocols', p);
  } else {
    p.revision = (p.revision ?? 0) + 1;
    p.content = content;
    p.date = date;
    p.updatedAt = now;
    p.updatedBy = req.user.id;
  }
  if (teacher) {
    p.status = 'approved';
    p.reviewedBy = req.user.id;
    p.reviewedAt = now;
  } else if (wasApproved) {
    // Klassensprecher korrigiert ein schon freigegebenes Protokoll: bleibt
    // freigegeben (die Klasse soll es weiter sehen), Lehrkraft wird informiert.
    p.status = 'approved';
  } else if (req.body?.submit) {
    p.status = 'submitted';
    p.submittedAt = now;
  } else {
    p.status = 'draft';
    p.submittedAt = null;
  }
  db.commit();
  audit(req.user.id, 'protocol.write', 'protocol', p.id, null, { date, status: p.status });
  if (teacher && !wasApproved) notifyProtocolApproved(p);
  if (wasApproved && changed) {
    p.editedAfterApproval = now;
    db.commit();
    notifyProtocolUpdated(p, req.user);
  }
  if (!teacher && p.status === 'submitted') {
    db.all('users').filter((u) => canManageClass(u, p.classId) && !isAdmin(u)).forEach((t) => notify(t.id, {
      type: 'protocol_submitted', level: 'info', title: 'Protokoll eingereicht', body: 'Ein Klassensprecher-Protokoll wartet auf Bestätigung.', deepLink: '/protokolle',
    }));
  }
  res.json({ protocol: { ...p, date: protocolDate(p), className: klass.name } });
});

router.delete('/protocols/:id', requireAuth, (req, res) => {
  const p = byId('protocols', req.params.id);
  if (!p) return res.status(404).json({ error: 'Protokoll nicht gefunden' });
  if (!canManageClass(req.user, p.classId)) return res.status(403).json({ error: 'Nur die Lehrkraft der Klasse kann Protokolle löschen' });
  const list = db.all('protocols');
  list.splice(list.indexOf(p), 1);
  db.commit();
  audit(req.user.id, 'protocol.delete', 'protocol', p.id);
  res.json({ ok: true });
});

// Entwurf anlegen/aktualisieren (Klassensprecher der Klasse oder Verwalter).
router.post('/sessions/:id/protocol', requireAuth, (req, res) => {
  const s = byId('sessions', req.params.id);
  if (!s) return res.status(404).json({ error: 'Sitzung nicht gefunden' });
  const isRep =
    req.user.role === ROLES.KLASSENSPRECHER && (req.user.classIds || []).includes(s.classId);
  if (!isRep && !canManageClass(req.user, s.classId))
    return res.status(403).json({ error: 'Kein Zugriff' });
  const { content, protocolType } = req.body || {};
  let p = db.all('protocols').find((x) => x.sessionId === s.id);
  if (!p) {
    p = {
      id: newId('proto'),
      sessionId: s.id,
      classId: s.classId,
      date: s.date,
      protocolType: protocolType || 'unterricht',
      content: content || {},
      status: 'draft',
      createdBy: req.user.id,
      submittedAt: null,
      reviewedBy: null,
      reviewedAt: null,
      createdAt: new Date().toISOString(),
    };
    db.insert('protocols', p);
  } else {
    if (p.status === 'approved') return res.status(400).json({ error: 'Protokoll ist bereits freigegeben' });
    p.revision = (p.revision ?? 0) + 1;
    p.status = 'draft';
    p.submittedAt = null;
    p.content = content ?? p.content;
    if (protocolType) p.protocolType = protocolType;
    db.commit();
  }
  res.json({ protocol: p });
});

router.post('/protocols/:id/submit', requireAuth, (req, res) => {
  const p = byId('protocols', req.params.id);
  if (!p) return res.status(404).json({ error: 'Protokoll nicht gefunden' });
  const isRep =
    req.user.role === ROLES.KLASSENSPRECHER && (req.user.classIds || []).includes(p.classId);
  if (!isRep && !canManageClass(req.user, p.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  if (!['draft', 'returned'].includes(p.status) || (req.body?.revision ?? 0) !== (p.revision ?? 0))
    return res.status(409).json({ error: 'Protokoll geändert. Bitte erneut öffnen.' });
  p.status = 'submitted';
  p.submittedAt = new Date().toISOString();
  db.commit();
  db.all('users')
    .filter((u) => canManageClass(u, p.classId) && !isAdmin(u))
    .forEach((t) =>
      notify(t.id, {
        type: 'protocol_submitted',
        level: 'info',
        title: 'Protokoll eingereicht',
        body: 'Ein Klassensprecher-Protokoll wartet auf Bestätigung.',
        deepLink: '/protokolle',
      }),
    );
  res.json({ protocol: p });
});

router.post('/protocols/:id/approve', requireAuth, (req, res) => {
  const p = byId('protocols', req.params.id);
  if (!p) return res.status(404).json({ error: 'Protokoll nicht gefunden' });
  if (!canManageClass(req.user, p.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const { decision } = req.body || {};
  if (!['approve', 'return'].includes(decision)) return res.status(400).json({ error: 'Ungültige Entscheidung' });
  if (p.status !== 'submitted' || (req.body?.revision ?? 0) !== (p.revision ?? 0))
    return res.status(409).json({ error: 'Protokoll geändert oder zurückgezogen. Bitte erneut prüfen.' });
  const before = { status: p.status };
  p.revision = (p.revision ?? 0) + 1;
  p.status = decision === 'approve' ? 'approved' : 'returned';
  p.reviewedBy = req.user.id;
  p.reviewedAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'protocol.review', 'protocol', p.id, before, { status: p.status });
  // Nach Freigabe: Schüler der Klasse benachrichtigen (jetzt sichtbar).
  if (p.status === 'approved') notifyProtocolApproved(p);
  res.json({ protocol: p });
});

// =============================================================================
// Verhalten / Tarbiyah
// =============================================================================

router.get('/behavior-categories', requireAuth, (_req, res) => res.json({ categories: BEHAVIOR_CATEGORIES }));

// Vermerk anlegen (Verwalter der Klasse). Sichtbarkeit für Schüler/Eltern steuerbar.
// Audio-Rückmeldung statt/zusätzlich zu Text – mehr emotionale Wirkung, gerade
// wenn Eltern die Nachricht abends anhören (aus der Lehrerbesprechung).
router.post('/behavior', requireAuth, requireRole(CLASS_MANAGERS), upload.single('audio'), async (req, res) => {
  const { studentId, classId, category, note, tone, visibleToStudent, visibleToParent } = req.body || {};
  if (!canManageClass(req.user, classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const student = findUserById(studentId);
  if (!student || !(student.classIds || []).includes(classId))
    return res.status(400).json({ error: 'Schüler gehört nicht zur Klasse' });
  if (!BEHAVIOR_CATEGORIES.some((c) => c.id === category))
    return res.status(400).json({ error: 'Ungültige Kategorie' });
  if ((!note || !note.trim()) && !req.file)
    return res.status(400).json({ error: 'Bitte einen Vermerk eingeben oder eine Audio-Nachricht aufnehmen' });
  if (req.file) await persistUpload(req.file);

  const rec = {
    id: newId('beh'),
    studentId,
    studentName: student.name,
    classId,
    category,
    tone: tone === 'negative' ? 'negative' : 'positive',
    note: (note || '').trim(),
    audioRef: req.file ? { filename: req.file.filename, originalName: req.file.originalname, mediaType: req.file.mimetype, size: req.file.size } : null,
    // Standard: Schüler sehen den Vermerk NICHT (erst mit dem Zeugnis); nur wenn ausdrücklich freigegeben.
    // Werte können von multipart/form-data als String ('true'/'false') kommen.
    visibleToStudent: visibleToStudent === true || visibleToStudent === 'true',
    visibleToParent: !(visibleToParent === false || visibleToParent === 'false'),
    createdBy: req.user.id,
    createdAt: new Date().toISOString(),
  };
  db.insert('behavior_records', rec);
  audit(req.user.id, 'behavior.create', 'behavior', rec.id, null, { category, tone: rec.tone });

  if (rec.visibleToStudent)
    notify(studentId, {
      type: 'behavior_new',
      level: rec.tone === 'negative' ? 'warning' : 'info',
      title: rec.tone === 'negative' ? 'Neuer Hinweis' : 'Positive Rückmeldung',
      body: rec.note,
      pushBody: 'Öffne die App, um die Rückmeldung zu lesen.', // Wortlaut nie auf dem Sperrbildschirm
      deepLink: '/verhalten',
    });
  if (rec.visibleToParent)
    db.all('users')
      .filter((u) => u.role === ROLES.ELTERN && (u.childIds || []).includes(studentId))
      .forEach((p) =>
        notify(p.id, {
          type: 'behavior_new',
          level: rec.tone === 'negative' ? 'warning' : 'info',
          title: `Rückmeldung zu ${student.name}`,
          body: rec.note,
          pushBody: 'Öffne die App, um die Rückmeldung zu lesen.',
          deepLink: '/verhalten',
        }),
      );
  res.json({ record: rec });
});

// Vermerke lesen – rollen- und sichtbarkeitsabhängig.
router.get('/behavior', requireAuth, (req, res) => {
  const all = db.all('behavior_records');
  let list;
  if (STUDENT_ROLES.includes(req.user.role)) {
    list = thisYearFor(req.user, all.filter((r) => r.studentId === req.user.id && r.visibleToStudent), (r) => r.createdAt);
  } else if (req.user.role === ROLES.ELTERN) {
    const childId = req.query.studentId;
    if (childId && !(req.user.childIds || []).includes(childId))
      return res.status(403).json({ error: 'Kein verknüpftes Kind' });
    const ids = childId ? [childId] : req.user.childIds || [];
    list = thisYearFor(req.user, all.filter((r) => ids.includes(r.studentId) && r.visibleToParent), (r) => r.createdAt);
  } else if (isClassManager(req.user)) {
    list = all.filter(r => canSeeBehaviorRecord(req.user, r));
    if (req.query.studentId) list = list.filter((r) => r.studentId === req.query.studentId);
  } else {
    list = [];
  }
  list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ records: list.map((r) => { const { audioRef, ...rest } = r; return { ...rest, hasAudio: Boolean(audioRef) }; }) });
});

function canSeeBehaviorRecord(user, r) {
  if (user.role === ROLES.VERTRETUNG && r.createdBy !== user.id) return false;
  if (isClassManager(user)) return canManageClass(user, r.classId);
  if (STUDENT_ROLES.includes(user.role)) return r.studentId === user.id && r.visibleToStudent;
  if (user.role === ROLES.ELTERN) return (user.childIds || []).includes(r.studentId) && r.visibleToParent;
  return false;
}

router.get('/behavior/:id/audio', requireAuth, async (req, res) => {
  const r = byId('behavior_records', req.params.id);
  if (!r || !r.audioRef) return res.status(404).json({ error: 'Keine Audio-Nachricht vorhanden' });
  if (!canSeeBehaviorRecord(req.user, r)) return res.status(403).json({ error: 'Kein Zugriff' });
  const buf = await readFile(r.audioRef.filename);
  if (!buf) return res.status(404).json({ error: 'Datei fehlt' });
  return sendBufferWithRange(req, res, buf, r.audioRef.mediaType, r.audioRef.originalName);
});

// =============================================================================
// Qur'an-Reader (über austauschbaren Provider)
// =============================================================================

router.get('/quran/surahs', requireAuth, (_req, res) => res.json({ surahs: listSurahs() }));

// Auswählbare Rezitatoren. Nur Rezitatoren mit durchgehender Sure-Aufnahme UND
// Ayah-Zeitmarken (quran.com) – so ist die lückenlose Wiedergabe für jede
// Auswahl gleich hochwertig.
const RECITERS = [
  ...CHAPTER_RECITERS.map((r) => ({ id: r.id, name: r.name, mode: 'chapter', follow: true })),
  ...AYAH_RECITERS.map((r) => ({ id: r.id, name: r.name, mode: 'ayah', follow: false })),
];
router.get('/quran/reciters', requireAuth, (_req, res) => res.json({ reciters: RECITERS }));

// On-Device-Spracherkennung (Auswendig-Modus): Modell + Wortschatz. Nur für
// angemeldete Nutzer (Bandbreite), mit sehr langer Cache-Dauer -- der Inhalt
// ist über die feste Prüfsumme unveränderlich.
router.get('/asr/:file(model|vocab)', requireAuth, (req, res) => serveAsr(req.params.file, res));
router.get('/asr/v3/models/tilawa-v3-lite-c16-l256-int8/1/model.onnx', requireAuth, (_req, res) => serveAsr('live', res));
router.get('/asr/v3/models/tilawa-v5-word-microscope-int8/1/model.onnx', requireAuth, (_req, res) => serveAsr('verifier', res));
router.get('/asr/v3/reference/ref-v3.json', requireAuth, (_req, res, next) => {
  const built = new URL('../client/dist/ort/ref-v3.json', import.meta.url);
  const source = new URL('../client/node_modules/@tilawa/core/assets/ref-v3.json', import.meta.url);
  res.sendFile(fileURLToPath(fs.existsSync(built) ? built : source), { maxAge: '1y', immutable: true }, err => {
    if (err) next(err);
  });
});

async function serveAsr(key, res) {
  const def = ASR_FILES[key];
  try {
    const file = await ensureAsrFile(key);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('ETag', `"${def.sha256}"`);
    res.type(def.type);
    res.sendFile(file);
  } catch (err) {
    console.error('[asr]', err.message);
    res.status(503).json({ error: 'Das Spracherkennungs-Modell ist gerade nicht verfügbar. Bitte später erneut versuchen.' });
  }
}

// Ayah-für-Ayah-Audio (Rezitatoren ohne Sure-Zeitmarken). Der Client spielt die
// Ayah-Dateien nacheinander ab und hebt die laufende Ayah hervor.
router.get('/quran/audio-ayahs/:n', requireAuth, (req, res) => {
  try {
    res.json({ audio: getAyahAudio(req.params.n, req.query.reciter) });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Sure nicht gefunden' });
    res.status(500).json({ error: 'Serverfehler beim Laden des Audios' });
  }
});

// Durchgehende Audiodatei einer Sure + Ayah-Zeitmarken (für lückenlose
// Wiedergabe, Geschwindigkeit, Bereich/Wiederholung und Hervorhebung).
router.get('/quran/audio/:n', requireAuth, async (req, res) => {
  try {
    const data = await getChapterAudio(req.params.n, req.query.reciter);
    res.json({ audio: data });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Sure nicht gefunden' });
    if (err.code === 'PROVIDER_UNAVAILABLE')
      return res.status(503).json({ error: 'Audio konnte nicht geladen werden. Bitte Internetverbindung prüfen und erneut versuchen.' });
    res.status(500).json({ error: 'Serverfehler beim Laden des Audios' });
  }
});

// Muṣḥaf-Seite (1..604) aus den eingebauten Seiten (server/mushaf.js). Die App
// lädt Seiten heute direkt unter /mushaf/qpc-v2/ -- diese Form bleibt für
// ältere, noch geöffnete App-Versionen (richtiger Text, ohne Seitenschrift).
router.get('/quran/page/:p', requireAuth, (req, res) => {
  try {
    res.json({ page: legacyPage(req.params.p) });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Seite nicht gefunden' });
    res.status(500).json({ error: 'Serverfehler beim Laden der Mushaf-Seite' });
  }
});

// Startseite einer Sure (Sprung aus der Surenliste in die Seitenansicht).
router.get('/quran/surah-page/:n', requireAuth, (req, res) => {
  try {
    res.json({ page: surahStartPage(req.params.n) });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Sure nicht gefunden' });
    res.status(500).json({ error: 'Seitenzuordnung nicht verfügbar' });
  }
});

// Persönlicher Qur'an-Zustand: zuletzt gelesen + Lesezeichen.
function quranState(userId) {
  let s = db.all('quran_marks').find((x) => x.userId === userId);
  if (!s) {
    s = { userId, lastSurah: null, bookmarks: [], updatedAt: null };
    db.insert('quran_marks', s);
  }
  return s;
}

router.get('/quran/me', requireAuth, (req, res) => {
  const s = quranState(req.user.id);
  res.json({
    lastRead: s.lastSurah ? { surah: s.lastSurah, surahName: surahByN(s.lastSurah)?.name } : null,
    bookmarks: s.bookmarks.map((b) => ({ ...b, color: b.color || 'green', surahName: surahByN(b.surah)?.name })),
    highlights: (s.highlights || []).map((h) => ({ ...h, surahName: surahByN(h.surah)?.name })),
  });
});

router.post('/quran/last-read', requireAuth, (req, res) => {
  const { surah } = req.body || {};
  if (!surahByN(surah)) return res.status(400).json({ error: 'Ungültige Sure' });
  const s = quranState(req.user.id);
  s.lastSurah = Number(surah);
  s.updatedAt = new Date().toISOString();
  db.commit();
  res.json({ ok: true });
});

// Lesezeichen umschalten (vorhandenes an gleicher Stelle wird entfernt).
// Farben für Lesezeichen und Markierungen (wie in gängigen Qur'an-Apps).
const MARK_COLORS = ['red', 'yellow', 'green', 'blue'];
const validAyah = (surah, ayah) => {
  const s = surahByN(surah);
  const a = Number(ayah);
  return s && Number.isInteger(a) && a >= 1 && a <= s.ayat;
};

// Lesezeichen setzen/umschalten. Ohne Farbe (oder gleiche Farbe) = umschalten
// wie bisher; andere Farbe an derselben Ayah = nur die Farbe ändern.
router.post('/quran/bookmarks', requireAuth, (req, res) => {
  const { surah, ayah, note, color } = req.body || {};
  if (!validAyah(surah, ayah)) return res.status(400).json({ error: 'Ungültige Angabe' });
  if (color != null && !MARK_COLORS.includes(color)) return res.status(400).json({ error: 'Ungültige Farbe' });
  const s = quranState(req.user.id);
  const existing = s.bookmarks.find((b) => b.surah === Number(surah) && b.ayah === Number(ayah));
  if (existing && color && (existing.color || 'green') !== color) {
    existing.color = color;
    db.commit();
    return res.json({ bookmark: { ...existing, surahName: surahByN(existing.surah)?.name } });
  }
  if (existing) {
    s.bookmarks = s.bookmarks.filter((b) => b !== existing);
    db.commit();
    return res.json({ removed: true });
  }
  const b = { id: newId('bm'), surah: Number(surah), ayah: Number(ayah), note: note || '', color: color || 'green', createdAt: new Date().toISOString() };
  s.bookmarks.unshift(b);
  db.commit();
  res.json({ bookmark: { ...b, surahName: surahByN(b.surah)?.name } });
});

router.delete('/quran/bookmarks/:id', requireAuth, (req, res) => {
  const s = quranState(req.user.id);
  const before = s.bookmarks.length;
  s.bookmarks = s.bookmarks.filter((b) => b.id !== req.params.id);
  if (s.bookmarks.length === before) return res.status(404).json({ error: 'Nicht gefunden' });
  db.commit();
  res.json({ ok: true });
});

// Markierungen: eine Ayah farbig hinterlegen (Farbe null = Markierung entfernen).
router.post('/quran/highlights', requireAuth, (req, res) => {
  const { surah, ayah, color } = req.body || {};
  if (!validAyah(surah, ayah)) return res.status(400).json({ error: 'Ungültige Angabe' });
  if (color != null && !MARK_COLORS.includes(color)) return res.status(400).json({ error: 'Ungültige Farbe' });
  const s = quranState(req.user.id);
  s.highlights ||= [];
  const i = s.highlights.findIndex((h) => h.surah === Number(surah) && h.ayah === Number(ayah));
  if (!color) {
    if (i >= 0) s.highlights.splice(i, 1);
    db.commit();
    return res.json({ removed: true });
  }
  if (i >= 0) s.highlights[i].color = color;
  else {
    if (s.highlights.length >= 5000) return res.status(400).json({ error: 'Zu viele Markierungen' });
    s.highlights.push({ surah: Number(surah), ayah: Number(ayah), color, createdAt: new Date().toISOString() });
  }
  db.commit();
  res.json({ ok: true });
});

// Ayah-Notiz setzen (z. B. Tajwid-Fehler). Legt bei Bedarf ein Lesezeichen an
// (Upsert nach Sure+Ayah); leere Notiz entfernt nur den Text, nicht das Zeichen.
router.post('/quran/notes', requireAuth, (req, res) => {
  const { surah, ayah, note } = req.body || {};
  if (!surahByN(surah) || !ayah) return res.status(400).json({ error: 'Ungültige Angabe' });
  const s = quranState(req.user.id);
  let b = s.bookmarks.find((x) => x.surah === Number(surah) && x.ayah === Number(ayah));
  if (!b) {
    b = { id: newId('bm'), surah: Number(surah), ayah: Number(ayah), note: '', createdAt: new Date().toISOString() };
    s.bookmarks.unshift(b);
  }
  b.note = String(note || '').trim();
  db.commit();
  res.json({ bookmark: { ...b, surahName: surahByN(b.surah)?.name } });
});

// Tadschwid-Text (farbig markiert) einer Sure inkl. Seiten-/Juzʼ-Nummer.
router.get('/quran/tajweed/:n', requireAuth, async (req, res) => {
  try {
    const data = await getTajweedSurah(req.params.n);
    res.json({ surah: data });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Sure nicht gefunden' });
    if (err.code === 'PROVIDER_UNAVAILABLE')
      return res.status(503).json({ error: 'Tadschwid-Text konnte nicht geladen werden. Bitte später erneut versuchen.' });
    res.status(500).json({ error: 'Serverfehler beim Laden des Tadschwid-Texts' });
  }
});

// Tafsir-Ausgaben (as-Saʿdī arabisch, Ibn Kathīr englisch) und Inhalt pro Ayah.
router.get('/quran/tafsir-editions', requireAuth, (_req, res) => res.json({ editions: listTafsirEditions() }));

router.get('/quran/tafsir/:surah/:ayah', requireAuth, async (req, res) => {
  try {
    const data = await getTafsir(req.params.surah, req.params.ayah, req.query.edition || 'saadi');
    res.json({ tafsir: data });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Ayah nicht gefunden' });
    if (err.code === 'PROVIDER_UNAVAILABLE')
      return res.status(503).json({ error: 'Tafsir konnte nicht geladen werden. Bitte später erneut versuchen.' });
    res.status(500).json({ error: 'Serverfehler beim Laden des Tafsir' });
  }
});

router.get('/quran/surah/:n', requireAuth, async (req, res) => {
  try {
    const data = await getSurah(req.params.n, {
      translation: req.query.translation || undefined,
      reciter: req.query.reciter || undefined,
    });
    res.json({ surah: data });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Sure nicht gefunden' });
    if (err.code === 'PROVIDER_UNAVAILABLE')
      return res.status(503).json({ error: 'Qur\'an-Daten konnten nicht geladen werden. Bitte Internetverbindung prüfen und erneut versuchen.' });
    res.status(500).json({ error: 'Serverfehler beim Laden der Sure' });
  }
});

// =============================================================================
// Hifz / Muraja'ah (Qur'an-Fortschritt)
// =============================================================================

const GOAL_TYPES = ['new_hifz', 'murajaah', 'consolidation', 'test'];

router.get('/surahs', requireAuth, (_req, res) => res.json({ surahs: SURAHS }));

function goalView(g) {
  const attempts = db.all('recitation_attempts').filter((a) => a.goalId === g.id).sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt));
  const rec = g.recording && !g.recording.file?.deleted ? g.recording : null;
  return {
    ...g,
    surahFromName: surahByN(g.surahFrom)?.name,
    surahToName: surahByN(g.surahTo)?.name,
    attemptCount: attempts.length,
    lastAttempt: attempts[0] || null,
    // Nur Metadaten der Schüler-Audioabgabe (die Datei selbst kommt über die Route).
    recording: rec ? { submittedAt: rec.submittedAt, mediaType: rec.file?.mediaType, originalName: rec.file?.originalName } : null,
  };
}

router.post('/quran-goals', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const { studentId, goalType, surahFrom, ayahFrom, surahTo, ayahTo, dueAt } = req.body || {};
  const student = findUserById(studentId);
  if (!student || !STUDENT_ROLES.includes(student.role)) return res.status(404).json({ error: 'Schüler nicht gefunden' });
  const classId = (student.classIds || []).find((c) => canManageClass(req.user, c));
  if (!classId) return res.status(403).json({ error: 'Kein Zugriff' });
  const span = ayahSpan(surahFrom, ayahFrom, surahTo, ayahTo);
  if (!span) return res.status(400).json({ error: 'Ungültiger Ayah-Bereich' });

  const goal = {
    id: newId('goal'),
    studentId,
    studentName: student.name,
    classId,
    goalType: GOAL_TYPES.includes(goalType) ? goalType : 'new_hifz',
    surahFrom: Number(surahFrom),
    ayahFrom: Number(ayahFrom),
    surahTo: Number(surahTo),
    ayahTo: Number(ayahTo),
    ayatCount: span,
    dueAt: dueAt || null,
    status: 'open',
    assignedBy: req.user.id,
    createdAt: new Date().toISOString(),
  };
  db.insert('quran_goals', goal);
  audit(req.user.id, 'quran.goal', 'quran_goal', goal.id);
  notify(studentId, { type: 'hifz_goal', level: 'info', title: 'Neues Qur\'an-Ziel', body: `${surahByN(goal.surahFrom)?.name} ${goal.ayahFrom} – ${surahByN(goal.surahTo)?.name} ${goal.ayahTo}`, deepLink: '/hifz' });
  res.json({ goal: goalView(goal) });
});

router.get('/quran-goals', requireAuth, (req, res) => {
  let list = db.all('quran_goals');
  if (STUDENT_ROLES.includes(req.user.role)) list = thisYearFor(req.user, list.filter((g) => g.studentId === req.user.id), (g) => g.createdAt);
  else if (req.user.role === ROLES.ELTERN) {
    const sid = req.query.studentId;
    if (sid && !(req.user.childIds || []).includes(sid)) return res.status(403).json({ error: 'Kein verknüpftes Kind' });
    const ids = sid ? [sid] : req.user.childIds || [];
    list = thisYearFor(req.user, list.filter((g) => ids.includes(g.studentId)), (g) => g.createdAt);
  } else if (isClassManager(req.user)) {
    list = list.filter((g) => canManageClass(req.user, g.classId));
    if (req.query.studentId) list = list.filter((g) => g.studentId === req.query.studentId);
  } else list = [];
  list = list.map(goalView).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // Fortschrittssumme (bestandene Hifz-/Festigungsziele)
  const memorizedAyat = list
    .filter((g) => g.status === 'passed' && (g.goalType === 'new_hifz' || g.goalType === 'consolidation'))
    .reduce((sum, g) => sum + g.ayatCount, 0);
  // Mitarbeit (Rezitation): Summe aus Punkten + Extra-Punkten aller Bewertungen –
  // fließt in die Mitarbeitsnote / das Zeugnis ein.
  const goalIds = new Set(list.map((g) => g.id));
  const myAttempts = db.all('recitation_attempts').filter((a) => goalIds.has(a.goalId));
  const points = myAttempts.reduce((s, a) => s + (Number(a.points) || 0), 0);
  const bonus = myAttempts.reduce((s, a) => s + (Number(a.bonus) || 0), 0);
  const mitarbeit = { points, bonus, total: points + bonus, count: myAttempts.length };
  res.json({ goals: list, summary: { memorizedAyat, mitarbeit } });
});

router.post('/quran-goals/:id/attempt', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const goal = byId('quran_goals', req.params.id);
  if (!goal) return res.status(404).json({ error: 'Ziel nicht gefunden' });
  if (cannotAssess(req.user,goal.studentId)) return res.status(403).json(independent);
  if (!canManageClass(req.user, goal.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  // Einfaches Bewertungsschema: Punkte (0–10), Extra-Punkte für Fleiß (0–5),
  // eine Kritik und „bestanden". (Ältere Detailfelder bleiben optional erhalten.)
  const { points, bonus, feedback, note, passed, tajwid, pronunciation, fluency, memorization, errorCount } = req.body || {};
  const clamp = (v, max) => (v === undefined || v === null || v === '' ? null : Math.max(0, Math.min(max, Number(v))));
  const kritik = (feedback ?? note ?? '').toString();
  const attempt = {
    id: newId('rec'),
    goalId: goal.id,
    studentId: goal.studentId,
    teacherId: req.user.id,
    teacherName: req.user.name,
    attemptedAt: new Date().toISOString(),
    points: clamp(points, 10),
    bonus: clamp(bonus, 5) || 0,
    feedback: kritik,
    note: kritik, // Abwärtskompatibilität (alte Anzeige)
    // Optionale Detailwerte (falls doch genutzt) – Standard leer.
    tajwid: clamp(tajwid, 10),
    pronunciation: clamp(pronunciation, 10),
    fluency: clamp(fluency, 10),
    memorization: clamp(memorization, 10),
    errorCount: errorCount === '' || errorCount === undefined ? null : Math.max(0, Number(errorCount)),
    passed: !!passed,
  };
  db.insert('recitation_attempts', attempt);
  if (passed) goal.status = 'passed';
  db.commit();
  audit(req.user.id, 'quran.attempt', 'quran_goal', goal.id, null, { passed: !!passed });
  notify(goal.studentId, {
    type: 'hifz_attempt',
    level: passed ? 'info' : 'warning',
    title: passed ? 'Qur\'an-Ziel bestanden' : 'Rezitation bewertet',
    body: `${surahByN(goal.surahFrom)?.name} ${goal.ayahFrom}–${goal.ayahTo}`,
    deepLink: '/hifz',
  });
  res.json({ attempt, goal: goalView(goal) });
});

router.get('/quran-goals/:id', requireAuth, (req, res) => {
  const goal = byId('quran_goals', req.params.id);
  if (!goal) return res.status(404).json({ error: 'Ziel nicht gefunden' });
  const student = findUserById(goal.studentId);
  const ok =
    (isClassManager(req.user) && canManageClass(req.user, goal.classId)) ||
    canViewStudent(req.user, student);
  if (!ok) return res.status(403).json({ error: 'Kein Zugriff' });
  const attempts = db.all('recitation_attempts').filter((a) => a.goalId === goal.id).sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt));
  res.json({ goal: goalView(goal), attempts });
});

// Schüler lädt zu Hause eine Audio-Rezitation zum Ziel hoch (Vorarbeit). Die
// Lehrkraft hört sie an und bewertet – oder prüft alternativ im Unterricht.
router.post('/quran-goals/:id/recording', requireAuth, requireRole(STUDENT_ROLES), upload.single('file'), async (req, res) => {
  const goal = byId('quran_goals', req.params.id);
  if (!goal) return res.status(404).json({ error: 'Ziel nicht gefunden' });
  if (goal.studentId !== req.user.id) return res.status(403).json({ error: 'Kein Zugriff' });
  if (!req.file) return res.status(400).json({ error: 'Bitte eine Audioaufnahme hochladen' });
  if (!String(req.file.mimetype || '').startsWith('audio'))
    return res.status(400).json({ error: 'Nur Audioaufnahmen sind erlaubt' });
  await persistUpload(req.file);
  goal.recording = {
    file: { id: newId('recf'), filename: req.file.filename, originalName: req.file.originalname, mediaType: req.file.mimetype, size: req.file.size },
    submittedAt: new Date().toISOString(),
  };
  db.commit();
  audit(req.user.id, 'quran.recording', 'quran_goal', goal.id);
  // Lehrkräfte der Klasse benachrichtigen.
  db.all('users')
    .filter((u) => canManageClass(u, goal.classId) && !isAdmin(u))
    .forEach((t) => notify(t.id, {
      type: 'hifz_recording',
      level: 'info',
      title: req.user.name,
      body: `Hifz-Aufnahme: ${surahByN(goal.surahFrom)?.name} – ${surahByN(goal.surahTo)?.name}`,
      deepLink: '/hifz',
    }));
  res.json({ goal: goalView(goal) });
});

// Audio-Abgabe abspielen (Schüler selbst, Lehrkraft der Klasse, Eltern des Kindes).
router.get('/quran-goals/:id/recording', requireAuth, async (req, res) => {
  const goal = byId('quran_goals', req.params.id);
  if (!goal || !goal.recording?.file) return res.status(404).json({ error: 'Keine Aufnahme' });
  const student = findUserById(goal.studentId);
  const ok =
    goal.studentId === req.user.id ||
    (isClassManager(req.user) && canManageClass(req.user, goal.classId)) ||
    canViewStudent(req.user, student);
  if (!ok) return res.status(403).json({ error: 'Kein Zugriff' });
  const f = goal.recording.file;
  const buf = await readFile(f.filename);
  if (!buf) return res.status(404).json({ error: 'Datei fehlt' });
  return sendBufferWithRange(req, res, buf, f.mediaType, f.originalName);
});

// =============================================================================
// KI-Rezitation: Übungsverläufe („Auswendig rezitieren")
// =============================================================================
// Gespeichert werden NUR Zahlen und Stellen einer Übung (welcher Bereich, wie
// viele Wörter erkannt/mitgelesen/nach Hilfe/ausgelassen, Hilfen) -- nie Audio.
// Sichtbar für die Person selbst und die Lehrkräfte ihrer Klasse. Die Erkennung
// ist eine Übungshilfe, keine Bewertung (Hinweis auch in der Oberfläche).
const MAX_RECITATION_SESSIONS = 300; // je Person, älteste fallen weg
const VERSE_KEY = /^\d{1,3}:\d{1,3}$/;
const WORD_KEY = /^\d{1,3}:\d{1,3}:\d{1,3}$/;
const intIn = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : 0);
const verseOrNull = (v) => (typeof v === 'string' && VERSE_KEY.test(v) ? v : null);

function cleanRecitationSession(body) {
  const b = body || {};
  if (typeof b.id !== 'string' || !/^rs_[a-z0-9]{8,32}$/.test(b.id)) return null;
  const started = Date.parse(b.startedAt);
  const ended = Date.parse(b.endedAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended) || ended < started) return null;
  const sc = b.scope || {};
  const scope = sc.kind === 'focused'
    ? { kind: 'focused', label: typeof sc.label === 'string' ? sc.label.slice(0, 80) : null, from: verseOrNull(sc.from), to: verseOrNull(sc.to) }
    : { kind: 'free' };
  const c = b.counts || {};
  return {
    id: b.id,
    startedAt: new Date(started).toISOString(),
    endedAt: new Date(ended).toISOString(),
    activeSec: intIn(b.activeSec, 86400),
    hiddenSec: intIn(b.hiddenSec, 86400),
    visibleSec: intIn(b.visibleSec, 86400),
    scope,
    from: verseOrNull(b.from),
    to: verseOrNull(b.to),
    pages: Array.isArray(b.pages) ? b.pages.filter((x) => Number.isInteger(x) && x >= 1 && x <= 604).slice(0, 60) : [],
    counts: { memory: intIn(c.memory, 100000), read: intIn(c.read, 100000), assisted: intIn(c.assisted, 100000), missed: intIn(c.missed, 100000) },
    hints: intIn(b.hints, 100000),
    ayahHints: intIn(b.ayahHints, 100000),
    peeks: intIn(b.peeks, 100000),
    relocations: intIn(b.relocations, 100000),
    suspected: intIn(b.suspected, 100000),
    wordIssues: Array.isArray(b.wordIssues) ? b.wordIssues.slice(0, 60)
      .filter(x => typeof x?.word === 'string' && WORD_KEY.test(x.word)
        && ['wrong_word', 'omitted_word', 'added_word', 'skipped_passage'].includes(x.kind))
      .map(({ word, kind }) => ({ word, kind })) : [],
    approximateWords: Array.isArray(b.approximateWords) ? b.approximateWords.filter(x => typeof x === 'string' && WORD_KEY.test(x)).slice(0, 60) : [],
    missedWords: Array.isArray(b.missedWords) ? b.missedWords.filter((x) => typeof x === 'string' && WORD_KEY.test(x)).slice(0, 60) : [],
    complete: b.complete === true,
  };
}

// Speichern/aktualisieren (gleiche ID = dieselbe Übung, z. B. nach Pause).
router.post('/recitation-sessions', requireAuth, (req, res) => {
  if (req.body?.owner && req.body.owner !== req.user.id) return res.status(409).json({ error: 'Konto gewechselt' });
  const data = cleanRecitationSession(req.body);
  if (!data) return res.status(400).json({ error: 'Ungültige Übungsdaten' });
  const all = db.all('recitation_sessions');
  const existing = all.find((x) => x.id === data.id);
  if (existing && existing.userId !== req.user.id) return res.status(403).json({ error: 'Kein Zugriff' });
  if (existing && existing.endedAt > data.endedAt) return res.json({ ok: true });
  if (existing) Object.assign(existing, data, { updatedAt: new Date().toISOString() });
  else {
    all.push({ ...data, userId: req.user.id, userName: req.user.name, classIds: [...(req.user.classIds || [])], createdAt: new Date().toISOString() });
    // Speicher klein halten: je Person nur die neuesten Übungen.
    const mine = all.filter((x) => x.userId === req.user.id).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    for (const old of mine.slice(MAX_RECITATION_SESSIONS)) all.splice(all.indexOf(old), 1);
  }
  db.commit();
  res.json({ ok: true });
});

// Eigene Übungen, die eines Schülers (Lehrkraft der Klasse) oder einer Klasse.
router.get('/recitation-sessions', requireAuth, (req, res) => {
  const { studentId, classId } = req.query;
  let list;
  if (classId) {
    if (!isClassManager(req.user) || !canManageClass(req.user, classId)) return res.status(403).json({ error: 'Kein Zugriff' });
    const students = new Set(db.all('users').filter((u) => STUDENT_ROLES.includes(u.role) && (u.classIds || []).includes(classId)).map((u) => u.id));
    list = db.all('recitation_sessions').filter((x) => students.has(x.userId));
  } else if (studentId && studentId !== req.user.id) {
    const student = findUserById(studentId);
    if (!student || !isClassManager(req.user) || !(student.classIds || []).some((c) => canManageClass(req.user, c))) return res.status(403).json({ error: 'Kein Zugriff' });
    list = db.all('recitation_sessions').filter((x) => x.userId === studentId);
  } else list = db.all('recitation_sessions').filter((x) => x.userId === req.user.id);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  res.json({ sessions: [...list].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit).map(({ classIds, ...x }) => x) });
});

router.delete('/recitation-sessions/:id', requireAuth, (req, res) => {
  const all = db.all('recitation_sessions');
  const i = all.findIndex((x) => x.id === req.params.id && x.userId === req.user.id);
  if (i < 0) return res.status(404).json({ error: 'Nicht gefunden' });
  all.splice(i, 1);
  db.commit();
  res.json({ ok: true });
});

// =============================================================================
// Prüfungen / Quiz
// =============================================================================

// Punkte einer Abgabe berechnen (Auto für Choice, manuell für Freitext).
function computeScores(exam, attempt) {
  let mc = 0;
  let manual = 0;
  let max = 0;
  let pendingText = 0;
  for (const q of exam.questions) {
    max += q.points || 0;
    const ans = (attempt.answers || []).find((a) => a.questionId === q.id) || {};
    if (q.type === 'text') {
      if (typeof ans.awardedPoints === 'number') manual += ans.awardedPoints;
      else pendingText++;
    } else {
      const sel = new Set(ans.selected || []);
      const cor = new Set(q.correct || []);
      if (cor.size > 0 && sel.size === cor.size && [...cor].every((c) => sel.has(c))) mc += q.points || 0;
    }
  }
  const total = mc + manual;
  return { total, max, pendingText, percent: max ? Math.round((total / max) * 100) : 0 };
}

// Prüfung ohne Lösungen (für Schüler beim Ablegen).
function fileMeta(f) {
  return { id: f.id, originalName: f.originalName, mediaType: f.mediaType, size: f.size };
}

function examForStudent(exam) {
  return {
    id: exam.id,
    title: exam.title,
    description: exam.description,
    link: exam.link || null,
    subjectName: findSubject(exam.subjectId)?.name || null,
    passPercentage: exam.passPercentage,
    // Angehängte Aufgabe (Audio gesprochen / PDF-Klausur) zum Anhören/Herunterladen.
    files: (exam.files || []).map(fileMeta),
    questions: exam.questions.map((q) => ({
      id: q.id,
      type: q.type,
      prompt: q.prompt,
      points: q.points,
      options: (q.options || []).map((o) => ({ id: o.id, text: o.text })),
    })),
  };
}

router.post('/exams', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const { classId, subjectId, title, description, passPercentage, questions, link, targetStudentIds } = req.body || {};
  if (!canManageClass(req.user, classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  if (!activeClass(classId)) return res.status(400).json({ error: 'Keine aktive Klasse ausgewählt.' });
  if (targetStudentIds !== undefined && (!Array.isArray(targetStudentIds) ||
      targetStudentIds.some(id => !activeStudentIn(findUserById(id), classId))))
    return res.status(400).json({ error: 'Die Auswahl passt nicht zur Klasse. Bitte die Schüler erneut auswählen.' });
  if (typeof title !== 'string' || !title.trim()) return res.status(400).json({ error: 'Titel erforderlich' });
  const cleanLink = typeof link === 'string' && /^https?:\/\//i.test(link.trim()) ? link.trim() : '';
  const qList = Array.isArray(questions) ? questions : [];
  const threshold = passPercentage == null || passPercentage === '' ? 50 : Number(passPercentage);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100)
    return res.status(400).json({ error: 'Bitte eine Bestehensgrenze von 0 bis 100 Prozent angeben.' });
  if (qList.some(q => q?.type !== 'text' && (!Array.isArray(q?.options) || !Array.isArray(q?.correct))))
    return res.status(400).json({ error: 'Bitte die Antwortmöglichkeiten prüfen.' });
  // Kein Zwang mehr zu Fragen/Link: eine Prüfung darf auch nur aus einer
  // angehängten Aufgabe (Audio/PDF) bestehen (Dateien werden danach angehängt).

  if (qList.some(q => !q || (q.points !== undefined && (!Number.isSafeInteger(Number(q.points)) || Number(q.points) < 1))))
    return res.status(400).json({ error: 'Jede Frage braucht eine positive ganze Punktzahl.' });
  const parsed = qList.map((q, i) => {
    const type = ['single', 'multi', 'text'].includes(q.type) ? q.type : 'single';
    const options = type === 'text' ? [] : (q.options || []).map((o, j) => ({ id: `o${i}_${j}`, text: String(o?.text || '').trim() }));
    const correct = type === 'text' ? [] : (q.correct || []).map((idx) => `o${i}_${idx}`);
    return {
      id: `q${i}`,
      type,
      prompt: String(q.prompt || '').trim(),
      points: Number(q.points ?? 1),
      options,
      correct,
    };
  });
  if (parsed.some((q) => !q.prompt)) return res.status(400).json({ error: 'Jede Frage braucht einen Text' });
  if (parsed.some((q) => q.type !== 'text' && q.options.length < 2))
    return res.status(400).json({ error: 'Choice-Fragen brauchen mind. 2 Optionen' });
  if (parsed.some(q => q.type !== 'text' && (!q.correct.length || (q.type === 'single' && q.correct.length !== 1) ||
      q.options.some(o => !o.text) || q.correct.some(id => !q.options.some(o => o.id === id)))))
    return res.status(400).json({ error: 'Bitte richtige Antwort(en) markieren' });

  const exam = {
    id: newId('exam'),
    classId,
    subjectId: findSubject(subjectId) ? subjectId : null,
    title: title.trim(),
    description: description || '',
    link: cleanLink,
    // Leer = ganze Klasse; sonst nur diese Schüler (Einzelzuweisung).
    targetStudentIds: [...new Set(targetStudentIds || [])],
    passPercentage: threshold,
    questions: parsed,
    status: 'draft',
    createdBy: req.user.id,
    createdAt: new Date().toISOString(),
  };
  db.insert('exams', exam);
  audit(req.user.id, 'exam.create', 'exam', exam.id);
  res.json({ exam });
});

router.post('/exams/:id/publish', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const exam = byId('exams', req.params.id);
  if (!exam) return res.status(404).json({ error: 'Prüfung nicht gefunden' });
  if (!canManageClass(req.user, exam.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  if (exam.status === 'published') return res.json({ ok: true });
  const targets = examTargets(exam);
  if (!activeClass(exam.classId) || (exam.targetStudentIds?.length && targets.length !== new Set(exam.targetStudentIds).size))
    return res.status(409).json({ error: 'Die Klassenzuordnung hat sich geändert. Bitte die Auswahl prüfen.' });
  exam.status = 'published';
  notifyBatch(targets.map(userId => ({
    userId, type: 'exam_published', refId: exam.id, level: 'info', title: 'Neue Prüfung', body: exam.title, deepLink: '/pruefungen',
  })));
  audit(req.user.id, 'exam.publish', 'exam', exam.id);
  res.json({ ok: true });
});

function targetStudentsOfClass(classId) {
  return db.all('users').filter(u => activeStudentIn(u, classId)).map(u => u.id);
}

/** Zielschüler einer Prüfung: leere Zuweisung = ganze Klasse, sonst die zugewiesenen. */
function examTargets(exam) {
  const all = targetStudentsOfClass(exam.classId);
  return exam.targetStudentIds?.length ? all.filter((id) => exam.targetStudentIds.includes(id)) : all;
}

/** Ist der Schüler Ziel dieser Prüfung? */
function examTargetsStudent(exam, studentId) {
  return !exam.targetStudentIds?.length || exam.targetStudentIds.includes(studentId);
}

function availableExam(exam, pupil) {
  return exam?.status === 'published' && activeClass(exam.classId) && activeStudentIn(pupil, exam.classId) &&
    examTargetsStudent(exam, pupil.id) && (!exam.createdAt || inWindow(exam.createdAt, yearWin()));
}

function notifyExamSubmission(exam, pupil) {
  notifyBatch(classManagersOfClasses([exam.classId]).map(t => ({
    userId: t.id, type: 'exam_submitted', refId: exam.id, level: 'info', title: pupil.name,
    body: `Prüfung „${exam.title}“ abgegeben`, deepLink: '/pruefungen',
  })));
}

router.get('/exams', requireAuth, (req, res) => {
  if (STUDENT_ROLES.includes(req.user.role)) {
    const list = db.all('exams').filter(e => availableExam(e, req.user))
      .map((e) => {
        const att = db.all('exam_attempts').find((a) => a.examId === e.id && a.studentId === req.user.id);
        let studentStatus = 'open';
        let result = null;
        if (att) {
          studentStatus = att.status === 'released' ? 'released' : att.status === 'submitted' ? 'submitted' : 'in_progress';
          if (att.status === 'released') result = { total: att.total, max: att.max, percent: att.percent, passed: typeof att.percent === 'number' ? att.percent >= e.passPercentage : null };
        }
        return { id: e.id, title: e.title, subjectName: findSubject(e.subjectId)?.name || null, questionCount: e.questions.length, link: e.link || null, linkOnly: !!e.link && e.questions.length === 0, studentStatus, result };
      });
    return res.json({ exams: list });
  }
  if (isClassManager(req.user)) {
    const list = db
      .all('exams')
      .filter((e) => canManageClass(req.user, e.classId))
      .map((e) => {
        const attempts = db.all('exam_attempts').filter((a) => a.examId === e.id);
        return {
          id: e.id,
          title: e.title,
          className: findClass(e.classId)?.name,
          subjectName: findSubject(e.subjectId)?.name || null,
          status: e.status,
          questionCount: e.questions.length,
          submitted: attempts.filter((a) => a.status !== 'in_progress').length,
          pendingGrading: attempts.filter((a) => a.status === 'submitted').length,
        };
      });
    return res.json({ exams: list });
  }
  // Eltern: Prüfungen ihrer Kinder mit Stand und freigegebenem Ergebnis -- nur
  // zum Ansehen, ohne Fragen, Antworten oder Lösungen.
  if (req.user.role === ROLES.ELTERN) {
    const list = [];
    for (const childId of req.user.childIds || []) {
      const child = findUserById(childId);
      if (!child) continue;
      for (const e of db.all('exams')) {
        if (!availableExam(e, child)) continue;
        const att = db.all('exam_attempts').find((a) => a.examId === e.id && a.studentId === child.id);
        const studentStatus = !att ? 'open' : att.status === 'released' ? 'released' : att.status === 'submitted' ? 'submitted' : 'in_progress';
        const result = att?.status === 'released' ? { total: att.total, max: att.max, percent: att.percent, passed: typeof att.percent === 'number' ? att.percent >= e.passPercentage : null } : null;
        list.push({ id: e.id, title: e.title, subjectName: findSubject(e.subjectId)?.name || null, questionCount: e.questions.length, linkOnly: !!e.link && e.questions.length === 0, studentStatus, result, childId: child.id, childName: child.name, readOnly: true });
      }
    }
    return res.json({ exams: list });
  }
  res.json({ exams: [] });
});

// Detail: Schüler bekommt Prüfung ohne Lösungen (+ eigener Versuch), Verwalter alles.
router.get('/exams/:id', requireAuth, (req, res) => {
  const exam = byId('exams', req.params.id);
  if (!exam) return res.status(404).json({ error: 'Prüfung nicht gefunden' });
  if (STUDENT_ROLES.includes(req.user.role)) {
    if (!availableExam(exam, req.user))
      return res.status(403).json({ error: 'Kein Zugriff' });
    const att = db.all('exam_attempts').find((a) => a.examId === exam.id && a.studentId === req.user.id);
    let attempt = null;
    if (att) {
      // Vor der Freigabe nur eigene Eingaben, keine vorläufigen Punkte.
      const answers = att.status === 'released' ? att.answers : att.answers.map(({ questionId, text, selected }) => ({ questionId, text, selected }));
      attempt = { id: att.id, status: att.status, answers, responseFiles: (att.responseFiles || []).map(fileMeta) };
      if (att.status === 'released') {
        attempt.total = att.total;
        attempt.max = att.max;
        attempt.percent = att.percent;
        attempt.passed = typeof att.percent === 'number' ? att.percent >= exam.passPercentage : null;
        attempt.feedback = att.feedback || '';
        attempt.correctedFile = att.correctedFile ? fileMeta(att.correctedFile) : null;
        attempt.solutions = exam.questions.map((q) => ({ id: q.id, correct: q.correct }));
      }
    }
    return res.json({ exam: examForStudent(exam), attempt, passPercentage: exam.passPercentage });
  }
  if (!canManageClass(req.user, exam.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  res.json({ exam });
});

// Versuch starten
router.post('/exams/:id/attempt', requireAuth, requireRole(STUDENT_ROLES), (req, res) => {
  const exam = byId('exams', req.params.id);
  if (!availableExam(exam, req.user))
    return res.status(403).json({ error: 'Kein Zugriff' });
  let att = db.all('exam_attempts').find((a) => a.examId === exam.id && a.studentId === req.user.id);
  if (!att) {
    att = {
      id: newId('att'),
      examId: exam.id,
      classId: exam.classId,
      studentId: req.user.id,
      studentName: req.user.name,
      answers: [],
      status: 'in_progress',
      startedAt: new Date().toISOString(),
      submittedAt: null,
      total: null,
      max: null,
      percent: null,
      releasedAt: null,
    };
    db.insert('exam_attempts', att);
  }
  res.json({ attempt: { id: att.id, status: att.status } });
});

// Abgeben (Auto-Korrektur der Choice-Fragen)
router.post('/exams/:id/submit', requireAuth, requireRole(STUDENT_ROLES), (req, res) => {
  const exam = byId('exams', req.params.id);
  if (!exam) return res.status(404).json({ error: 'Prüfung nicht gefunden' });
  // Abgeben nur, solange die Prüfung veröffentlicht und dem Schüler zugewiesen ist.
  if (!availableExam(exam, req.user))
    return res.status(403).json({ error: 'Kein Zugriff' });
  const att = db.all('exam_attempts').find((a) => a.examId === exam.id && a.studentId === req.user.id);
  if (!att) return res.status(400).json({ error: 'Kein aktiver Versuch' });
  if (att.status !== 'in_progress') return res.status(400).json({ error: 'Bereits abgegeben' });
  const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
  const validated = exam.questions.map((q) => {
    const a = answers.find((x) => x?.questionId === q.id) || {};
    return q.type === 'text'
      ? { questionId: q.id, text: String(a.text || '').trim() }
      : { questionId: q.id, selected: Array.isArray(a.selected)
        ? a.selected.map((v) => Number.isInteger(v) ? q.options[v]?.id : v).filter((v) => q.options.some((o) => o.id === v))
        : [] };
  });
  if (validated.length && !validated.some((a) => a.text || a.selected?.length))
    return res.status(400).json({ error: 'Bitte beantworte mindestens eine Frage.' });
  att.answers = validated;
  att.submittedAt = new Date().toISOString();
  att.status = 'submitted';
  const sc = computeScores(exam, att);
  att.total = sc.total;
  att.max = sc.max;
  att.percent = sc.percent;
  db.commit();
  notifyExamSubmission(exam, req.user);
  res.json({ ok: true });
});

// Versuche einer Prüfung (Verwalter, zum Bewerten)
router.get('/exams/:id/attempts', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const exam = byId('exams', req.params.id);
  if (!exam) return res.status(404).json({ error: 'Prüfung nicht gefunden' });
  if (!canManageClass(req.user, exam.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const attempts = db.all('exam_attempts').filter((a) => a.examId === exam.id && a.status !== 'in_progress');
  res.json({ exam, attempts: attempts.map(a => ({ ...a, revision: a.revision ?? 0 })) });
});

// Freitext bewerten + Ergebnis freigeben
router.post('/attempts/:id/grade', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const att = byId('exam_attempts', req.params.id);
  if (!att) return res.status(404).json({ error: 'Versuch nicht gefunden' });
  if (cannotAssess(req.user,att.studentId)) return res.status(403).json(independent);
  if (!canManageClass(req.user, att.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const exam = byId('exams', att.examId);
  if (!exam?.questions?.length) return res.status(400).json({ error: 'Dateiprüfung bitte über die Rückgabe korrigieren.' });
  if (att.status !== 'submitted') return staleCorrection(res);
  const { awarded = {}, release = false, revision } = req.body || {};
  if ((revision ?? 0) !== (att.revision || 0)) return staleCorrection(res);
  if (!awarded || typeof awarded !== 'object' || Array.isArray(awarded) || typeof release !== 'boolean')
    return res.status(400).json({ error: 'Ungültige Bewertung' });
  const answers = exam.questions.map(q => att.answers.find(a => a.questionId === q.id) || { questionId: q.id });
  for (const [id, value] of Object.entries(awarded)) {
    const index = exam.questions.findIndex(q => q.id === id && q.type === 'text');
    if (index < 0) return res.status(400).json({ error: 'Ungültige Freitextfrage' });
    // Leer = noch offen. Explizite 0 = korrigiert, keine Punkte.
    const empty = value === '' || value === null;
    const points = Number(value);
    if (!empty && (!(typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) ||
        !Number.isInteger(points) || points < 0 || points > exam.questions[index].points))
      return res.status(400).json({ error: 'Die Punkte müssen ganzzahlig sein und im angegebenen Bereich liegen.' });
    answers[index] = { ...answers[index], awardedPoints: empty ? null : points };
  }
  const sc = computeScores(exam, { answers });
  if (release && sc.pendingText)
    return res.status(400).json({ error: 'Bitte alle Freitextfragen bewerten. Auch 0 Punkte ausdrücklich eintragen.' });
  const priorGrade = { released: att.status === 'released', revision: att.revision || 0 };
  att.answers = answers;
  att.revision = (att.revision || 0) + 1;
  att.total = sc.total;
  att.max = sc.max;
  att.percent = sc.percent;
  if (release) {
    att.status = 'released';
    att.releasedAt = new Date().toISOString();
    notify(att.studentId, {
      type: 'exam_result', refId: exam.id,
      level: 'info',
      title: 'Prüfungsergebnis',
      body: `${exam.title}: ${att.total}/${att.max} Punkte`,
      deepLink: '/pruefungen',
    });
  }
  db.commit();
  audit(req.user.id, 'exam.grade', 'attempt', att.id, priorGrade, { released: att.status === 'released', revision: att.revision });
  res.json({ ok: true, scores: sc, revision: att.revision });
});

// --- Datei-/Audio-Prüfungen --------------------------------------------------
// Prüfung per Audio erstellen (Lehrer spricht die Aufgabe ein) bzw. PDF-Klausur
// anhängen. Die Schüler hören/laden die Aufgabe, geben ggf. eine Datei ab und
// bekommen sie korrigiert (Punkte + Rückmeldung + optional korrigierte Datei)
// zurück – auch ohne Multiple-Choice-Fragen.

// Aufgabe-Dateien an eine Prüfung anhängen (Audio/PDF).
router.post('/exams/:id/files', requireAuth, requireRole(CLASS_MANAGERS), upload.array('files', 6), async (req, res) => {
  const exam = byId('exams', req.params.id);
  if (!exam) return res.status(404).json({ error: 'Prüfung nicht gefunden' });
  if (!canManageClass(req.user, exam.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  await Promise.all((req.files || []).map((f) => persistUpload(f)));
  const files = (req.files || []).map((f) => ({ id: newId('examf'), filename: f.filename, originalName: f.originalname, mediaType: f.mimetype, size: f.size }));
  exam.files = [...(exam.files || []), ...files];
  db.commit();
  audit(req.user.id, 'exam.files', 'exam', exam.id);
  res.json({ files: exam.files.map(fileMeta) });
});

// Aufgabe-Datei einer Prüfung ausliefern (Zielschüler oder Verwalter).
router.get('/exams/:id/file/:fileId', requireAuth, async (req, res) => {
  const exam = byId('exams', req.params.id);
  if (!exam) return res.status(404).json({ error: 'Nicht gefunden' });
  const allowed =
    canManageClass(req.user, exam.classId) ||
    availableExam(exam, req.user);
  if (!allowed) return res.status(403).json({ error: 'Kein Zugriff' });
  const f = (exam.files || []).find((x) => x.id === req.params.fileId);
  if (!f) return res.status(404).json({ error: 'Datei fehlt' });
  const buf = await readFile(f.filename);
  if (!buf) return res.status(404).json({ error: 'Datei fehlt' });
  return sendBufferWithRange(req, res, buf, f.mediaType, f.originalName);
});

// Schüler gibt eine Datei-/Audio-Antwort ab.
router.post('/exams/:id/response', requireAuth, requireRole(STUDENT_ROLES), upload.array('files', 5), async (req, res) => {
  const exam = byId('exams', req.params.id);
  if (!availableExam(exam, req.user))
    return res.status(403).json({ error: 'Kein Zugriff' });
  if (!(req.files || []).length) return res.status(400).json({ error: 'Bitte eine Datei/Aufnahme hochladen' });
  // Die Upload-Middleware hat die Dateien bereits gespeichert. Status, Anhänge
  // und Version ohne weitere Wartezeit zusammen aktualisieren.
  let att = db.all('exam_attempts').find(a => a.examId === exam.id && a.studentId === req.user.id);
  if (att?.status === 'released') return staleCorrection(res);
  const now = new Date().toISOString();
  const files = req.files.map(f => ({ id: newId('respf'), filename: f.filename, originalName: f.originalname, mediaType: f.mimetype, size: f.size }));
  if (!att) {
    att = { id: newId('att'), examId: exam.id, classId: exam.classId, studentId: req.user.id, studentName: req.user.name,
      answers: [], status: 'in_progress', startedAt: now, submittedAt: null, total: null, max: null, percent: null, releasedAt: null };
    db.all('exam_attempts').push(att);
  }
  att.responseFiles = [...(att.responseFiles || []), ...files];
  if (!exam.questions.length || att.status === 'submitted') {
    att.status = 'submitted';
    att.submittedAt = now;
    att.revision = (att.revision || 0) + 1;
    notifyExamSubmission(exam, req.user);
  } else db.commit();
  res.json({ ok: true, status: att.status });
});

// Antwort-/Korrektur-Datei eines Versuchs ausliefern (Verwalter oder eigener Schüler).
router.get('/attempts/:id/file/:fileId', requireAuth, async (req, res) => {
  const att = byId('exam_attempts', req.params.id);
  if (!att) return res.status(404).json({ error: 'Nicht gefunden' });
  const ok = canManageClass(req.user, att.classId) ||
    (att.studentId === req.user.id && availableExam(byId('exams', att.examId), req.user));
  if (!ok) return res.status(403).json({ error: 'Kein Zugriff' });
  const f = [...(att.responseFiles || []), att.correctedFile].filter(Boolean).find((x) => x.id === req.params.fileId);
  if (!f) return res.status(404).json({ error: 'Datei fehlt' });
  const buf = await readFile(f.filename);
  if (!buf) return res.status(404).json({ error: 'Datei fehlt' });
  return sendBufferWithRange(req, res, buf, f.mediaType, f.originalName);
});

// Lehrer gibt korrigiert zurück: Punkte + Rückmeldung + optional korrigierte Datei.
router.post('/attempts/:id/return', requireAuth, requireRole(CLASS_MANAGERS), upload.single('file'), async (req, res) => {
  const att = byId('exam_attempts', req.params.id);
  if (!att) return res.status(404).json({ error: 'Versuch nicht gefunden' });
  if (cannotAssess(req.user,att.studentId)) return res.status(403).json(independent);
  if (!canManageClass(req.user, att.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const exam = byId('exams', att.examId);
  if (!exam || exam.questions.length) return res.status(400).json({ error: 'Bitte die einzelnen Fragen bewerten.' });
  if (att.status !== 'submitted' || (req.body?.revision !== undefined && Number(req.body.revision) !== (att.revision || 0)))
    return staleCorrection(res);
  const parsePoints = v => v == null || v === '' ? null :
    (typeof v === 'number' || (typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v))) ? Number(v) : NaN;
  const points = parsePoints(req.body?.points);
  const maxPoints = parsePoints(req.body?.maxPoints);
  if ((points != null || maxPoints != null) && (!Number.isFinite(points) || !Number.isFinite(maxPoints) ||
      maxPoints <= 0 || points < 0 || points > maxPoints))
    return res.status(400).json({ error: 'Punkte und Höchstpunktzahl bitte zusammen und im gültigen Bereich angeben.' });
  if (req.file) {
    att.correctedFile = { id: newId('corrf'), filename: req.file.filename, originalName: req.file.originalname, mediaType: req.file.mimetype, size: req.file.size };
  }
  att.feedback = (req.body?.feedback || '').toString();
  if (points != null) { att.total = points; att.max = maxPoints; att.percent = Math.round((points / maxPoints) * 100); }
  att.revision = (att.revision || 0) + 1;
  att.status = 'released';
  att.releasedAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'exam.return', 'attempt', att.id);
  notify(att.studentId, { type: 'exam_result', refId: exam.id, level: 'info', title: 'Prüfung korrigiert', body: `${exam?.title || 'Prüfung'}${points != null ? `: ${points}${att.max ? '/' + att.max : ''} Punkte` : ''}`, deepLink: '/pruefungen' });
  res.json({ ok: true });
});

// =============================================================================
// Berichte / Zeugnisse
// =============================================================================

// Aggregiert Kennzahlen eines Schülers – optional für ein Zeitfenster
// { from, to } (z. B. Monatsauswertung). Ohne Fenster: gesamter Zeitraum.
function reportData(studentId, givenWin, classId) {
  const win = givenWin || yearWin(); // Standard: laufendes Schuljahr
  // Nur die Stammklasse zählt; Einträge aus Zusatzkursen bleiben außen vor.
  const asgs = studentAssignments(studentId, [classId]).filter(a => inWindow(a.dueAt || a.createdAt, win));
  const hw = { total: asgs.length, passed: 0, submitted: 0, revision: 0, missed: 0, open: 0 };
  asgs.forEach((a) => {
    if (a.status === 'passed') hw.passed++;
    else if (a.status === 'submitted') hw.submitted++;
    else if (a.status === 'revision_required') hw.revision++;
    else if (a.status === 'missed') hw.missed++;
    else hw.open++;
  });
  const quizzes=db.all('quiz_games').filter(g=>g.mode==='homework'&&g.classId===classId&&g.roster?.includes(studentId)&&inWindow(new Date(g.deadline).toISOString(),win));
  hw.quizOpen=quizzes.filter(g=>!g.closed&&Date.now()<g.deadline&&!g.players.some(p=>p.id===studentId&&p.answers.length===g.items.length)).length;
  hw.quizMissed=quizzes.filter(g=>!g.closed&&Date.now()>=g.deadline&&!g.players.some(p=>p.id===studentId&&p.answers.length===g.items.length)).length;
  const beh = db.all('behavior_records').filter((r) => r.studentId === studentId && r.classId === classId && (!win || inWindow(r.createdAt, win)));
  const attempts = db.all('exam_attempts').filter((a) => a.studentId === studentId && a.classId === classId && a.status === 'released' && typeof a.percent === 'number' && (!win || inWindow(a.releasedAt, win)));
  const exams = attempts.length
    ? { count: attempts.length, avgPercent: Math.round(attempts.reduce((s, a) => s + a.percent, 0) / attempts.length) }
    : { count: 0, avgPercent: 0 };
  // Aktivitäten/Spiele & sonstige Rückgaben des Schülers.
  const acts = db.all('activities').filter((a) => a.studentId === studentId && a.classId === classId && (!win || inWindow(a.createdAt, win)));
  const scored = acts.filter((a) => a.countsForGrade !== false && typeof a.points === 'number' && typeof a.maxPoints === 'number' && a.maxPoints > 0);
  const activities = {
    count: acts.length,
    scoredCount: scored.length,
    avgPercent: scored.length ? Math.round(scored.reduce((s, a) => s + (a.points / a.maxPoints) * 100, 0) / scored.length) : 0,
  };
  // Eingereichte Audios (Sprach-/Rezitations-Abgaben) – eigene Kennzahl.
  const subs = db.all('submissions').filter((s) => s.studentId === studentId && s.classId === classId && (!win || inWindow(s.submittedAt, win)));
  const audios = { count: subs.filter((s) => (s.files || []).some((f) => String(f.mediaType || '').startsWith('audio'))).length };
  // Mitarbeit (Rezitation): bewertete Hifz-/Muraja'ah-Rezitationen (Punkte + Fleiß-Bonus).
  const recs = db.all('recitation_attempts').filter((a) => a.studentId === studentId && a.classId === classId && typeof a.points === 'number' && (!win || inWindow(a.attemptedAt, win)));
  const mitarbeit = recs.length
    ? { count: recs.length, avgPercent: Math.round(recs.reduce((s, a) => s + Math.min(100, (a.points / 10) * 100 + (a.bonus || 0) * 4), 0) / recs.length) }
    : { count: 0, avgPercent: 0 };
  return {
    attendance: attendanceStats(studentId, win, { classId }),
    homework: hw,
    behavior: {
      positive: beh.filter((r) => r.tone === 'positive').length,
      hinweis: beh.filter((r) => r.tone === 'negative').length,
    },
    exams,
    activities,
    audios,
    mitarbeit,
  };
}

// Live-Leistungsstand + Notenvorschlag eines Schülers (immer aus aktuellen
// Daten), optional für ein Zeitfenster (Monatsauswertung).
function studentStanding(studentId, win, classId) {
  const data = reportData(studentId, win, classId);
  return { data, standing: computeStanding(data, gradeWeights()), window: win || null };
}
// Zeitfenster aus Query lesen: ?month=YYYY-MM oder ?from=YYYY-MM-DD&to=YYYY-MM-DD.
/** Schuljahr „2025“ -> 1.9.2025 bis 31.8.2026 (nur gültige, nicht zukünftige Jahre). */
function schoolYearWin(year) {
  const y = Number(year);
  const current = Number(schoolYearStart().slice(0, 4));
  if (!Number.isInteger(y) || y < current - 10 || y > current) return null;
  return { from: `${y}-09-01`, to: `${y + 1}-08-31` };
}
function winFromQuery(q) {
  if (q.schoolYear) return schoolYearWin(q.schoolYear);
  if (q.month && /^\d{4}-\d{2}$/.test(q.month)) {
    const [y, m] = q.month.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    return { from: `${q.month}-01`, to: `${q.month}-${String(last).padStart(2, '0')}` };
  }
  if (q.from || q.to) return { from: q.from || null, to: q.to || null };
  return null;
}

// --- Zeugnisnoten (Fachnoten + Durchschnitt) ---------------------------------
router.patch('/classes/:id/report-template',requireAuth,requireRole(ROLES.KLASSENLEHRER,ROLES.LEITUNG,ROLES.SUPER_ADMIN),(req,res)=>{
  const c=byId('classes',req.params.id);
  if(!c||!canManageClass(req.user,c.id)||c.kind==='extra')return res.sendStatus(403);
  const names=req.body?.names;
  if(!Array.isArray(names)||!names.length||names.length>25||names.some(n=>typeof n!=='string'||!n.trim()||n.length>60)||new Set(names.map(n=>n.trim().toLowerCase())).size!==names.length)
    return res.status(400).json({error:'Bitte 1 bis 25 unterschiedliche Fächer angeben.'});
  if((c.reportVersion||0)!==req.body.version)return staleCorrection(res);
  c.reportSubjects=names.map(n=>SUBJECTS.find(x=>x.name===n.trim())||{name:n.trim(),id:newId('fach')});
  c.reportVersion=(c.reportVersion||0)+1;
  db.commit();
  audit(req.user.id,'report.template','class',c.id);
  res.json({subjects:c.reportSubjects,version:c.reportVersion});
});
function emptyGrades(subjects=SUBJECTS) {
  return subjects.map((s) => ({ subject: s.id, grade: null }));
}
// Grades mit allen aktuellen Fächern abgleichen (neue Fächer ergänzen, Reihenfolge halten).
function normalizeGrades(existing,subjects=SUBJECTS) {
  const by = new Map((existing || []).map((g) => [String(g.subject), g.grade]));
  return subjects.map((s) => {
    const v = by.get(s.id);
    const num = Number(v);
    const grade = v == null || v === '' || Number.isNaN(num) ? null : Math.min(6, Math.max(1, num));
    return { subject: s.id, grade };
  });
}
function averageOf(grades) {
  const vals = (grades || []).map((g) => g.grade).filter((v) => typeof v === 'number' && v >= 1 && v <= 6);
  if (!vals.length) return null;
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100;
}
// Bericht für die Ausgabe anreichern: berechneter Ø + effektiver Ø (Override greift).
function reportView(r) {
  const average = averageOf(r.grades);
  const override = typeof r.averageOverride === 'number' ? r.averageOverride : null;
  return { ...r, revision: r.revision ?? 0, grades: r.grades || emptyGrades(), average, averageOverride: override, effectiveAverage: override != null ? override : average };
}

router.get('/report-periods', requireAuth, requireRole(CLASS_MANAGERS), (_req, res) => {
  res.json({ periods: db.all('report_periods') });
});

router.post('/report-periods', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const { name, reportType, startsOn, endsOn } = req.body || {};
  if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Name erforderlich' });
  if ((startsOn && !validDay(startsOn)) || (endsOn && !validDay(endsOn)) || (startsOn && endsOn && startsOn > endsOn))
    return res.status(400).json({ error: 'Bitte einen gültigen Berichtszeitraum wählen.' });
  if(reportType==='half' && db.all('report_periods').some(r=>r.startsOn===startsOn&&r.endsOn===endsOn))
    return res.status(409).json({error:'Dieser Zeitraum ist bereits vorhanden.'});
  const p = {
    id: newId('period'),
    name: name.trim(),
    reportType: reportType || 'custom',
    startsOn: startsOn || null,
    endsOn: endsOn || null,
    createdAt: new Date().toISOString(),
  };
  db.insert('report_periods', p);
  res.json({ period: p });
});

function periodWindow(period) {
  return period?.startsOn || period?.endsOn ? { from: period.startsOn || null, to: period.endsOn || null } : null;
}

function reportFor(reports, studentId, classId, period) {
  return reports.find(r => r.studentId === studentId && r.classId === classId && r.periodId === period.id &&
    (periodWindow(period) || inWindow(r.createdAt, yearWin())));
}

// Bericht erzeugen/aktualisieren (Kennzahlen frisch aggregiert). Verwalter.
router.post('/reports', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const { studentId, periodId } = req.body || {};
  const student = findUserById(studentId);
  if (!student || !STUDENT_ROLES.includes(student.role)) return res.status(404).json({ error: 'Schüler nicht gefunden' });
  const classId = regularClassId(student);
  if (!activeAccount(student) || !classId || !canManageClass(req.user, classId))
    return res.status(403).json({ error: 'Kein Zugriff' });
  if (req.body?.classId && req.body.classId !== classId)
    return res.status(409).json({ error: 'Die Klasse hat sich geändert. Bitte neu laden.' });
  const period = byId('report_periods', periodId);
  if (!period) return res.status(400).json({ error: 'Berichtsperiode nicht gefunden' });

  let r = reportFor(db.all('student_reports'), studentId, classId, period);
  // Die freigegebene Fassung ist für Lehrkraft und Familie identisch.
  if (r?.status === 'released') return res.json({ report: reportView(r) });
  const data = reportData(studentId, periodWindow(period), classId);
  if (!r) {
    r = {
      id: newId('rep'),
      studentId,
      studentName: student.name,
      classId,
      periodId,
      periodName: period.name,
      data,
      subjects:byId('classes',classId).reportSubjects || SUBJECTS,
      signaturesRequired:!!byId('classes',classId).reportSubjects,
      grades: emptyGrades(byId('classes',classId).reportSubjects),
      averageOverride: null,
      teacherComment: '',
      status: 'draft',
      createdBy: req.user.id,
      createdAt: new Date().toISOString(),
      releasedAt: null,
    };
    db.insert('student_reports', r);
  } else if (!r.teacherSign && JSON.stringify(r.data) !== JSON.stringify(data)) {
    r.data = data;
    r.revision = (r.revision || 0) + 1;
    db.commit();
  }
  audit(req.user.id, 'report.generate', 'report', r.id);
  res.json({ report: reportView(r) });
});

function validGrade(v) {
  return v === null || v === '' || ((typeof v === 'string' || typeof v === 'number') && Number(v) >= 1 && Number(v) <= 6);
}

function staleCorrection(res) {
  return res.status(409).json({ error: 'Die Bewertung wurde inzwischen geändert. Bitte den aktuellen Stand laden.' });
}

router.patch('/reports/:id', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const r = byId('student_reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Bericht nicht gefunden' });
  if (cannotAssess(req.user,r.studentId)) return res.status(403).json(independent);
  if (!canManageClass(req.user, r.classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const { teacherComment, status, grades, averageOverride, revision } = req.body || {};
  const student = findUserById(r.studentId);
  const released = r.status === 'released';
  if (req.user.role === ROLES.VERTRETUNG && (released || status === 'released'))
    return res.status(403).json({ error: SUBSTITUTE_DENIED });
  if (!activeStudentIn(student, r.classId) || regularClassId(student) !== r.classId)
    return res.status(409).json({ error: 'Das Kind gehört nicht mehr zu dieser Stammklasse.' });
  if (revision !== undefined && revision !== (r.revision || 0)) return staleCorrection(res);
  if (released && (status !== 'draft' || [teacherComment, grades, averageOverride].some(v => v !== undefined)))
    return res.status(409).json({ error: 'Vor Änderungen bitte die Freigabe zurücknehmen.' });
  if ((status !== undefined && !['released', 'draft'].includes(status)) ||
      (teacherComment !== undefined && typeof teacherComment !== 'string'))
    return res.status(400).json({ error: 'Ungültige Berichtsdaten' });
  if ((averageOverride !== undefined && !validGrade(averageOverride)) ||
      (grades !== undefined && (!Array.isArray(grades) ||
        grades.some(g => !(r.subjects||SUBJECTS).some(s => s.id === g?.subject) || !validGrade(g.grade)) ||
        new Set(grades.map(g => g.subject)).size !== grades.length)))
    return res.status(400).json({ error: 'Bitte je Fach eine gültige Note von 1 bis 6 oder ein leeres Feld angeben.' });

  const reportState = () => ({ status: r.status, revision: r.revision || 0,
    teacherSigned: !!r.teacherSign, leadSigned: !!r.leadSign });
  const priorReport = reportState();
  if(r.signaturesRequired){
    const ink=req.body.ink;
    if(ink!=null&&(!Array.isArray(ink)||ink.length>64||!ink.length||ink.some(line=>!Array.isArray(line)||line.length<2||line.length>500||
      line.some(pt=>!Array.isArray(pt)||pt.length!==2||pt.some((n,i)=>!Number.isInteger(n)||n<0||n>(i?120:400))))||ink.flat().length>2200))
      return res.status(400).json({error:'Bitte Unterschrift erneut zeichnen.'});
    if(revision===undefined)return staleCorrection(res);
    const signed=!!r.teacherSign;
    if(req.body.sign){
      if(released||signed||!['klassenlehrer','super_admin'].includes(req.user.role)||status!=='draft'||!grades?.some(g=>g.grade!=null&&g.grade!==''))return res.status(400).json({error:'Zum Zeichnen mindestens eine Note im Entwurf eintragen.'});
      r.teacherSign={ink,id:req.user.id,name:req.user.name,at:new Date().toISOString()};
    }else if(status==='released'){
      if(!signed||!isAdmin(req.user)||personAccounts(req.user).some(a=>a.id===r.teacherSign.id)||[grades,teacherComment,averageOverride].some(v=>v!==undefined))
        return res.status(403).json({error:'Erst durch die Lehrkraft zeichnen lassen. Eine andere Person der Leitung gibt anschließend frei.'});
      r.leadSign={ink,id:req.user.id,name:req.user.name,at:new Date().toISOString()};
    }else{
      r.teacherSign=null;
      r.leadSign=null;
    }
  }
  // Erst nach allen Prüfungen schreiben. Die Freigabe ist ein eigener Zustandswechsel.
  if (teacherComment !== undefined) r.teacherComment = teacherComment;
  if (grades !== undefined) r.grades = normalizeGrades(grades,r.subjects);
  if (averageOverride !== undefined)
    r.averageOverride = averageOverride === null || averageOverride === '' ? null : Math.round(Number(averageOverride) * 100) / 100;
  r.revision = (r.revision || 0) + 1;
  if (status) r.status = status;
  if (released) {
    r.releasedAt = null;
    r.data = reportData(r.studentId, periodWindow(byId('report_periods', r.periodId)), r.classId);
  }
  if (status === 'released') {
    r.releasedAt = new Date().toISOString();
    const parents = db.all('users').filter(u => u.role === ROLES.ELTERN && activeAccount(u) && u.childIds?.includes(r.studentId));
    notifyBatch([student, ...parents].map(u => ({
      userId: u.id, type: 'report_released', refId: r.id, groupId: String(r.revision), level: 'info', title: 'Neuer Bericht verfügbar', deepLink: '/berichte',
      body: u.id === student.id ? `Dein Bericht "${r.periodName}" wurde freigegeben.`
        : `Der Bericht "${r.periodName}" für ${r.studentName} wurde freigegeben.`,
    })));
  }
  db.commit();
  audit(req.user.id, 'report.update', 'report', r.id, priorReport, { ...reportState(), gradesEdited: grades !== undefined, averageEdited: averageOverride !== undefined });
  res.json({ report: reportView(r) });
});

router.get('/reports', requireAuth, (req, res) => {
  let list = db.all('student_reports');
  if (isClassManager(req.user)) list = list.filter((r) => canManageClass(req.user, r.classId));
  else if (req.user.role === ROLES.SCHUELER || req.user.role === ROLES.KLASSENSPRECHER)
    list = list.filter((r) => r.studentId === req.user.id && r.status === 'released');
  else if (req.user.role === ROLES.ELTERN)
    list = list.filter((r) => (req.user.childIds || []).includes(r.studentId) && r.status === 'released');
  else list = [];
  list = thisYearFor(req.user, list, (r) => r.createdAt);
  list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ reports: list.map(reportView) });
});

// Live-Leistungsstand + Notenvorschlag eines Schülers (aktualisiert sich
// automatisch aus den aktuellen Daten). Nur Lehrkraft/Leitung der Klasse.
router.get('/students/:id/standing', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const student = findUserById(req.params.id);
  if (!student || !STUDENT_ROLES.includes(student.role)) return res.status(404).json({ error: 'Schüler nicht gefunden' });
  const classId = regularClassId(student);
  if (!activeAccount(student) || !classId || !canManageClass(req.user, classId)) return res.status(403).json({ error: 'Kein Zugriff' });
  const period = byId('report_periods', req.query.periodId);
  if (req.query.periodId && !period) return res.status(400).json({ error: 'Berichtsperiode nicht gefunden' });
  res.json(studentStanding(student.id, winFromQuery(req.query) || periodWindow(period), classId));
});

// Klassenübersicht (Leitung/Lehrkraft): alle Schüler einer Periode mit Ø-Note.
router.get('/reports/overview', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const { periodId, classId } = req.query;
  const period = byId('report_periods', periodId);
  if (!period) return res.status(400).json({ error: 'Periode erforderlich' });
  const classes = visibleClasses(req.user).filter(c => c.active !== false && c.kind !== 'extra' &&
    canManageClass(req.user, c.id) && (!classId || c.id === classId));
  const win = winFromQuery(req.query) || periodWindow(period);
  const reports = db.all('student_reports');
  const rows = [];
  for (const c of classes) {
    db.all('users')
      .filter(u => activeStudentIn(u, c.id) && regularClassId(u) === c.id)
      .forEach((s) => {
        const r = reportFor(reports, s.id, c.id, period);
        if (req.query.roster === '1') {
          rows.push({ studentId: s.id, studentName: s.name, status: r?.status || null });
          return;
        }
        const v = r ? reportView(r) : null;
        const st = studentStanding(s.id, win, c.id).standing;
        rows.push({
          studentId: s.id, studentName: s.name, classId: c.id, className: c.name,
          reportId: r?.id || null, status: r?.status || null,
          average: v?.average ?? null, averageOverride: v?.averageOverride ?? null, effectiveAverage: v?.effectiveAverage ?? null,
          suggestedGrade: st.suggestedGradeHalf ?? null,
        });
      });
  }
  if (req.query.roster !== '1') rows.sort((a, b) => a.className.localeCompare(b.className) || a.studentName.localeCompare(b.studentName));
  res.json({ rows });
});

// =============================================================================
// Aktivitäten & Spiele (alles, was der Schüler in der App zurückgibt)
// =============================================================================
const ACTIVITY_CATEGORIES = ['spiel', 'aktivitaet', 'abgabe', 'sonstiges'];

function activityView(a) {
  const pct = typeof a.points === 'number' && typeof a.maxPoints === 'number' && a.maxPoints > 0
    ? Math.round((a.points / a.maxPoints) * 100) : null;
  return { ...a, percent: pct };
}

router.post('/activities', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const { studentId, title, category, points, maxPoints, countsForGrade, note } = req.body || {};
  const student = findUserById(studentId);
  if (!student || !STUDENT_ROLES.includes(student.role)) return res.status(404).json({ error: 'Schüler nicht gefunden' });
  const choices=(student.classIds||[]).filter(c=>canManageClass(req.user,c));
  if(!choices.length) return res.status(403).json({error:'Kein Zugriff'});
  const classId=req.body.classId || (choices.length===1 ? choices[0] : null);
  if(!choices.includes(classId)) return res.status(400).json({error:'Bitte die richtige Klasse auswählen.'});
  const given=v=>v!=null && v!=='';
  if((given(points)&&(!Number.isFinite(Number(points))||Number(points)<0)) ||
    (given(maxPoints)&&(!Number.isFinite(Number(maxPoints))||Number(maxPoints)<=0||Number(points)>Number(maxPoints))))
    return res.status(400).json({error:'Punkte müssen zwischen null und dem Maximum liegen.'});
  if (!title || !title.trim()) return res.status(400).json({ error: 'Titel erforderlich' });
  const mp = maxPoints === '' || maxPoints == null ? null : Math.max(0, Number(maxPoints) || 0);
  const p = points === '' || points == null ? null : Math.max(0, Number(points) || 0);
  const a = {
    id: newId('act'),
    studentId,
    studentName: student.name,
    classId,
    title: title.trim(),
    category: ACTIVITY_CATEGORIES.includes(category) ? category : 'aktivitaet',
    points: p,
    maxPoints: mp,
    countsForGrade: countsForGrade ?? (category !== 'spiel'),
    note: (note || '').trim(),
    createdBy: req.user.id,
    createdByName: req.user.name,
    createdAt: new Date().toISOString(),
  };
  db.insert('activities', a);
  audit(req.user.id, 'activity.create', 'activity', a.id);
  res.json({ activity: activityView(a) });
});

router.get('/activities', requireAuth, (req, res) => {
  const win = winFromQuery(req.query);
  let list = db.all('activities');
  const sid = req.query.studentId;
  if (sid) {
    const student = findUserById(sid);
    if (!student || !canViewStudent(req.user, student)) return res.status(403).json({ error: 'Kein Zugriff' });
    list = list.filter((a) => a.studentId === sid && (!isClassManager(req.user)||canManageClass(req.user,a.classId)));
  } else if (req.user.role === ROLES.SCHUELER || req.user.role === ROLES.KLASSENSPRECHER) {
    list = list.filter((a) => a.studentId === req.user.id);
  } else if (req.user.role === ROLES.ELTERN) {
    list = list.filter((a) => (req.user.childIds || []).includes(a.studentId));
  } else if (isClassManager(req.user)) {
    list = list.filter((a) => canManageClass(req.user, a.classId));
  } else {
    list = [];
  }
  list = thisYearFor(req.user, list, (a) => a.createdAt);
  list = list.filter((a) => inWindow(a.createdAt, win)).sort((x, y) => y.createdAt.localeCompare(x.createdAt));
  if(req.query.classId)list=list.filter(a=>a.classId===req.query.classId);
  res.json({ activities: list.map(activityView) });
});

router.delete('/activities/:id', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const list = db.all('activities');
  const idx = list.findIndex((a) => a.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Nicht gefunden' });
  if (list[idx].createdBy !== req.user.id && !isAdmin(req.user)) return res.status(403).json({ error: 'Kein Zugriff' });
  const [removed] = list.splice(idx, 1);
  db.commit();
  audit(req.user.id, 'activity.delete', 'activity', removed.id);
  res.json({ ok: true });
});

router.get('/reports/:id', requireAuth, (req, res) => {
  const r = byId('student_reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Bericht nicht gefunden' });
  const ok =
    (isClassManager(req.user) && canManageClass(req.user, r.classId)) ||
    (req.user.id === r.studentId && r.status === 'released') ||
    (req.user.role === ROLES.ELTERN && (req.user.childIds || []).includes(r.studentId) && r.status === 'released');
  if (!ok || !thisYearFor(req.user, [r], x => x.createdAt).length) return res.status(403).json({ error: 'Kein Zugriff' });
  res.json({ report: reportView(r) });
});

// =============================================================================
// Direktnachrichten (sichere 1:1-Kommunikation)
// =============================================================================

// Postfächer statt Personen
//
// Mitarbeitende treten nach außen NIE mit ihrem Namen auf, sondern als
// Postfach: "DBZ-Leitung", "Systembetreuung" oder "Klassenleitung Klasse 3".
// Mehrere Personen teilen sich ein Postfach (eine Antwort reicht für alle).
// Nur Kolleg(inn)en im selben Postfach sehen, wer genau geschrieben hat.
// Einzelne Personen anschreiben kann man nur als Schüler/Eltern.
//
// Wer darf wen anschreiben?
//   Schüler MIT Klasse      -> nur die Klassenleitung der eigenen Klasse
//   Schüler OHNE Klasse     -> DBZ-Leitung, Systembetreuung
//   Eltern                  -> Klassenleitung der Kinder + DBZ-Leitung
//                              (Kinder ohne Klasse: DBZ-Leitung + Systembetreuung)
//   Lehrkräfte              -> DBZ-Leitung, Systembetreuung, andere Klassenleitungen,
//                              Schüler/Eltern der eigenen Klasse(n), Rundnachricht an die Klasse
//   Leitung/Admin           -> alle Postfächer, alle Schüler/Eltern, Rundnachrichten an alle
// Kein Schüler-zu-Schüler (docs/SECURITY_PRIVACY.md §8).
const INBOXES = {
  klasse: { label: 'Klassenleitung', description: 'Alles rund um deinen Unterricht: Aufgaben, Anwesenheit, Entschuldigungen und Fragen zum Stoff.' },
  leitung: { label: 'DBZ-Leitung', description: 'Persönliche Anliegen, Sorgen und Probleme sowie organisatorische Fragen der Schule – vertraulich.' },
  system: { label: 'Systembetreuung', description: 'Technische Probleme mit der App: Anmeldung, Fehler, Benachrichtigungen.' },
};
const isFamily = (u) => STUDENT_ROLES.includes(u.role) || u.role === ROLES.ELTERN;
const isStaff = (u) => CLASS_MANAGERS.includes(u.role);

function activeAccount(u) {
  return u?.status === 'active' && !substituteExpired(u) && (!u.roleOf || findUserById(u.roleOf)?.status === 'active');
}
const activeClass = id => {
  const c = findClass(id);
  return c && c.active !== false;
};
function contextsFor(family) {
  const pupils = family.role === ROLES.ELTERN ? (family.childIds || []).map(findUserById) : [family];
  return pupils.filter(u => activeAccount(u) && STUDENT_ROLES.includes(u.role)).flatMap(u =>
    (u.classIds || []).filter(activeClass).map(classId => ({
      classId, childId: u.id, className: findClass(classId).name, childName: u.name,
    })));
}
function familyClassIds(family) {
  return [...new Set(contextsFor(family).map(c => c.classId))];
}

// Alle Lehrkräfte (Klassenlehrer + Vertretung) der angegebenen Klassen.
function classManagersOfClasses(classIds) {
  const set = new Set(classIds);
  return db
    .all('users')
    .filter((u) => activeAccount(u) && TEACHING_ROLES.includes(u.role) && (u.classIds || []).some((c) => set.has(c)));
}

// Postfach-Schlüssel: 'leitung' | 'system' | 'klasse:<classId>'
// Alte Klassenverläufe ohne eindeutige Zuordnung werden nicht neu verteilt.
function boxLabel(key) {
  if (key === 'leitung' || key === 'system' || key === 'klasse') return INBOXES[key].label;
  if (String(key).startsWith('klasse:')) return `Klassenleitung ${findClass(key.slice(7))?.name || ''}`.trim();
  return 'DBZ';
}
function boxMembers(key) {
  if (String(key).startsWith('klasse:')) return activeClass(key.slice(7)) ? classManagersOfClasses([key.slice(7)]).map(u => u.id) : [];
  const active = db.all('users').filter(activeAccount);
  if (key === 'system') {
    const admins = active.filter((u) => u.role === ROLES.SUPER_ADMIN);
    return (admins.length ? admins : active.filter((u) => u.role === ROLES.LEITUNG)).map((u) => u.id);
  }
  if (key === 'leitung') {
    const leitung = active.filter((u) => u.role === ROLES.LEITUNG);
    return (leitung.length ? leitung : active.filter((u) => u.role === ROLES.SUPER_ADMIN)).map((u) => u.id);
  }
  return [];
}
// Postfächer, für die eine mitarbeitende Person schreibt.
function staffBoxes(u) {
  if (!activeAccount(u)) return [];
  if (u.role === ROLES.SUPER_ADMIN) return ['system'];
  if (u.role === ROLES.LEITUNG) return ['leitung'];
  if (TEACHING_ROLES.includes(u.role)) return (u.classIds || []).filter(activeClass).map((c) => `klasse:${c}`);
  return [];
}
// Familien-Postfach ('klasse' | 'leitung' | 'system') zu einem Mitarbeiter-Postfach.
const familyInboxOfBox = (box) => (String(box).startsWith('klasse') ? 'klasse' : box);

// Postfach eines Familien-Threads (gespeichert oder -- bei älteren Threads --
// aus den Rollen der Mitarbeiterseite abgeleitet).
function threadInbox(t) {
  if (t.kind === 'staff') return null;
  if (t.inbox) return t.inbox;
  const staff = t.participantIds.map(findUserById).filter((u) => u && isStaff(u));
  if (!staff.length) return null;
  if (staff.some((u) => TEACHING_ROLES.includes(u.role))) return 'klasse';
  if (staff.some((u) => u.role === ROLES.LEITUNG)) return 'leitung';
  return 'system';
}
function threadFamily(t) {
  if (t.kind === 'staff') return null;
  if (t.familyId) return findUserById(t.familyId);
  return t.participantIds.map(findUserById).find((u) => u && isFamily(u)) || null;
}
// Postfach-Beschriftung eines Familien-Chats (mit Klassenname, wenn eindeutig).
function familyInboxLabel(t) {
  const inbox = threadInbox(t);
  if (inbox !== 'klasse') return INBOXES[inbox]?.label || 'DBZ';
  if (!t.context) return 'Früherer Klassenchat';
  const { className, childName } = t.context;
  return `Klassenleitung ${className}${t.parentChat && childName ? ' · ' + childName : ''}`;
}
function familyInboxes(user) {
  if (!isFamily(user)) return [];
  const contexts = contextsFor(user);
  const contacts = contexts.filter(c => boxMembers('klasse:' + c.classId).length).map(c => {
    const name = 'Klassenleitung ' + c.className;
    return {
      id: contexts.length === 1 ? 'inbox:klasse' : 'inbox:klasse:' + c.classId + ':' + c.childId,
      name, roleLabel: name, description: user.role === ROLES.ELTERN ? c.childName : 'Das zuständige Klassenteam liest mit.', ...c,
    };
  });
  const keys = !contacts.length ? ['leitung', 'system'] : user.role === ROLES.ELTERN ? ['leitung'] : [];
  return contacts.concat(keys.filter(k => boxMembers(k).length).map(k => ({
    id: 'inbox:' + k, name: INBOXES[k].label, roleLabel: INBOXES[k].label, description: INBOXES[k].description,
  })));
}
function contactFor(user, id) {
  const items = familyInboxes(user);
  // Ältere Clients dürfen nur bei eindeutiger Zuständigkeit direkt senden.
  if (id === 'inbox:klasse') return contextsFor(user).length === 1 && items.find(x => x.classId);
  return items.find(x => x.id === id);
}

// Schüler/Eltern, die eine mitarbeitende Person einzeln anschreiben darf.
function reachablePeople(user) {
  const users = db.all('users').filter((u) => activeAccount(u) && isFamily(u) && (!user.isDemo || u.isDemo));
  if (isAdmin(user)) return users;
  if (!TEACHING_ROLES.includes(user.role)) return [];
  const mine = new Set(user.classIds || []);
  return users.filter((u) => familyClassIds(u).some((c) => mine.has(c)));
}
// Mitarbeiter-Postfächer, die eine mitarbeitende Person anschreiben darf.
function reachableBoxes(user) {
  if (!isStaff(user)) return [];
  const own = new Set(staffBoxes(user));
  const keys = ['leitung', 'system', ...db.all('classes').filter((c) => c.active !== false).map((c) => `klasse:${c.id}`)];
  return keys.filter((k) => !own.has(k) && boxMembers(k).length > 0);
}
// Rundnachricht-Ziele.
// Gleiche Gruppengröße bedeutet nicht zwingend dieselben Empfänger.
const recipientVersion = ids => sha256(JSON.stringify([...ids].sort()));
function broadcastTargets(user) {
  const out = [];
  const people = db.all('users').filter((u) => activeAccount(u) && (!user.isDemo || u.isDemo));
  const students = (cid) => people.filter((u) => STUDENT_ROLES.includes(u.role) && (cid ? (u.classIds || []).includes(cid) : true));
  const parents = (cid) => people.filter((u) => u.role === ROLES.ELTERN && (cid ? familyClassIds(u).includes(cid) : true));
  if (isAdmin(user)) {
    out.push({ id: 'all:students', name: 'Alle Schüler', ids: students().map((u) => u.id) });
    out.push({ id: 'all:parents', name: 'Alle Eltern', ids: parents().map((u) => u.id) });
    out.push({ id: 'all:families', name: 'Alle Schüler und Eltern', ids: [...students(), ...parents()].map((u) => u.id) });
  }
  const classes = isAdmin(user) ? db.all('classes') : db.all('classes').filter((c) => (user.classIds || []).includes(c.id));
  if (isAdmin(user) || TEACHING_ROLES.includes(user.role)) {
    classes.filter(c => activeClass(c.id)).forEach((c) => {
      out.push({ id: `class:${c.id}:students`, name: `${c.name}: alle Schüler`, ids: students(c.id).map((u) => u.id) });
      out.push({ id: `class:${c.id}:parents`, name: `${c.name}: alle Eltern`, ids: parents(c.id).map((u) => u.id) });
    });
  }
  return out.filter((t) => t.ids.length > 0);
}

// Teilnehmer werden beim Anlegen festgehalten. Ein Wechsel beginnt
// einen neuen Verlauf. Frühere Inhalte werden nie an neue Konten verteilt.
function threadBoxes(t) {
  if (t.kind === 'staff') return t.boxes || [];
  const inbox = threadInbox(t);
  if (inbox === 'klasse') return t.context ? ['klasse:' + t.context.classId] : [];
  return inbox ? [inbox] : [];
}
function familyStillAssigned(t, family) {
  if (!activeAccount(family) || !isFamily(family)) return false;
  if (threadInbox(t) !== 'klasse') return true;
  return !!t.context && contextsFor(family).some(c => c.classId === t.context.classId &&
    (t.context.childId ? t.context.childId === c.childId : t.parentChat));
}
function mayReadThread(t, viewer) {
  if (!t || !activeAccount(viewer) || !t.participantIds.includes(viewer.id)) return false;
  if (isFamily(viewer)) return threadFamily(t)?.id === viewer.id;
  if (!isStaff(viewer)) return false;
  if (t.kind !== 'staff' && !familyStillAssigned(t, threadFamily(t))) return false;
  return threadBoxes(t).some(k => boxMembers(k).includes(viewer.id) && (!t.members || t.members[k]?.includes(viewer.id)));
}
function sameMembers(a, b) {
  return a.length === b.length && a.every(id => b.includes(id));
}
function currentChat(t) {
  if (!t.members || (t.kind !== 'staff' && !familyStillAssigned(t, threadFamily(t)))) return false;
  return threadBoxes(t).every(k => t.members[k]?.length && sameMembers(t.members[k], boxMembers(k)));
}
function openChat({family, inbox, context, boxes}, createdAt) {
  const meta = boxes ? {kind: 'staff', boxes} : {
    familyId: family.id, parentChat: family.role === ROLES.ELTERN, inbox, context: context || null,
  };
  const chats = db.all('threads');
  let t = chats.find(x => (boxes
    ? x.kind === 'staff' && sameMembers(x.boxes || [], boxes)
    : x.familyId === family.id && x.inbox === inbox &&
      x.context?.classId === context?.classId && x.context?.childId === context?.childId)
    && currentChat(x));
  if (t) return t;
  const members = Object.fromEntries(threadBoxes(meta).map(k => [k, boxMembers(k)]));
  const participantIds = [...new Set([...Object.values(members).flat(), ...(family ? [family.id] : [])])];
  t = { ...meta, id: newId('thread'), members, participantIds, messages: [], reads: {}, createdAt };
  chats.push(t);
  return t;
}
function visibleNote(n, user) {
  // Der Kontobereich bleibt nach Ablauf erreichbar, Klasseninhalte nicht.
  if (!activeAccount(user)) return false;
  if(n.type==='school_plan'){
    const slot=byId('school_plan',n.refId);
    if(!slot||!activeClass(slot.classId))return false;
    if(slot.kind==='meeting'){
      if(slot.teacher===user.id)return canManageClass(user,slot.classId);
      return user.role==='eltern'&&slot.parent===user.id&&user.childIds?.includes(slot.child)&&activeStudentIn(findUserById(slot.child),slot.classId);
    }
    return canManageClass(user,slot.classId)||activeStudentIn(user,slot.classId)||
      (user.role==='eltern'&&user.childIds?.some(id=>activeStudentIn(findUserById(id),slot.classId)));
  }
  if(n.type==='quiz'){
    const g=byId('quiz_games',n.refId);
    return !!g&&activeClass(g.classId)&&activeStudentIn(user,g.classId);
  }
  if(n.type==='family_weekly') return user.role === 'eltern' && user.familyReminders === true && !!user.childIds?.length;
  if(n.type==='learning_due'){
    const g=byId('learning_goals',n.refId);
    return g&&!g.done&&activeClass(g.classId)&&canManageClass(user,g.classId)&&!cannotAssess(user,g.studentId)&&activeStudentIn(findUserById(g.studentId),g.classId);
  }
  if(n.type==='weekly_review'){
    const w=byId('class_weeks',n.refId);
    return !!w&&activeClass(w.classId)&&canManageClass(user,w.classId);
  }
  if (n.type === 'announcement') {
    const a = byId('announcements', n.refId || n.groupId);
    return !!a && canSeeAnnouncement(user, a);
  }
  if (n.type === 'message') {
    const t = n.groupId && byId('threads', n.groupId);
    if (!mayReadThread(t, user)) return false;
    const after = clearedAt(t, user.id);
    // Bei alten Hinweisen ohne Nachrichten-ID im Zweifel keine Vorschau zeigen.
    if (!n.refId) return !after;
    return t.messages.some(m => m.id === n.refId && !m.recalled && m.createdAt > after);
  }
  if (n.type === 'absence_pending' || n.type === 'absence_decided') {
    const id = n.refId || /[?&]antrag=([^&]+)/.exec(n.deepLink || '')?.[1];
    if (!id) return !isStaff(user); // alte Familienhinweise ohne Bezug
    const item = byId('absence_requests', id);
    if (!item) return false;
    if (isStaff(user)) return activeClass(item.classId) && canDecideForClass(user, item.classId);
    return (user.id === item.studentId || (user.role === ROLES.ELTERN && user.childIds?.includes(item.studentId))) &&
      thisYearFor(user, [item], r => r.createdAt).length > 0;
  }
  if (n.type === 'exam_submitted' && n.refId) {
    const exam = byId('exams', n.refId);
    return !!exam && activeClass(exam.classId) && canDecideForClass(user, exam.classId);
  }
  if (n.type === 'report_released' && n.refId) {
    const report = byId('student_reports', n.refId);
    return report?.status === 'released' && String(report.revision) === n.groupId &&
      (report.studentId === user.id || (user.role === ROLES.ELTERN && user.childIds?.includes(report.studentId))) &&
      thisYearFor(user, [report], r => r.createdAt).length > 0;
  }
  if (n.refId && ['exam_result', 'exam_published'].includes(n.type))
    return availableExam(byId('exams', n.refId), user);
  if (n.type === 'family_review') {
    const a = byId('assignments', n.refId);
    return user?.role === ROLES.ELTERN && user.childIds?.includes(n.groupId) && !!a &&
      !a.archived && assignedTo(a, findUserById(n.groupId));
  }
  if (n.type === 'submission_new') {
    if (!activeAccount(user) || !TEACHING_ROLES.includes(user.role)) return false;
    if (!n.refId) return true; // ältere Einträge ohne Zuordnung
    const a = byId('assignments', n.refId);
    return !!a && !a.archived && canManageClass(user, a.classId) && assignedTo(a, findUserById(n.groupId));
  }
  if (n.refId && ['assignment_new', 'assignment_updated', 'review_released', 'extension_granted'].includes(n.type)) {
    const a = byId('assignments', n.refId);
    return !!a && !a.archived && assignedTo(a, user);
  }
  return true;
}
function staffContext(recipient, from, childId, broadcast = false) {
  const options = contextsFor(recipient).filter(c => 'klasse:' + c.classId === from);
  if (childId) return options.find(c => c.childId === childId);
  if (options.length === 1) return options[0];
  // Ein Klassenbrief geht an ein Elternkonto nur einmal.
  if (broadcast && options.length > 1) return {classId: options[0].classId, className: options[0].className};
  return null;
}

// Postfach, für das `user` in diesem Thread spricht.
function viewerBox(t, user) {
  if (t.kind === 'staff') return (t.boxes || []).find((b) => boxMembers(b).includes(user.id) || staffBoxes(user).includes(b)) || null;
  if (isStaff(user)) return threadBoxes(t)[0] || null;
  return null;
}

// Anzeigename eines Threads aus Sicht des Betrachters.
function threadTitle(t, viewer) {
  if (t.kind === 'staff') {
    const mine = viewerBox(t, viewer);
    const other = (t.boxes || []).find((b) => b !== mine) || t.boxes?.[0];
    return boxLabel(other);
  }
  if (isFamily(viewer)) return familyInboxLabel(t);
  const fam = threadFamily(t);
  if (fam) return fam.name + (fam.role === ROLES.ELTERN ? (t.context?.childName ? ' · ' + t.context.childName : ' (Eltern)') : '');
  // Ältere Direktgespräche zwischen Mitarbeitenden: Postfach statt Name.
  const other = t.participantIds.map(findUserById).find((u) => u && u.id !== viewer.id);
  return other ? (staffBoxes(other)[0] ? boxLabel(staffBoxes(other)[0]) : other.name) : 'Unbekannt';
}

// Erlaubte Reaktionen (bewusst kleine, passende Auswahl).
const MSG_REACTIONS = ['👍', '❤️', '🤲', '✅', '😊', '😮'];

function msgKind(mime = '') {
  if (mime.startsWith('image')) return 'image';
  if (mime.startsWith('audio')) return 'audio';
  return 'file';
}

/** Kurzvorschau einer Nachricht für die Thread-Liste. */
function msgPreview(m) {
  if (!m) return '';
  if (m.body) return m.body.slice(0, 80);
  if (m.file) return m.file.kind === 'image' ? '📷 Bild' : m.file.kind === 'audio' ? '🎤 Sprachnachricht' : '📎 Datei';
  return '';
}

// Absendername aus Sicht des Betrachters: Mitarbeitende erscheinen als
// Postfach; nur Kolleg(inn)en desselben Postfachs sehen zusätzlich den Namen.
function senderLabel(m, t, viewer) {
  const sender = findUserById(m.senderId);
  const staffSender = Boolean(m.box) || (sender && isStaff(sender));
  if (!staffSender) return m.senderName;
  const box = m.box || (t?.kind === 'staff' ? staffBoxes(sender || {})[0] : threadInbox(t || {}));
  const label = t && t.kind !== 'staff' && familyInboxOfBox(box) === threadInbox(t) ? familyInboxLabel(t) : boxLabel(box);
  if (!viewer || isFamily(viewer)) return label;
  const colleague = viewer.id !== m.senderId && (box === viewerBox(t, viewer) || (sender && staffBoxes(sender).some((b) => staffBoxes(viewer).includes(b))));
  return colleague ? `${label} · ${m.senderName}` : label;
}

// Hat die "andere Seite" die Nachricht gelesen? (nur für Mitarbeitende sichtbar)
function readInfo(m, t, viewer) {
  if (!viewer || !isStaff(viewer) || !t) return null;
  const reads = t.reads || {};
  if (t.kind === 'staff') {
    const mine = viewerBox(t, viewer);
    if (m.box && m.box !== mine) return null;
    const others = (t.boxes || []).filter((b) => b !== mine).flatMap(boxMembers);
    const at = others.map((id) => reads[id]).filter((r) => r && r >= m.createdAt).sort()[0];
    return { seen: Boolean(at), at: at || null };
  }
  const fam = threadFamily(t);
  if (!fam || m.senderId === fam.id) return null;
  const at = reads[fam.id];
  return { seen: Boolean(at && at >= m.createdAt), at: at && at >= m.createdAt ? at : null };
}

/** Nachricht für die Ausgabe (interner Dateiname wird nicht mitgesendet). */
// Grobe Rolle des Absenders für die Darstellung (Farben im Chat).
function senderKind(m) {
  const u = findUserById(m.senderId);
  if (m.box || (u && isStaff(u))) return 'staff';
  if (u && u.role === ROLES.ELTERN) return 'parent';
  return 'student';
}

function messageView(m, t = null, viewer = null) {
  const senderName = senderLabel(m, t, viewer);
  const senderRole = senderKind(m);
  if (m.recalled) {
    return { id: m.id, senderId: m.senderId, senderName, senderRole, body: '', createdAt: m.createdAt, file: null, reactions: {}, recalled: true };
  }
  const file = m.file
    ? { kind: m.file.kind, originalName: m.file.originalName, mediaType: m.file.mediaType, size: m.file.size }
    : null;
  return {
    id: m.id,
    senderId: m.senderId,
    senderName,
    senderRole,
    body: m.body || '',
    createdAt: m.createdAt,
    file,
    reactions: m.reactions || {},
    recalled: false,
    broadcast: Boolean(m.broadcastId),
    broadcastId: m.broadcastId || null,
    replyToBroadcast: m.replyToBroadcast || null,
    ...(viewer && isStaff(viewer) ? { read: readInfo(m, t, viewer) } : {}),
  };
}

/** Baut eine neue Nachricht (inkl. optionaler Datei) aus dem Request. */
async function buildMessage(req, box = null) {
  if (req.file) await persistUpload(req.file);
  const now = new Date().toISOString();
  const msg = {
    id: newId('msg'),
    senderId: req.user.id,
    senderName: req.user.name,
    body: (req.body?.body || '').trim(),
    createdAt: now,
    reactions: {},
    ...(box ? { box } : {}),
  };
  if (req.file) {
    msg.file = {
      filename: req.file.filename,
      originalName: req.file.originalname,
      mediaType: req.file.mimetype,
      size: req.file.size,
      kind: msgKind(req.file.mimetype),
    };
  }
  return msg;
}

// Klasse und Kind für schmale Ansichten getrennt liefern. Keine Namen aus
// anderen Zuordnungen ergänzen und bei einem Klassenbrief kein Kind erraten.
function classChatLabel(t, viewer) {
  if (threadInbox(t) !== 'klasse' || !t.context) return null;
  return {
    contact: isFamily(viewer) ? 'Klassenleitung' : threadFamily(t)?.name,
    className: t.context.className,
    childName: t.parentChat ? t.context.childName || null : null,
  };
}

function threadListView(t, viewer) {
  const userId = viewer.id;
  const msgs = visibleMessages(t, userId);
  const last = msgs[msgs.length - 1] || null;
  const readAt = t.reads?.[userId] || '';
  const unread = countThreadUnread(t, viewer, readAt);
  const staffView = isStaff(viewer);
  let inboxLabel = null;
  if (staffView) inboxLabel = t.kind === 'staff' ? `als ${boxLabel(viewerBox(t, viewer))}` : `an ${familyInboxLabel(t)}`;
  // Mitarbeitende sehen bei Familien-Chats die Klasse(n) – zum schnellen Einordnen.
  const fam = staffView && t.kind !== 'staff' ? threadFamily(t) : null;
  const classNames = fam && t.context ? [t.context.className] : [];
  return {
    id: t.id,
    otherName: threadTitle(t, viewer),
    classChat: classChatLabel(t, viewer),
    kind: t.kind === 'staff' ? 'staff' : 'family',
    inboxLabel,
    group: t.participantIds.length > 2,
    ...(classNames.length ? { classNames } : {}),
    lastBody: last?.recalled ? 'Nachricht zurückgerufen' : msgPreview(last),
    archived: !currentChat(t),
    lastAt: t.lastMessageAt,
    unread,
  };
}

function threadNotes(t, msg, sender, only = null) {
  return (only || t.participantIds).filter(id => id !== sender.id).map(id => ({
    userId: id, type: 'message', level: 'info', title: t.parentChat && sender.id === t.familyId && t.context
      ? [msg.senderName, t.context.childName, t.context.className].filter(Boolean).join(' · ')
      : senderLabel(msg, t, findUserById(id)),
    body: msgPreview(msg), pushBody: 'Neue Nachricht im Postfach', deepLink: `/nachrichten/${t.id}`,
    refId: msg.id, groupId: t.id,
  }));
}
function appendMessage(t, msg) {
  t.messages.push(msg);
  t.lastMessageAt = msg.createdAt;
  // Ein Rundbrief öffnet keinen der einzelnen Empfängerchats.
  if (msg.broadcastId) return;
  t.reads[msg.senderId] = msg.createdAt;
  for (const n of db.all('notifications')) {
    if (n.userId === msg.senderId && n.type === 'message' && n.groupId === t.id) n.read = true;
  }
}
function countThreadUnread(t, viewer, readAt = t.reads?.[viewer.id] || '') {
  const after = clearedAt(t, viewer.id);
  return t.messages.filter(m => !m.recalled && m.senderId !== viewer.id &&
    m.createdAt > readAt && m.createdAt > after && !(m.broadcastId && isStaff(viewer))).length;
}

router.get('/message-contacts', requireAuth, (req, res) => {
  if (isFamily(req.user)) {
    const unavailable = contextsFor(req.user).filter(c => !boxMembers('klasse:' + c.classId).length);
    return res.json({ contacts: familyInboxes(req.user), unavailable });
  }
  if (!isStaff(req.user)) return res.json({ contacts: [] });
  const boxes = reachableBoxes(req.user).map((k) => ({
    id: `box:${k}`, name: boxLabel(k),
    description: k === 'leitung' ? 'Organisation, Schüler-Anliegen, Entscheidungen' : k === 'system' ? 'Technik, Konten, App-Probleme' : 'Lehrkräfte dieser Klasse',
  }));
  const people = reachablePeople(req.user)
    .flatMap(u => {
      const entry = { id: u.id, name: u.name, roleLabel: ROLE_LABELS[u.role] };
      if (isAdmin(req.user)) return [{ ...entry, classNames: familyClassIds(u).map(c => findClass(c).name) }];
      return contextsFor(u).filter(c => req.user.classIds.includes(c.classId)).map(c => ({
        ...entry, ...c, classNames: [c.className], asBox: 'klasse:' + c.classId,
      }));
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const broadcasts = broadcastTargets(req.user).map(({ id, name, ids }) => ({ id: `bc:${id}`, name, count: ids.length, version: recipientVersion(ids), asBox: isAdmin(req.user) ? staffBoxes(req.user)[0] : 'klasse:' + id.split(':')[1] }));
  const sendAs = staffBoxes(req.user).map((k) => ({ key: k, label: boxLabel(k) }));
  res.json({ contacts: [], boxes, people, broadcasts, sendAs });
});

// "Für mich löschen" (wie bei WhatsApp): der Verlauf bis zu diesem Zeitpunkt
// verschwindet nur für diese Person; alle anderen Beteiligten behalten ihn.
// Kommt danach eine neue Nachricht, taucht der Chat mit nur den neuen
// Nachrichten wieder auf.
const clearedAt = (t, userId) => t.clearedAt?.[userId] || '';
const visibleMessages = (t, userId) => t.messages.filter((m) => m.createdAt > clearedAt(t, userId));
const visibleMessage = (t, req) => t.messages.find(m =>
  m.id === req.params.mid && m.createdAt > clearedAt(t, req.user.id));

router.get('/threads', requireAuth, (req, res) => {
  const staffView = isStaff(req.user);
  const list = db
    .all('threads')
    .filter((t) => mayReadThread(t, req.user))
    .filter((t) => {
      const msgs = visibleMessages(t, req.user.id);
      if (!msgs.length) return false;
      // Rundnachrichten erscheinen bei den Mitarbeitenden als EIN Eintrag
      // (siehe /broadcasts); einzelne Chats tauchen erst auf, wenn jemand antwortet.
      if (staffView && msgs.every((m) => m.broadcastId)) return false;
      return true;
    })
    .sort((a, b) => (b.lastMessageAt || '').localeCompare(a.lastMessageAt || ''))
    .map((t) => threadListView(t, req.user));
  res.json({ threads: list, unread: list.reduce((s, t) => s + t.unread, 0) });
});

// Absender-Postfach für Mitarbeitende bestimmen (Lehrkraft mit mehreren
// Klassen wählt; sonst das einzige Postfach).
function pickSenderBox(user, wanted) {
  const own = staffBoxes(user);
  if (wanted) return own.includes(wanted) ? wanted : null;
  return own.length === 1 ? own[0] : null;
}

router.post('/threads', requireAuth, upload.single('file'), async (req, res) => {
  const recipientId = String(req.body?.recipientId || '');
  if (!(req.body?.body || '').trim() && !req.file) return res.status(400).json({ error: 'Nachricht darf nicht leer sein' });
  const resolveTarget = () => {
    if (!activeAccount(req.user)) return null;
    if (recipientId.startsWith('inbox:')) {
      const contact = contactFor(req.user, recipientId);
      if (!contact || (req.body?.classId && contact.classId !== req.body.classId) ||
          (req.body?.childId && contact.childId !== req.body.childId)) return null;
      const { childId, childName, classId, className } = contact;
      return { family: req.user, inbox: recipientId.split(':')[1],
        context: classId ? { childId, childName, classId, className } : null };
    }
    const from = pickSenderBox(req.user, req.body?.asBox);
    if (!from) return null;
    if (recipientId.startsWith('box:')) {
      const to = recipientId.slice(4);
      return reachableBoxes(req.user).includes(to) ? { boxes: [from, to], from } : null;
    }
    const family = reachablePeople(req.user).find(u => u.id === recipientId);
    if (!family || !activeAccount(family)) return null;
    const inbox = familyInboxOfBox(from);
    const context = inbox === 'klasse' ? staffContext(family, from, req.body?.childId) : null;
    if (inbox === 'klasse' && !context) return null;
    return { family, inbox, context, from };
  };
  const initial = resolveTarget();
  if (!initial) return res.status(403).json({ error: 'Diese Auswahl ist nicht verfügbar. Bitte Kind und Postfach erneut wählen.' });
  const msg = await buildMessage(req, initial.from);
  const target = resolveTarget();
  if (!target || target.from !== initial.from || target.context?.classId !== initial.context?.classId ||
      target.context?.childId !== initial.context?.childId)
    return res.status(409).json({ error: 'Die Zuständigkeit hat sich geändert. Bitte neu auswählen.' });
  const t = openChat(target, msg.createdAt);
  appendMessage(t, msg);
  notifyBatch(threadNotes(t, msg, req.user));
  res.json({ threadId: t.id });
});

// --- Rundnachrichten ---------------------------------------------------------
// Eine Nachricht an viele (alle Schüler, alle Eltern, eine Klasse …). Jede(r)
// Empfänger(in) bekommt sie in den eigenen Chat mit dem Absender-Postfach --
// Antworten landen dort, niemand sieht die Antworten der anderen.
router.post('/broadcasts', requireAuth, requireRole(CLASS_MANAGERS), upload.single('file'), async (req, res) => {
  const targetId = String(req.body?.target || '').replace(/^bc:/, '');
  const target = broadcastTargets(req.user).find((x) => x.id === targetId);
  if (!target) return res.status(403).json({ error: 'Diese Empfängergruppe ist nicht erlaubt' });
  if (!(req.body?.body || '').trim() && !req.file) return res.status(400).json({ error: 'Nachricht darf nicht leer sein' });
  const from = pickSenderBox(req.user, req.body?.asBox);
  if (!from || (!isAdmin(req.user) && from !== 'klasse:' + target.id.split(':')[1]))
    return res.status(403).json({ error: 'Dieses Postfach passt nicht zur Empfängergruppe.' });
  if ((req.body?.expectedCount != null && Number(req.body.expectedCount) !== target.ids.length) ||
      (req.body?.recipientVersion && req.body.recipientVersion !== recipientVersion(target.ids)))
    return res.status(409).json({ error: 'Die Gruppe hat sich geändert. Bitte neu auswählen.' });
  const inbox = familyInboxOfBox(from);
  const base = await buildMessage(req, from);
  const current = broadcastTargets(req.user).find(x => x.id === targetId);
  if (!current || !sameMembers(target.ids, current.ids) || !staffBoxes(req.user).includes(from))
    return res.status(409).json({ error: 'Die Gruppe hat sich geändert. Bitte neu auswählen.' });
  const bc = {
    team: boxMembers(from),
    id: newId('bcast'), box: from, senderId: req.user.id, senderName: req.user.name,
    target: target.id, targetLabel: target.name, body: base.body, file: base.file || null,
    recipientIds: target.ids, threadIds: {}, createdAt: base.createdAt,
  };
  const notes = [];
  for (const rid of target.ids) {
    const family = findUserById(rid);
    const context = inbox === 'klasse' ? staffContext(family, from, null, true) : null;
    const t = openChat({ family, inbox, context }, base.createdAt);
    const m = { ...base, id: newId('msg'), reactions: {}, broadcastId: bc.id };
    appendMessage(t, m);
    bc.threadIds[rid] = t.id;
    notes.push(...threadNotes(t, m, req.user, [rid]));
  }
  db.all('broadcasts').push(bc);
  notifyBatch(notes);
  audit(req.user.id, 'message.broadcast', 'broadcast', bc.id, null, { target: target.id, count: target.ids.length });
  res.json({ broadcast: broadcastView(bc) });
});

function mayViewBroadcast(bc, user) {
  return staffBoxes(user).includes(bc.box) && (bc.team || [bc.senderId]).includes(user.id);
}
function broadcastView(bc) {
  const read = bc.recipientIds.filter((rid) => {
    const t = byId('threads', bc.threadIds?.[rid]);
    return t && (t.reads?.[rid] || '') >= bc.createdAt;
  }).length;
  const replies = bc.recipientIds.filter((rid) => {
    const t = byId('threads', bc.threadIds?.[rid]);
    return t && t.messages.some((m) => m.senderId === rid && m.replyToBroadcast === bc.id && !m.recalled);
  }).length;
  return {
    id: bc.id, fromLabel: boxLabel(bc.box), senderName: bc.senderName, targetLabel: bc.targetLabel,
    body: bc.body, hasFile: Boolean(bc.file), createdAt: bc.createdAt,
    total: bc.recipientIds.length, read, replies,
  };
}
router.get('/broadcasts', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const list = db.all('broadcasts').filter((b) => mayViewBroadcast(b, req.user))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50).map(broadcastView);
  res.json({ broadcasts: list });
});
// Wer hat eine Rundnachricht gelesen? (Namen nur für das Absender-Postfach)
router.get('/broadcasts/:id', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const bc = byId('broadcasts', req.params.id);
  if (!bc || !mayViewBroadcast(bc, req.user)) return res.status(404).json({ error: 'Nicht gefunden' });
  const rows = bc.recipientIds.map((rid) => {
    const u = findUserById(rid);
    const t = byId('threads', bc.threadIds?.[rid]);
    const at = t?.reads?.[rid];
    return { id: rid, name: u?.name || 'Gelöschtes Konto', roleLabel: u?.role === ROLES.ELTERN ? 'Eltern' : 'Schüler', readAt: at && at >= bc.createdAt ? at : null, threadId: mayReadThread(t, req.user) ? t.id : null, lastSeenAt: mayReadThread(t, req.user) ? u?.lastSeenAt || null : null };
  }).sort((a, b) => (a.readAt ? 1 : 0) - (b.readAt ? 1 : 0) || a.name.localeCompare(b.name, 'de'));
  res.json({ broadcast: broadcastView(bc), recipients: rows });
});

// Mehrfachauswahl in der Chat-Liste: als gelesen markieren oder für mich löschen.
router.post('/threads/bulk', requireAuth, (req, res) => {
  const { ids, action } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) return res.status(400).json({ error: 'Keine Auswahl' });
  if (!['read', 'delete'].includes(action)) return res.status(400).json({ error: 'Unbekannte Aktion' });
  // Schüler/Eltern dürfen Verläufe nicht löschen (alles bleibt nachvollziehbar).
  if (action === 'delete' && !canDeleteHistory(req.user)) return res.status(403).json({ error: 'Nachrichten können nur von Lehrkräften und der Leitung gelöscht werden' });
  const now = new Date().toISOString();
  const wanted = new Set(ids.map(String));
  let changed = 0;
  for (const t of db.all('threads')) {
    if (!wanted.has(t.id) || !mayReadThread(t, req.user)) continue;
    t.reads = t.reads || {};
    t.reads[req.user.id] = now;
    if (action === 'delete') { t.clearedAt = t.clearedAt || {}; t.clearedAt[req.user.id] = now; }
    changed++;
  }
  markNotificationsRead(req.user.id, (n) => n.type === 'message' && wanted.has(n.groupId));
  db.commit();
  res.json({ ok: true, changed });
});

router.get('/threads/:id', requireAuth, (req, res) => {
  const t = byId('threads', req.params.id);
  if (!t || !mayReadThread(t, req.user)) return res.status(403).json({ error: 'Kein Zugriff' });
  // ?peek=1: Vorschau (langes Drücken in der Liste) – markiert nichts als gelesen.
  const peekOnly = req.query.peek === '1';
  if (!peekOnly) {
    t.reads = t.reads || {};
    t.reads[req.user.id] = new Date().toISOString();
    // Zugehörige Nachrichten-Benachrichtigungen als gelesen markieren (Badges/Zähler).
    markNotificationsRead(req.user.id, (n) => n.type === 'message' && n.groupId === t.id);
    db.commit();
  }
  const staffView = isStaff(req.user);
  const fam = threadFamily(t);
  let subtitle = null;
  if (t.kind === 'staff') subtitle = `Du schreibst als ${boxLabel(viewerBox(t, req.user))}`;
  else if (staffView) subtitle = `${t.context?.className || familyInboxLabel(t)} · Team liest mit`;
  else subtitle = 'Wird vom ganzen Team gelesen';
  res.json({
    thread: {
      id: t.id,
      otherName: threadTitle(t, req.user),
      classChat: classChatLabel(t, req.user),
      subtitle,
      archived: !currentChat(t),
      group: t.participantIds.length > 2,
      messages: visibleMessages(t, req.user.id).map((m) => messageView(m, t, req.user)),
      meId: req.user.id,
      // "Zuletzt online" der Familie -- nur für Mitarbeitende, nie umgekehrt.
      ...(staffView && fam ? { lastSeenAt: fam.lastSeenAt || null } : {}),
    },
  });
});

router.post('/threads/:id/messages', requireAuth, upload.single('file'), async (req, res) => {
  const t = byId('threads', req.params.id);
  if (!t || !mayReadThread(t, req.user)) return res.status(403).json({ error: 'Kein Zugriff' });
  if (!(req.body?.body || '').trim() && !req.file) return res.status(400).json({ error: 'Nachricht darf nicht leer sein' });
  const msg = await buildMessage(req, isStaff(req.user) ? viewerBox(t, req.user) : null);
  if (!mayReadThread(t, req.user) || !currentChat(t))
    return res.status(409).json({ error: 'Die Zuständigkeit hat sich geändert. Bitte eine neue Nachricht beginnen.' });
  if (req.body?.lastMessageId && req.body.lastMessageId !== t.messages.at(-1)?.id && isStaff(req.user))
    return res.status(409).json({ error: 'Inzwischen gibt es eine neue Nachricht. Bitte lies sie vor dem Senden.' });
  if (req.body?.replyToBroadcast) {
    const b = t.messages.find(m => m.broadcastId === req.body.replyToBroadcast && !m.recalled);
    if (!b || t.familyId !== req.user.id) return res.status(400).json({ error: 'Die Rundnachricht ist nicht mehr verfügbar.' });
    msg.replyToBroadcast = b.broadcastId;
  }
  appendMessage(t, msg);
  notifyBatch(threadNotes(t, msg, req.user));
  res.json({ message: messageView(msg, t, req.user) });
});

// Anhang einer Nachricht herunterladen (nur Thread-Teilnehmer).
router.get('/threads/:id/messages/:mid/file', requireAuth, async (req, res) => {
  const t = byId('threads', req.params.id);
  if (!t || !mayReadThread(t, req.user)) return res.status(403).json({ error: 'Kein Zugriff' });
  const m = visibleMessage(t, req);
  if (!m || !m.file) return res.status(404).json({ error: 'Anhang fehlt' });
  const buf = await readFile(m.file.filename);
  if (!buf) return res.status(404).json({ error: 'Anhang fehlt' });
  return sendBufferWithRange(req, res, buf, m.file.mediaType, m.file.originalName);
});

// Reaktion auf eine Nachricht setzen/entfernen (umschalten).
router.post('/threads/:id/messages/:mid/react', requireAuth, (req, res) => {
  const t = byId('threads', req.params.id);
  if (!t || !mayReadThread(t, req.user)) return res.status(403).json({ error: 'Kein Zugriff' });
  if (!currentChat(t)) return res.status(409).json({ error: 'Dieser Verlauf ist archiviert.' });
  const emoji = String(req.body?.emoji || '');
  if (!MSG_REACTIONS.includes(emoji)) return res.status(400).json({ error: 'Ungültige Reaktion' });
  const m = visibleMessage(t, req);
  if (!m || m.recalled) return res.status(404).json({ error: 'Nachricht nicht gefunden' });
  m.reactions = m.reactions || {};
  const set = new Set(m.reactions[emoji] || []);
  if (set.has(req.user.id)) set.delete(req.user.id);
  else set.add(req.user.id);
  if (set.size) m.reactions[emoji] = [...set];
  else delete m.reactions[emoji];
  db.commit();
  res.json({ reactions: m.reactions });
});

// Nachricht zurückrufen – nur berechtigte Rollen (Lehrer/Leitung/Admin), nie
// Schüler/Eltern. Serverseitig geprüft. Die eigene Nachricht wird durch einen
// neutralen Hinweis ersetzt und offene Zähler/Badges der Empfänger aktualisiert.
router.post('/threads/:id/messages/:mid/recall', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const t = byId('threads', req.params.id);
  if (!t || !mayReadThread(t, req.user)) return res.status(403).json({ error: 'Kein Zugriff' });
  const m = visibleMessage(t, req);
  if (!m) return res.status(404).json({ error: 'Nachricht nicht gefunden' });
  if (!currentChat(t)) return res.status(409).json({ error: 'Dieser Verlauf ist archiviert.' });
  if (m.recalled) return res.json({ message: messageView(m) });
  if (m.senderId !== req.user.id && !isAdmin(req.user)) return res.status(403).json({ error: 'Nur eigene Nachrichten können zurückgerufen werden' });
  m.recalled = true;
  m.recalledAt = new Date().toISOString();
  m.body = '';
  m.file = null;
  m.reactions = {};
  // Ungelesene Benachrichtigung zu dieser Nachricht bei allen Empfängern entfernen.
  const notes = db.all('notifications');
  for (let i = notes.length - 1; i >= 0; i--) if (notes[i].refId === m.id) notes.splice(i, 1);
  db.commit();
  audit(req.user.id, 'message.recall', 'thread', t.id);
  res.json({ message: messageView(m) });
});

// "/aufgaben/asg_1?x" -> "/aufgaben"
const routeOf = (link) => { const m = /^\/[^/?#]+/.exec(String(link || '')); return m ? m[0] : null; };
// Nachrichten und Ankündigungen haben eigene Gelesen-Logik (pro Thread/Beitrag).
const OWN_READ_ROUTES = ['/nachrichten', '/ankuendigungen'];

// Ungelesen-Zähler je Kategorie (für Navigations-Badges + App-Symbol-Badge).
router.get('/badges', requireAuth, (req, res) => {
  const mine = db.all('notifications').filter((n) => n.userId === req.user.id && !n.read && visibleNote(n, req.user));
  // Verknüpfte Konten: deren Ungelesen-Zähler mitliefern, damit Home-Ansicht und
  // App-Symbol-Badge ALLE Konten der Person abbilden (nicht nur das aktive).
  const linked = (req.user.linkedAccountIds || [])
    .map((id) => findUserById(id))
    .filter(activeAccount)
    .map((u) => ({ id: u.id, name: u.name, roleLabel: ROLE_LABELS[u.role] || u.role, unread: unreadCountFor(u.id) }));
  const linkedTotal = linked.reduce((s, a) => s + a.unread, 0);
  res.json({
    messages: unreadMessagesFor(req.user.id),
    announcements: mine.filter((n) => n.type === 'announcement').length,
    total: mine.length,
    // Ungelesene je Bereich (Korrektur, Aufgaben, Protokolle …) für die Zahlen
    // in der Seitenleiste – damit Meldungen nicht untergehen.
    byRoute: mine.reduce((acc, n) => { const r = routeOf(n.deepLink); if (r) acc[r] = (acc[r] || 0) + 1; return acc; }, {}),
    linked,
    linkedTotal,
    grandTotal: mine.length + linkedTotal,
  });
});

// =============================================================================
// Materialien / Bibliothek
// =============================================================================

function canSeeMaterial(user, m) {
  if (isAdmin(user) || m.createdBy === user.id) return true;
  if (!m.classId) return true; // schulweit
  if ((user.classIds || []).includes(m.classId)) return true;
  if (canManageClass(user, m.classId)) return true;
  if (user.role === ROLES.ELTERN)
    return (user.childIds || []).some((ch) => (findUserById(ch)?.classIds || []).includes(m.classId));
  return false;
}

// Bearbeiten (Titel, Dateien ergänzen, Notizen aufs PDF schreiben): wer es
// erstellt hat, Admin/Leitung und jede Lehrkraft der Klasse.
function canEditMaterial(user, m) {
  if (isAdmin(user) || m.createdBy === user.id) return true;
  return !!m.classId && canManageClass(user, m.classId);
}

const MATERIAL_MAX_FILES = 30;

// Ein Material ist ein "Block" (Thema) mit beliebig vielen Dateien. Ältere
// Einträge hatten genau eine Datei in `fileRef` -- die wird als Datei "f0"
// weitergeführt, damit alte Links/Notizen gültig bleiben.
function materialFiles(m) {
  if (Array.isArray(m.files)) return m.files;
  return m.fileRef ? [{ id: 'f0', ...m.fileRef, addedAt: m.createdAt }] : [];
}

function ensureMaterialFiles(m) {
  if (!Array.isArray(m.files)) {
    m.files = materialFiles(m);
    m.fileRef = null;
  }
  return m.files;
}

// Freies Fach (z. B. "Adab"): Leerzeichen bereinigt, max. 60 Zeichen.
function cleanSubjectName(v) {
  return String(v || '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function materialSubjectName(m) {
  return cleanSubjectName(m.subjectName) || findSubject(m.subjectId)?.name || null;
}

function fileFromUpload(f) {
  return { id: newId('mf'), filename: f.filename, originalName: f.originalname, mediaType: f.mimetype, size: f.size, addedAt: new Date().toISOString() };
}

function annotationDoc(materialId, fileId) {
  return db.all('material_annotations').find((a) => a.materialId === materialId && a.fileId === fileId) || null;
}

function materialView(m, user) {
  const { fileRef, files: _files, ...rest } = m;
  const files = materialFiles(m).map((f) => ({
    id: f.id,
    name: f.originalName,
    mediaType: f.mediaType,
    size: f.size,
    addedAt: f.addedAt || m.createdAt,
    url: `/api/materials/${m.id}/files/${f.id}`,
    annotations: annotationDoc(m.id, f.id)?.strokes?.length || 0,
  }));
  return {
    ...rest,
    subjectName: materialSubjectName(m),
    className: m.classId ? findClass(m.classId)?.name : 'Schulweit',
    files,
    canEdit: user ? canEditMaterial(user, m) : false,
    // Kompatibilität (alte Clients): erste Datei
    fileName: files[0]?.name || null,
    mediaType: files[0]?.mediaType || null,
  };
}

// Neues Material -> Pflicht-Benachrichtigung (inkl. Push) an die Schüler der
// Klasse bzw. bei schulweitem Material an alle Schüler.
function announceMaterial(cid, title, count, actor, heading) {
  const students = db.all('users').filter((u) => u.status !== 'disabled' && STUDENT_ROLES.includes(u.role) && (!cid || (u.classIds || []).includes(cid)));
  students.filter((u) => u.id !== actor.id).forEach((u) => notify(u.id, {
    type: 'material_new', level: 'info', title: heading || (count > 1 ? `${count} neue Materialien` : 'Neues Material'), body: title, deepLink: '/materialien',
  }));
}

function checkMaterialScope(user, cid) {
  if (cid) return canManageClass(user, cid) ? null : 'Kein Zugriff auf diese Klasse';
  return isAdmin(user) ? null : 'Schulweites Material nur durch die Leitung';
}

const materialUpload = upload.fields([{ name: 'files', maxCount: MATERIAL_MAX_FILES }, { name: 'file', maxCount: 1 }]);
const uploadedFiles = (req) => [...(req.files?.files || []), ...(req.files?.file || [])];

// Neuer Block: Titel + Fach (frei) + beliebig viele Dateien und/oder Link/Text.
router.post('/materials', requireAuth, requireRole(CLASS_MANAGERS), materialUpload, async (req, res) => {
  const { title, description, classId, subjectId, subjectName, url, body } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'Titel erforderlich' });
  const cid = classId || null;
  const scopeErr = checkMaterialScope(req.user, cid);
  if (scopeErr) return res.status(403).json({ error: scopeErr });

  const uploads = uploadedFiles(req);
  const link = String(url || '').trim();
  const text = String(body || '').trim();
  if (link && !/^https?:\/\//i.test(link)) return res.status(400).json({ error: 'Link muss mit http:// oder https:// beginnen' });
  if (!uploads.length && !link && !text) return res.status(400).json({ error: 'Bitte mindestens eine Datei, einen Link oder einen Text hinzufügen' });

  const files = [];
  for (const f of uploads) {
    await persistUpload(f); // dauerhaft in Supabase Storage sichern
    files.push(fileFromUpload(f));
  }
  const now = new Date().toISOString();
  const m = {
    id: newId('mat'),
    organizationId: org().id,
    title: String(title).trim().slice(0, 160),
    description: String(description || '').trim(),
    materialType: files.length ? 'file' : link ? 'link' : 'note',
    classId: cid,
    subjectId: findSubject(subjectId) ? subjectId : null,
    subjectName: cleanSubjectName(subjectName) || findSubject(subjectId)?.name || null,
    url: link || null,
    body: text || null,
    files,
    createdBy: req.user.id,
    createdByName: req.user.name,
    createdAt: now,
    updatedAt: now,
  };
  db.insert('materials', m);
  audit(req.user.id, 'material.create', 'material', m.id, null, { files: files.length });
  announceMaterial(cid, m.title, 1, req.user);
  res.json({ material: materialView(m, req.user) });
});

// Massen-Upload: jede Datei wird ein eigener Block (Titel = Dateiname).
router.post('/materials/bulk', requireAuth, requireRole(CLASS_MANAGERS), upload.array('files', 50), async (req, res) => {
  const { classId, subjectId, subjectName, description } = req.body || {};
  const cid = classId || null;
  const scopeErr = checkMaterialScope(req.user, cid);
  if (scopeErr) return res.status(403).json({ error: scopeErr });
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: 'Bitte mindestens eine Datei auswählen' });

  const created = [];
  for (const f of files) {
    await persistUpload(f); // dauerhaft in Supabase Storage sichern
    const base = String(f.originalname || 'Datei').replace(/\.[^.]+$/, '').trim();
    const now = new Date().toISOString();
    const m = {
      id: newId('mat'), organizationId: org().id,
      title: base || f.originalname, description: description || '',
      materialType: 'file', classId: cid, subjectId: findSubject(subjectId) ? subjectId : null,
      subjectName: cleanSubjectName(subjectName) || findSubject(subjectId)?.name || null,
      url: null, body: null,
      files: [fileFromUpload(f)],
      createdBy: req.user.id, createdByName: req.user.name, createdAt: now, updatedAt: now,
    };
    db.insert('materials', m);
    created.push(materialView(m, req.user));
  }
  audit(req.user.id, 'material.bulk_create', 'material', null, null, { count: created.length });
  announceMaterial(cid, created.map((m) => m.title).slice(0, 3).join(', ') + (created.length > 3 ? ' …' : ''), created.length, req.user);
  res.json({ created, count: created.length });
});

// Älteste zuerst: Was zuerst gepostet wurde, bleibt oben -- Schüler scrollen
// nach unten und sehen, wie viel schon geschafft ist.
router.get('/materials', requireAuth, (req, res) => {
  let list = db.all('materials').filter((m) => canSeeMaterial(req.user, m));
  if (req.query.classId) list = list.filter((m) => m.classId === req.query.classId);
  list = list.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((m) => materialView(m, req.user));
  res.json({ materials: list });
});

// Block nachträglich bearbeiten (Titel, Beschreibung, Fach, Link, Text).
router.patch('/materials/:id', requireAuth, (req, res) => {
  const m = byId('materials', req.params.id);
  if (!m) return res.status(404).json({ error: 'Nicht gefunden' });
  if (!canEditMaterial(req.user, m)) return res.status(403).json({ error: 'Kein Zugriff' });
  const b = req.body || {};
  const next = {};
  if (b.title !== undefined) {
    const t = String(b.title || '').trim();
    if (!t) return res.status(400).json({ error: 'Titel erforderlich' });
    next.title = t.slice(0, 160);
  }
  if (b.description !== undefined) next.description = String(b.description || '').trim();
  if (b.subjectName !== undefined) next.subjectName = cleanSubjectName(b.subjectName) || null;
  if (b.url !== undefined) {
    const link = String(b.url || '').trim();
    if (link && !/^https?:\/\//i.test(link)) return res.status(400).json({ error: 'Link muss mit http:// oder https:// beginnen' });
    next.url = link || null;
  }
  if (b.body !== undefined) next.body = String(b.body || '').trim() || null;
  const files = materialFiles(m);
  const url = next.url !== undefined ? next.url : m.url;
  const text = next.body !== undefined ? next.body : m.body;
  if (!files.length && !url && !text) return res.status(400).json({ error: 'Ein Block braucht mindestens eine Datei, einen Link oder einen Text' });
  if (next.subjectName !== undefined) next.subjectId = null; // freies Fach ersetzt die alte Auswahl
  Object.assign(m, next, { updatedAt: new Date().toISOString() });
  m.materialType = files.length ? 'file' : m.url ? 'link' : 'note';
  db.commit();
  audit(req.user.id, 'material.update', 'material', m.id);
  res.json({ material: materialView(m, req.user) });
});

// Weitere Dateien zu einem bestehenden Block hinzufügen (z. B. Lösung nachreichen).
router.post('/materials/:id/files', requireAuth, requireRole(CLASS_MANAGERS), materialUpload, async (req, res) => {
  const m = byId('materials', req.params.id);
  if (!m) return res.status(404).json({ error: 'Nicht gefunden' });
  if (!canEditMaterial(req.user, m)) return res.status(403).json({ error: 'Kein Zugriff' });
  const uploads = uploadedFiles(req);
  if (!uploads.length) return res.status(400).json({ error: 'Bitte mindestens eine Datei auswählen' });
  if (materialFiles(m).length + uploads.length > MATERIAL_MAX_FILES) return res.status(400).json({ error: `Höchstens ${MATERIAL_MAX_FILES} Dateien pro Block` });
  const files = ensureMaterialFiles(m);
  for (const f of uploads) {
    await persistUpload(f);
    files.push(fileFromUpload(f));
  }
  m.materialType = 'file';
  m.updatedAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'material.add_files', 'material', m.id, null, { count: uploads.length });
  announceMaterial(m.classId, `${m.title}: ${uploads.map((f) => f.originalname).slice(0, 3).join(', ')}`, uploads.length, req.user, 'Material ergänzt');
  res.json({ material: materialView(m, req.user) });
});

router.delete('/materials/:id/files/:fileId', requireAuth, (req, res) => {
  const m = byId('materials', req.params.id);
  if (!m) return res.status(404).json({ error: 'Nicht gefunden' });
  if (!canEditMaterial(req.user, m)) return res.status(403).json({ error: 'Kein Zugriff' });
  const files = ensureMaterialFiles(m);
  const idx = files.findIndex((f) => f.id === req.params.fileId);
  if (idx < 0) return res.status(404).json({ error: 'Datei nicht gefunden' });
  if (files.length === 1 && !m.url && !m.body) return res.status(400).json({ error: 'Das ist die letzte Datei – lösche stattdessen den ganzen Block' });
  trashFilesOf(files.splice(idx, 1));
  removeAnnotations(m.id, req.params.fileId);
  m.materialType = files.length ? 'file' : m.url ? 'link' : 'note';
  m.updatedAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'material.remove_file', 'material', m.id);
  res.json({ material: materialView(m, req.user) });
});

async function sendMaterialFile(req, res, fileId) {
  const m = byId('materials', req.params.id);
  if (!m) return res.status(404).json({ error: 'Nicht gefunden' });
  if (!canSeeMaterial(req.user, m)) return res.status(403).json({ error: 'Kein Zugriff' });
  const files = materialFiles(m);
  const f = fileId ? files.find((x) => x.id === fileId) : files[0];
  if (!f) return res.status(404).json({ error: 'Nicht gefunden' });
  const buf = await readFile(f.filename);
  if (!buf) return res.status(404).json({ error: 'Datei fehlt' });
  return sendBufferWithRange(req, res, buf, f.mediaType, f.originalName);
}

router.get('/materials/:id/files/:fileId', requireAuth, (req, res) => sendMaterialFile(req, res, req.params.fileId));
router.get('/materials/:id/file', requireAuth, (req, res) => sendMaterialFile(req, res, null)); // alte Links

router.delete('/materials/:id', requireAuth, (req, res) => {
  const list = db.all('materials');
  const idx = list.findIndex((m) => m.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Nicht gefunden' });
  if (!canEditMaterial(req.user, list[idx])) return res.status(403).json({ error: 'Kein Zugriff' });
  const [removed] = list.splice(idx, 1);
  trashFilesOf(removed);
  removeAnnotations(removed.id);
  db.commit();
  audit(req.user.id, 'material.delete', 'material', removed.id);
  res.json({ ok: true });
});

// --- Notizen der Lehrkraft auf PDFs (wie OneNote) -----------------------------
// Das Original-PDF bleibt unverändert; Striche liegen getrennt darüber (pro
// Datei ein Dokument mit Versionszähler). Schüler fragen bei geöffnetem PDF
// regelmäßig mit `since=<version>` nach und sehen neue Striche fast sofort.
// Koordinaten: ganze Zahlen 0..10000 relativ zur Seite (unabhängig vom Zoom).
const ANNOT_MAX_STROKES = 4000;
const ANNOT_MAX_POINTS = 6000; // Zahlen pro Strich (x,y-Paare)
const ANNOT_TOOLS = new Set(['pen', 'marker']);

function removeAnnotations(materialId, fileId) {
  const list = db.all('material_annotations');
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].materialId === materialId && (!fileId || list[i].fileId === fileId)) list.splice(i, 1);
  }
}

function cleanStroke(s) {
  if (!s || typeof s !== 'object') return null;
  const id = String(s.id || '');
  if (!/^[A-Za-z0-9_-]{4,40}$/.test(id)) return null;
  const page = Number(s.page);
  if (!Number.isInteger(page) || page < 1 || page > 5000) return null;
  const tool = ANNOT_TOOLS.has(s.tool) ? s.tool : 'pen';
  const color = /^#[0-9a-fA-F]{6}$/.test(String(s.color || '')) ? String(s.color).toLowerCase() : '#e11d48';
  const width = Number(s.width);
  if (!Number.isFinite(width) || width < 0.5 || width > 80) return null;
  const pts = s.pts;
  if (!Array.isArray(pts) || pts.length < 2 || pts.length > ANNOT_MAX_POINTS || pts.length % 2) return null;
  for (const v of pts) if (!Number.isInteger(v) || v < -500 || v > 10500) return null;
  return { id, page, tool, color, width: Math.round(width * 10) / 10, pts };
}

function materialFileOr404(req, res) {
  const m = byId('materials', req.params.id);
  if (!m) { res.status(404).json({ error: 'Nicht gefunden' }); return null; }
  if (!canSeeMaterial(req.user, m)) { res.status(403).json({ error: 'Kein Zugriff' }); return null; }
  if (!materialFiles(m).some((f) => f.id === req.params.fileId)) { res.status(404).json({ error: 'Datei nicht gefunden' }); return null; }
  return m;
}

router.get('/materials/:id/files/:fileId/annotations', requireAuth, (req, res) => {
  const m = materialFileOr404(req, res);
  if (!m) return;
  res.setHeader('Cache-Control', 'no-store');
  const doc = annotationDoc(m.id, req.params.fileId);
  const version = doc?.version || 0;
  if (req.query.since !== undefined && Number(req.query.since) === version) return res.json({ version, unchanged: true });
  res.json({ version, strokes: doc?.strokes || [], updatedAt: doc?.updatedAt || null });
});

// ops: [{op:'add', stroke}, {op:'remove', id}, {op:'clear', page?}]
router.post('/materials/:id/files/:fileId/annotations', requireAuth, (req, res) => {
  const m = materialFileOr404(req, res);
  if (!m) return;
  if (!canEditMaterial(req.user, m)) return res.status(403).json({ error: 'Nur Lehrkräfte können Notizen schreiben' });
  const ops = Array.isArray(req.body?.ops) ? req.body.ops : null;
  if (!ops || !ops.length || ops.length > 500) return res.status(400).json({ error: 'Ungültige Änderung' });
  let doc = annotationDoc(m.id, req.params.fileId);
  if (!doc) {
    doc = { id: newId('ann'), materialId: m.id, fileId: req.params.fileId, version: 0, strokes: [], updatedAt: null, updatedBy: null };
    db.all('material_annotations').push(doc);
  }
  const next = doc.strokes.slice();
  for (const op of ops) {
    if (op?.op === 'add') {
      const s = cleanStroke(op.stroke);
      if (!s) return res.status(400).json({ error: 'Ungültiger Strich' });
      if (next.some((x) => x.id === s.id)) continue; // doppelt gesendet
      next.push(s);
    } else if (op?.op === 'remove') {
      const i = next.findIndex((x) => x.id === op.id);
      if (i >= 0) next.splice(i, 1);
    } else if (op?.op === 'clear') {
      const page = op.page == null ? null : Number(op.page);
      for (let i = next.length - 1; i >= 0; i--) if (page == null || next[i].page === page) next.splice(i, 1);
    } else {
      return res.status(400).json({ error: 'Ungültige Änderung' });
    }
  }
  if (next.length > ANNOT_MAX_STROKES) return res.status(400).json({ error: 'Zu viele Notizen auf dieser Datei' });
  doc.strokes = next;
  doc.version += 1;
  doc.updatedAt = new Date().toISOString();
  doc.updatedBy = req.user.id;
  db.commit();
  res.json({ version: doc.version, count: next.length });
});

// =============================================================================
// Strafen (Seiten / Geld)
//
// Ablauf: Klassensprecher ERFASST eine Strafe (Status "pending") -> Klassenlehrer
// GENEHMIGT oder LEHNT AB. Genehmigte Strafen sind offene Schulden; die Leitung/
// Lehrkraft verbucht sie später als ERLEDIGT (bezahlt bzw. Seiten abgegeben).
// Erfasst ein Verwalter selbst, ist die Strafe sofort genehmigt.
// =============================================================================

function penaltyText(p) {
  const base = p.type === 'money' ? `${p.amount} €` : p.type === 'pages' ? `${p.amount} Seiten` : p.description;
  return p.extra ? `${base} + ${p.extra}` : base;
}

// Reichert eine Strafe mit Frist-/Zuschlags-Infos an (berechnet, nicht gespeichert).
// "other" (sonstige Maßnahme, z. B. Reinigungsdienst) hat keinen Betrag/Zuschlag
// -- ihr Erledigungsstatus läuft über dasselbe status-Feld wie bei Geld/Seiten
// (pending -> approved -> settled), siehe /penalties/:id/settle.
function penaltyView(p) {
  const o = org();
  const today = todayKey();
  const due = p.dueDate || null;
  const overdue = p.status === 'approved' && !!due && today > due;
  if (p.type === 'other') {
    return { ...p, dueDate: due, overdue, surcharge: 0, effectiveAmount: null };
  }
  const surcharge = overdue ? (p.type === 'money' ? (o.penaltySurchargeMoney || 0) : (o.penaltySurchargePages || 0)) : 0;
  return { ...p, dueDate: due, overdue, surcharge, effectiveAmount: p.amount + surcharge };
}
// Offene Beträge/Maßnahmen einer Strafliste. Gemeldete, aber noch nicht vom
// Lehrer bestätigte Zahlungen (payment_pending) zählen weiterhin als offen.
const OPEN_STATES = ['approved', 'payment_pending'];
function openTotals(list) {
  const t = { pages: 0, money: 0, other: 0 };
  for (const p of list) {
    if (!OPEN_STATES.includes(p.status)) continue;
    if (p.type === 'other') { t.other += 1; continue; }
    const v = penaltyView(p);
    if (p.type === 'money') t.money += v.effectiveAmount; else t.pages += v.effectiveAmount;
  }
  return t;
}

/** Darf der Nutzer für diese Klasse Strafen erfassen? (Verwalter oder Klassensprecher der Klasse) */
function canRecordPenalty(user, classId) {
  if (canManageClass(user, classId)) return true;
  if (user.role === ROLES.KLASSENSPRECHER) return (user.classIds || []).includes(classId);
  return false;
}

/** Lädt eine Strafe und prüft Verwalter-Zugriff auf ihre Klasse. */
function penaltyForManager(req, res) {
  const p = byId('penalties', req.params.id);
  if (!p) {
    res.status(404).json({ error: 'Strafe nicht gefunden' });
    return null;
  }
  if (!canManageClass(req.user, p.classId)) {
    res.status(403).json({ error: 'Kein Zugriff' });
    return null;
  }
  return p;
}

// Strafe erfassen (Klassensprecher oder Verwalter der Klasse).
router.post('/penalties', requireAuth, requireRole([...CLASS_MANAGERS, ROLES.KLASSENSPRECHER]), (req, res) => {
  const { classId, studentId, type, amount, description, extra, reason } = req.body || {};
  const klass = findClass(classId);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canRecordPenalty(req.user, classId)) return res.status(403).json({ error: 'Kein Zugriff auf diese Klasse' });

  const student = findUserById(studentId);
  if (!student || !STUDENT_ROLES.includes(student.role) || !(student.classIds || []).includes(classId))
    return res.status(400).json({ error: 'Bitte einen gültigen Schüler dieser Klasse wählen' });
  if (!['pages', 'money', 'other'].includes(type)) return res.status(400).json({ error: 'Ungültige Straf-Art' });
  let amt = null;
  if (type === 'other') {
    if (!description || !description.trim()) return res.status(400).json({ error: 'Bitte die sonstige Maßnahme beschreiben' });
  } else {
    amt = Number(amount);
    if (!(amt > 0)) return res.status(400).json({ error: 'Bitte eine Menge größer 0 angeben' });
  }
  if (!reason || !reason.trim()) return res.status(400).json({ error: 'Bitte einen Grund angeben' });

  const isManager = canManageClass(req.user, classId);
  const now = new Date().toISOString();
  // Frist: explizit übergeben oder Org-Standard; 0 = keine Frist.
  const dueDays = Number.isFinite(Number(req.body?.dueInDays)) ? Math.max(0, Number(req.body.dueInDays)) : (org().penaltyDueDays || 0);
  const dueDate = dueDays > 0 ? localDateKey(new Date(Date.now() + dueDays * 86400000)) : null;
  const p = {
    id: newId('pen'),
    classId,
    className: klass.name,
    studentId,
    studentName: student.name,
    type,
    amount: amt,
    // Nur bei "sonstige Maßnahme" (description) bzw. bei einer verpflichtenden
    // Zusatzmaßnahme aus dem Katalog (extra, z. B. "+ Gespräch mit Direktoren").
    description: type === 'other' ? description.trim() : null,
    extra: extra && String(extra).trim() ? String(extra).trim() : null,
    dueDate,
    reason: reason.trim(),
    status: isManager ? 'approved' : 'pending',
    createdBy: req.user.id,
    createdByName: req.user.name,
    createdByRole: req.user.role,
    createdAt: now,
    decidedBy: isManager ? req.user.id : null,
    decidedByName: isManager ? req.user.name : null,
    decidedAt: isManager ? now : null,
    settledBy: null,
    settledByName: null,
    settledAt: null,
    rejectionReason: null,
  };
  db.insert('penalties', p);
  audit(req.user.id, 'penalty.create', 'penalty', p.id);

  if (isManager) {
    notify(student.id, {
      type: 'penalty_new',
      level: 'warning',
      title: 'Neue Strafe',
      body: `${penaltyText(p)} – Grund: ${p.reason}`,
      deepLink: '/strafen',
    });
  } else {
    db.all('users')
      .filter((u) => u.role === ROLES.KLASSENLEHRER && canManageClass(u, classId))
      .forEach((t) =>
        notify(t.id, {
          type: 'penalty_pending',
          level: 'info',
          title: 'Strafe zu genehmigen',
          body: `${req.user.name} hat eine Strafe für ${student.name} erfasst.`,
          deepLink: '/strafen',
        }),
      );
  }
  res.json({ penalty: penaltyView(p) });
});

// Strafen auflisten (rollenabhängig gefiltert).
router.get('/penalties', requireAuth, (req, res) => {
  const all = db.all('penalties');
  const u = req.user;
  let list;
  if (isAdmin(u)) list = all;
  else if (TEACHING_ROLES.includes(u.role)) list = all.filter((p) => (u.classIds || []).includes(p.classId));
  else if (u.role === ROLES.KLASSENSPRECHER) list = all.filter((p) => (u.classIds || []).includes(p.classId));
  else if (u.role === ROLES.SCHUELER)
    list = all.filter((p) => p.studentId === u.id && ['approved', 'payment_pending', 'settled'].includes(p.status));
  else if (u.role === ROLES.ELTERN)
    list = all.filter((p) => (u.childIds || []).includes(p.studentId) && ['approved', 'payment_pending', 'settled'].includes(p.status));
  else list = [];

  // Schüler/Eltern: Erledigtes aus früheren Schuljahren verschwindet; Offenes bleibt, bis es beglichen ist.
  if (isLearner(u)) list = list.filter((p) => p.status !== 'settled' || !p.createdAt || String(p.createdAt).slice(0, 10) >= schoolYearStart());
  if (req.query.classId) list = list.filter((p) => p.classId === req.query.classId);
  if (req.query.studentId) list = list.filter((p) => p.studentId === req.query.studentId);
  list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({
    penalties: list.map(penaltyView),
    summary: openTotals(list), // offene Beträge (inkl. Zuschlag) der gefilterten Liste
    canManage: isClassManager(u),
    canRecord: isClassManager(u) || u.role === ROLES.KLASSENSPRECHER,
  });
});

// Offene-Beträge-Übersicht je Schüler (Leitung/Lehrkraft). Nur genehmigte, nicht
// erledigte Strafen; inkl. Zuschlag bei Fristüberschreitung.
router.get('/penalties/summary', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const classes = visibleClasses(req.user).filter((c) => canManageClass(req.user, c.id) && (!req.query.classId || c.id === req.query.classId));
  const all = db.all('penalties');
  const rows = [];
  for (const c of classes) {
    db.all('users')
      .filter((s) => STUDENT_ROLES.includes(s.role) && (s.classIds || []).includes(c.id))
      .forEach((s) => {
        const mine = all.filter((p) => p.studentId === s.id && p.classId === c.id);
        const totals = openTotals(mine);
        const overdue = mine.filter((p) => penaltyView(p).overdue).length;
        if (totals.pages || totals.money || mine.length)
          rows.push({ studentId: s.id, studentName: s.name, classId: c.id, className: c.name, openPages: totals.pages, openMoney: totals.money, overdue });
      });
  }
  rows.sort((a, b) => (b.openMoney + b.openPages) - (a.openMoney + a.openPages) || a.studentName.localeCompare(b.studentName));
  res.json({ rows });
});

// Genehmigen (Verwalter).
router.post('/penalties/:id/approve', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const p = penaltyForManager(req, res);
  if (!p) return;
  if (p.status !== 'pending') return res.status(400).json({ error: 'Nur offene Einträge können genehmigt werden' });
  p.status = 'approved';
  p.decidedBy = req.user.id;
  p.decidedByName = req.user.name;
  p.decidedAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'penalty.approve', 'penalty', p.id);
  notify(p.studentId, {
    type: 'penalty_new',
    level: 'warning',
    title: 'Neue Strafe',
    body: `${penaltyText(p)} – Grund: ${p.reason}`,
    deepLink: '/strafen',
  });
  res.json({ penalty: p });
});

// Ablehnen (Verwalter).
router.post('/penalties/:id/reject', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const p = penaltyForManager(req, res);
  if (!p) return;
  if (p.status !== 'pending') return res.status(400).json({ error: 'Nur offene Einträge können abgelehnt werden' });
  p.status = 'rejected';
  p.decidedBy = req.user.id;
  p.decidedByName = req.user.name;
  p.decidedAt = new Date().toISOString();
  p.rejectionReason = (req.body?.reason || '').trim() || null;
  db.commit();
  audit(req.user.id, 'penalty.reject', 'penalty', p.id);
  if (p.createdBy !== req.user.id)
    notify(p.createdBy, {
      type: 'penalty_rejected',
      level: 'info',
      title: 'Strafe abgelehnt',
      body: `Deine Erfassung für ${p.studentName} wurde abgelehnt.`,
      deepLink: '/strafen',
    });
  res.json({ penalty: p });
});

// Als erledigt verbuchen (bezahlt / Seiten abgegeben) – Verwalter/Leitung.
router.post('/penalties/:id/settle', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const p = penaltyForManager(req, res);
  if (!p) return;
  if (p.status !== 'approved')
    return res.status(400).json({ error: 'Nur genehmigte (offene) Strafen können als erledigt gebucht werden' });
  p.status = 'settled';
  p.settledBy = req.user.id;
  p.settledByName = req.user.name;
  p.settledAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'penalty.settle', 'penalty', p.id);
  notify(p.studentId, {
    type: 'penalty_settled',
    level: 'success',
    title: 'Strafe erledigt',
    body: `${penaltyText(p)} wurde als erledigt verbucht.`,
    deepLink: '/strafen',
  });
  res.json({ penalty: p });
});

// Anpassen/Umwandeln (Verwalter): Art/Höhe/Grund einer noch offenen Strafe
// ändern – z. B. Geld in Seiten umwandeln, wenn der Schüler nicht zahlen kann.
router.patch('/penalties/:id', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const p = penaltyForManager(req, res);
  if (!p) return;
  if (!['pending', 'approved'].includes(p.status)) return res.status(400).json({ error: 'Nur offene Strafen können angepasst werden' });
  const { type, amount, description, extra, reason } = req.body || {};
  if (type && ['pages', 'money', 'other'].includes(type)) p.type = type;
  if (amount !== undefined) { const a = Number(amount); if (a > 0) { p.amount = a; p.description = null; } }
  if (typeof description === 'string' && description.trim()) { p.description = description.trim(); p.amount = null; }
  if (extra !== undefined) p.extra = extra && String(extra).trim() ? String(extra).trim() : null;
  if (typeof reason === 'string' && reason.trim()) p.reason = reason.trim();
  db.commit();
  audit(req.user.id, 'penalty.update', 'penalty', p.id);
  notify(p.studentId, { type: 'penalty_new', level: 'info', title: 'Strafe angepasst', body: `${penaltyText(p)} – Grund: ${p.reason}`, deepLink: '/strafen' });
  res.json({ penalty: penaltyView(p) });
});

// Schüler meldet eine Zahlung/Erledigung -> Anfrage an die Lehrkraft (noch NICHT
// offiziell erledigt). Nur der betroffene Schüler, nur genehmigte Strafen.
router.post('/penalties/:id/request-payment', requireAuth, (req, res) => {
  const p = byId('penalties', req.params.id);
  if (!p) return res.status(404).json({ error: 'Nicht gefunden' });
  if (p.studentId !== req.user.id) return res.status(403).json({ error: 'Nur eigene Strafen können gemeldet werden' });
  if (p.status !== 'approved') return res.status(400).json({ error: 'Nur offene Strafen können gemeldet werden' });
  p.status = 'payment_pending';
  p.paymentRequestedAt = new Date().toISOString();
  p.paymentRequestedBy = req.user.id;
  db.commit();
  audit(req.user.id, 'penalty.request_payment', 'penalty', p.id);
  db.all('users')
    .filter((u) => canManageClass(u, p.classId) && u.role === ROLES.KLASSENLEHRER)
    .forEach((t) => notify(t.id, {
      type: 'penalty_payment_request', level: 'info',
      title: p.type === 'money' ? 'Zahlung zu bestätigen' : 'Erledigung zu bestätigen',
      body: `${p.studentName} meldet ${penaltyText(p)} als bezahlt/erledigt.`,
      deepLink: '/strafen', refId: p.id,
    }));
  res.json({ penalty: penaltyView(p) });
});

// Lehrkraft bestätigt die gemeldete Zahlung -> offiziell erledigt.
router.post('/penalties/:id/confirm-payment', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const p = penaltyForManager(req, res);
  if (!p) return;
  if (p.status !== 'payment_pending') return res.status(400).json({ error: 'Keine offene Zahlungsmeldung' });
  p.status = 'settled';
  p.settledBy = req.user.id;
  p.settledByName = req.user.name;
  p.settledAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'penalty.confirm_payment', 'penalty', p.id);
  notify(p.studentId, { type: 'penalty_settled', level: 'success', title: p.type === 'money' ? 'Zahlung bestätigt' : 'Erledigung bestätigt', body: `${penaltyText(p)} wurde als erledigt bestätigt.`, deepLink: '/strafen' });
  res.json({ penalty: penaltyView(p) });
});

// Lehrkraft lehnt die gemeldete Zahlung ab -> zurück auf offen.
router.post('/penalties/:id/decline-payment', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const p = penaltyForManager(req, res);
  if (!p) return;
  if (p.status !== 'payment_pending') return res.status(400).json({ error: 'Keine offene Zahlungsmeldung' });
  p.status = 'approved';
  p.paymentRequestedAt = null;
  p.paymentRequestedBy = null;
  db.commit();
  audit(req.user.id, 'penalty.decline_payment', 'penalty', p.id);
  notify(p.studentId, { type: 'penalty_new', level: 'warning', title: p.type === 'money' ? 'Zahlung nicht bestätigt' : 'Erledigung nicht bestätigt', body: `${penaltyText(p)} ist weiterhin offen.`, deepLink: '/strafen' });
  res.json({ penalty: penaltyView(p) });
});

// Löschen: eigener, noch offener Eintrag (z. B. Klassensprecher-Tippfehler) oder Admin.
router.delete('/penalties/:id', requireAuth, (req, res) => {
  const list = db.all('penalties');
  const idx = list.findIndex((p) => p.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Nicht gefunden' });
  const p = list[idx];
  const own = p.createdBy === req.user.id && p.status === 'pending';
  if (!own && !isAdmin(req.user) && !(req.user.role === ROLES.KLASSENLEHRER && canManageClass(req.user, p.classId)))
    return res.status(403).json({ error: 'Kein Zugriff' });
  list.splice(idx, 1);
  db.commit();
  audit(req.user.id, 'penalty.delete', 'penalty', p.id);
  res.json({ ok: true });
});

// =============================================================================
// Eltern ↔ Kind: Verknüpfung per Familien-Code
//
// Jeder Schüler hat einen kurzen Familien-Code. Eltern geben ihn in ihrem Konto
// ein und werden dadurch mit dem Kind verknüpft (dürfen dann dessen Anwesenheit,
// Berichte, Verhalten & Strafen sehen). Der Code ist mehrfach nutzbar (Vater und
// Mutter) und kann vom Schüler/Verwalter neu erzeugt (= alter ungültig) werden.
// Die maßgebliche Verknüpfung durch die Leitung bleibt zusätzlich über
// PATCH /admin/users/:id { childIds } möglich.
// =============================================================================

const FAMILY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // ohne 0/O/1/I/L
const LINKABLE_ROLES = [ROLES.SCHUELER, ROLES.KLASSENSPRECHER];

// 8 Zeichen aus sicherem Zufall (rund 850 Milliarden Möglichkeiten). Ältere
// 6-stellige Codes bleiben gültig, bis sie neu erzeugt werden.
function genFamilyCode() {
  let c = '';
  for (let i = 0; i < 8; i++) c += FAMILY_ALPHABET[crypto.randomInt(FAMILY_ALPHABET.length)];
  return c;
}
function ensureFamilyCode(student) {
  if (!student.familyCode) {
    let code;
    do {
      code = genFamilyCode();
    } while (db.all('users').some((u) => u.familyCode === code));
    student.familyCode = code;
    db.commit();
  }
  return student.familyCode;
}

// Schüler: eigenen Familien-Code ansehen / neu erzeugen.
router.get('/me/family-code', requireAuth, requireRole(LINKABLE_ROLES), (req, res) => {
  res.json({ code: ensureFamilyCode(req.user) });
});
router.post('/me/family-code/rotate', requireAuth, requireRole(LINKABLE_ROLES), (req, res) => {
  req.user.familyCode = null;
  res.json({ code: ensureFamilyCode(req.user) });
});

// Verwalter/Admin (oder der Schüler selbst): Familien-Code eines Schülers ansehen,
// um ihn den Eltern weiterzugeben.
router.get('/students/:id/family-code', requireAuth, (req, res) => {
  const student = findUserById(req.params.id);
  if (!student || !LINKABLE_ROLES.includes(student.role))
    return res.status(404).json({ error: 'Schüler nicht gefunden' });
  const managesClass = req.user.role === ROLES.KLASSENLEHRER && (student.classIds || []).some(c => !isExtraClass(c) && canManageClass(req.user, c));
  if (!(req.user.id === student.id || isAdmin(req.user) || managesClass))
    return res.status(403).json({ error: 'Kein Zugriff' });
  res.json({ code: ensureFamilyCode(student), studentName: student.name });
});

// Eltern: verknüpfte Kinder auflisten.
router.get('/family/children', requireAuth, requireRole(ROLES.ELTERN), (req, res) => {
  const children = (req.user.childIds || [])
    .map((cid) => {
      const c = findUserById(cid);
      if (!c) return null;
      const klass = findClass(homeClassId(c));
      return { id: c.id, name: c.name, className: klass?.name || null };
    })
    .filter(Boolean);
  res.json({ children });
});

// Eltern: mit einem Kind per Code verknüpfen.
router.post('/family/link', requireAuth, requireRole(ROLES.ELTERN), (req, res) => {
  // Schutz gegen Durchprobieren: nach 5 falschen Codes 15 Minuten Pause.
  if (limits.familyUser.blocked(req.user.id)) return res.status(429).json({ error: TOO_MANY });
  const code = String(req.body?.code || '').trim().toUpperCase();
  if (code.length < 4) return res.status(400).json({ error: 'Bitte einen gültigen Familien-Code eingeben' });
  const student = db
    .all('users')
    .find((u) => LINKABLE_ROLES.includes(u.role) && u.familyCode && u.familyCode.toUpperCase() === code);
  if (!student) {
    limits.familyUser.fail(req.user.id);
    return res.status(404).json({ error: 'Familien-Code ungültig' });
  }

  req.user.childIds = req.user.childIds || [];
  if (req.user.childIds.includes(student.id))
    return res.status(400).json({ error: `${student.name} ist bereits mit deinem Konto verknüpft` });
  req.user.childIds.push(student.id);
  student.parentIds = student.parentIds || [];
  if (!student.parentIds.includes(req.user.id)) student.parentIds.push(req.user.id);
  db.commit();
  audit(req.user.id, 'family.link', 'user', student.id);
  notify(student.id, {
    type: 'family_linked',
    level: 'info',
    title: 'Elternteil verknüpft',
    body: `${req.user.name} ist jetzt mit deinem Konto verknüpft.`,
    deepLink: '/konto',
  });
  const klass = findClass(homeClassId(student));
  res.json({ child: { id: student.id, name: student.name, className: klass?.name || null } });
});

// Eltern: Verknüpfung zu einem Kind wieder lösen.
router.post('/family/unlink', requireAuth, requireRole(ROLES.ELTERN), (req, res) => {
  const { childId } = req.body || {};
  req.user.childIds = (req.user.childIds || []).filter((c) => c !== childId);
  const student = findUserById(childId);
  if (student) student.parentIds = (student.parentIds || []).filter((p) => p !== req.user.id);
  db.commit();
  audit(req.user.id, 'family.unlink', 'user', childId);
  res.json({ ok: true });
});

// =============================================================================
// Verknüpfte Konten (Multi-Account): eine Person kann mehrere Rollen-Konten
// besitzen (z. B. Lehrkraft in Klasse 3 UND Schüler in Klasse 5/6). Die Konten
// werden mit dem jeweiligen Passwort einmalig verknüpft; danach sieht man die
// Benachrichtigungen aller Konten und kann ohne erneutes Passwort wechseln.
// =============================================================================

function unreadCountFor(userId) {
  const user = findUserById(userId);
  return db.all('notifications').filter((n) => n.userId === userId && !n.read && visibleNote(n, user)).length;
}

function linkedAccountView(u) {
  return { id: u.id, name: u.name, role: u.role, roleLabel: ROLE_LABELS[u.role] || u.role, classNames: (u.classIds || []).map((c) => findClass(c)?.name).filter(Boolean), unread: unreadCountFor(u.id) };
}

// Alle mit dem aktuellen Konto verknüpften (aktiven) Konten.
router.get('/me/linked-accounts', requireAuth, (req, res) => {
  const ids = req.user.linkedAccountIds || [];
  const accounts = ids
    .map((id) => findUserById(id))
    .filter(activeAccount)
    .map(linkedAccountView);
  res.json({ accounts });
});

// Ein weiteres eigenes Konto per E-Mail + Passwort verknüpfen (beidseitig).
// Konten verknüpfen darf NUR die Verwaltung (Admin/Leitung) freigeben – so kann
// sich z. B. kein Schüler selbst ein zweites Konto anhängen.
router.post('/me/link-account', requireAuth, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Verknüpfte Konten richtet nur die Verwaltung ein.' });
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'E-Mail und Passwort des anderen Kontos erforderlich' });
  const other = findUserByEmail(email);
  if (!other || !(await verifyPassword(password, other.passwordHash)))
    return res.status(401).json({ error: 'E-Mail oder Passwort des anderen Kontos ist falsch' });
  if (other.id === req.user.id) return res.status(400).json({ error: 'Das ist dasselbe Konto' });
  if (other.status === 'disabled') return res.status(400).json({ error: 'Das andere Konto ist deaktiviert' });

  req.user.linkedAccountIds = req.user.linkedAccountIds || [];
  other.linkedAccountIds = other.linkedAccountIds || [];
  if (!req.user.linkedAccountIds.includes(other.id)) req.user.linkedAccountIds.push(other.id);
  if (!other.linkedAccountIds.includes(req.user.id)) other.linkedAccountIds.push(req.user.id);
  db.commit();
  audit(req.user.id, 'account.link', 'user', other.id);
  res.json({ account: linkedAccountView(other) });
});

// Admin/Leitung verknüpft ZWEI beliebige Konten miteinander (z. B. dieselbe
// Person als Schüler + Klassenlehrer + Leitung). Keine Passwörter nötig – die
// Verwaltung hat die Autorität. Beidseitig.
router.post('/admin/link-accounts', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const { emailA, emailB } = req.body || {};
  const a = findUserByEmail((emailA || '').trim());
  const b = findUserByEmail((emailB || '').trim());
  if (!a || !b) return res.status(404).json({ error: 'Mindestens ein Konto wurde nicht gefunden' });
  if (a.id === b.id) return res.status(400).json({ error: 'Das ist dasselbe Konto' });
  // Verknüpfte Konten lassen sich ohne Passwort wechseln. Deshalb darf niemand
  // Konten verknüpfen, deren Rolle er nicht selbst vergeben dürfte -- sonst
  // käme die DBZ-Leitung so an ein Administrator-Konto.
  if ([...personAccounts(a), ...personAccounts(b)].some((u) => !canGrantRole(req.user, u.role)))
    return res.status(403).json({ error: 'Konten mit der Rolle „System-Administrator" kann nur ein System-Administrator verknüpfen' });
  a.linkedAccountIds = a.linkedAccountIds || [];
  b.linkedAccountIds = b.linkedAccountIds || [];
  if (!a.linkedAccountIds.includes(b.id)) a.linkedAccountIds.push(b.id);
  if (!b.linkedAccountIds.includes(a.id)) b.linkedAccountIds.push(a.id);
  db.commit();
  audit(req.user.id, 'account.link.admin', 'user', b.id, null, { with: a.id });
  // Beide informieren.
  [a, b].forEach((u) => notify(u.id, { type: 'account_linked', level: 'info', title: 'Konten verknüpft', body: 'Die Verwaltung hat deine Konten verknüpft. Du kannst jetzt zwischen ihnen wechseln.', deepLink: '/konto' }));
  res.json({ ok: true, a: linkedAccountView(a), b: linkedAccountView(b) });
});

// Verknüpfung wieder lösen (beidseitig).
router.post('/me/unlink-account', requireAuth, (req, res) => {
  const { id } = req.body || {};
  req.user.linkedAccountIds = (req.user.linkedAccountIds || []).filter((x) => x !== id);
  const other = findUserById(id);
  if (other) other.linkedAccountIds = (other.linkedAccountIds || []).filter((x) => x !== req.user.id);
  db.commit();
  audit(req.user.id, 'account.unlink', 'user', id);
  res.json({ ok: true });
});

// Zu einem verknüpften Konto wechseln (ohne erneutes Passwort – die Verknüpfung
// wurde bereits mit Passwort bestätigt). Setzt ein neues Sitzungs-Cookie.
router.post('/me/switch/:id', requireAuth, (req, res) => {
  if (!(req.user.linkedAccountIds || []).includes(req.params.id))
    return res.status(403).json({ error: 'Konto ist nicht mit deinem verknüpft' });
  const target = findUserById(req.params.id);
  if (!target || target.status === 'disabled') return res.status(404).json({ error: 'Konto nicht verfügbar' });
  if (!activeAccount(target)) return res.status(403).json({ error: 'Diese Rolle ist nicht mehr aktiv.' });
  issueToken(res, target, { sb: inSandbox() });
  // Zuletzt genutzte Rolle merken: beim nächsten Anmelden startet die Person
  // direkt dort (z. B. Lehrkraft statt Schüler-Ansicht).
  personAccounts(target).forEach((a) => { if (a.email) a.lastActiveAccountId = target.id; });
  db.commit();
  audit(req.user.id, 'account.switch', 'user', target.id);
  res.json({ user: publicUser(target) });
});

// =============================================================================
// Mehrere Rollen pro Person
//
// Eine Person meldet sich EINMAL an (E-Mail + Passwort ihres Hauptkontos). Die
// Verwaltung kann ihr danach weitere Rollen geben (z. B. Schüler in Klasse 6 +
// Klassenlehrer in Klasse 3 + DBZ-Leitung). Jede Rolle ist technisch ein
// eigenes, verknüpftes Rollenkonto OHNE eigene E-Mail/Passwort -- so bleiben
// die Daten sauber getrennt (Schüler-Anwesenheit ≠ Lehrer-Klassenzuordnung),
// und die Person wechselt oben im Menü einfach die Rolle.
// Rechte: System-Administrator vergibt jede Rolle, die DBZ-Leitung höchstens
// "DBZ-Leitung" (nie System-Administrator).
// =============================================================================

function personAccounts(u) {
  const ids = new Set([u.id]);
  const queue = [u.id];
  while (queue.length) {
    const x = findUserById(queue.shift());
    (x?.linkedAccountIds || []).forEach((l) => { if (!ids.has(l)) { ids.add(l); queue.push(l); } });
  }
  return [...ids].map(findUserById).filter(Boolean);
}
/** Das Anmelde-Konto einer Person -- stabil, egal von welchem ihrer Konten man ausgeht. */
function personMain(u) {
  if (!u.roleOf && !(u.linkedAccountIds || []).length) return u;
  const accounts = personAccounts(u);
  const withLogin = accounts.filter((a) => a.email && a.status !== 'disabled');
  const pool = withLogin.length ? withLogin : accounts.filter((a) => a.email);
  const sorted = (pool.length ? pool : accounts).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
  return sorted[0] || u;
}
function linkAllAccounts(accounts) {
  accounts.forEach((a) => {
    a.linkedAccountIds = a.linkedAccountIds || [];
    accounts.forEach((b) => { if (a.id !== b.id && !a.linkedAccountIds.includes(b.id)) a.linkedAccountIds.push(b.id); });
  });
}
const canGrantRole = (actor, role) => actor.role === ROLES.SUPER_ADMIN || (actor.role === ROLES.LEITUNG && ![ROLES.SUPER_ADMIN, ROLES.LEITUNG].includes(role));
function roleAccountView(u) {
  return {
    id: u.id,
    role: u.role,
    roleLabel: ROLE_LABELS[u.role] || u.role,
    validUntil: u.validUntil,
    classIds: u.classIds || [],
    classNames: (u.classIds || []).map((c) => findClass(c)?.name).filter(Boolean),
    childNames: (u.childIds || []).map((c) => findUserById(c)?.name).filter(Boolean),
    status: u.status,
    // Hauptkonto = das mit E-Mail/Passwort (dort meldet sich die Person an).
    login: Boolean(u.email),
    email: u.email || null,
  };
}
function cleanRoleClassIds(role, classIds) {
  const ids = (Array.isArray(classIds) ? classIds : []).filter((c) => findClass(c));
  if (TEACHING_ROLES.includes(role)) return [...new Set(ids)];
  if (STUDENT_ROLES.includes(role)) return ids.slice(0, 1); // Schüler ohne Klasse ist erlaubt
  return [];
}

router.get('/admin/users/:id/roles', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const u = findUserById(req.params.id);
  if (!u) return res.status(404).json({ error: 'Nutzer nicht gefunden' });
  const accounts = personAccounts(u);
  const main = accounts.find((a) => a.email) || u;
  res.json({
    person: { id: main.id, name: main.name, email: main.email || null },
    accounts: accounts.map(roleAccountView),
    grantable: req.user.role===ROLES.SUPER_ADMIN ? ALL_ROLES : [],
  });
});

router.post('/admin/users/:id/roles', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const u = findUserById(req.params.id);
  if (!u) return res.status(404).json({ error: 'Nutzer nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, u)) return;
  const { role } = req.body || {};
  if (!ALL_ROLES.includes(role)) return res.status(400).json({ error: 'Ungültige Rolle' });
  if (!canGrantRole(req.user, role)) return res.status(403).json({ error: 'Die DBZ-Leitung kann höchstens die Rolle „DBZ-Leitung" vergeben' });
  const accounts = personAccounts(u);
  const main = accounts.find((a) => a.email) || u;
  const validUntil = parseValidUntil(req.body?.validUntil) ?? todayIso();
  if (validUntil === false) return res.status(400).json({ error: 'Ungültiges Enddatum' });
  const classIds = cleanRoleClassIds(role, req.body?.classIds);
  const existing = accounts.find((a) => a.role === role || (STUDENT_ROLES.includes(role) && STUDENT_ROLES.includes(a.role)));
  let account;
  if (existing) {
    if (existing.status !== 'disabled') return res.status(409).json({ error: `${main.name} hat diese Rolle bereits` });
    // Früher entzogene Rolle wieder aktivieren (alte Daten bleiben erhalten).
    existing.status = 'active';
    existing.role = role;
    if (role === ROLES.VERTRETUNG) existing.validUntil = validUntil;
    existing.classIds = classIds;
    existing.name = main.name;
    account = existing;
  } else {
    account = {
      id: newId('user'),
      name: main.name,
      email: null,
      passwordHash: null,
      role,
      classIds,
      childIds: [],
      status: 'active',
      roleOf: main.id,
      ...(role === ROLES.VERTRETUNG ? { validUntil } : {}),
      isDemo: Boolean(u.isDemo),
      consentAt: main.consentAt || null,
      createdAt: new Date().toISOString(),
    };
    db.insert('users', account);
    accounts.push(account);
  }
  linkAllAccounts(accounts);
  db.commit();
  audit(req.user.id, 'user.role_add', 'user', account.id, null, { person: main.id, role, classIds });
  notify(account.id, {
    type: 'account_linked', level: 'info', title: `Neue Rolle: ${ROLE_LABELS[role]}`,
    body: 'Du kannst jetzt unten im Menü (bei deinem Namen) zwischen deinen Rollen wechseln.', deepLink: '/dashboard',
  });
  // Das letzte Wort hat der System-Administrator: über jede neue Rolle informieren.
  if (req.user.role !== ROLES.SUPER_ADMIN) superAdminIds().forEach((id) => notify(id, {
    type: 'approval', level: 'info', title: 'Rolle vergeben',
    body: `${req.user.name} hat ${main.name} die Rolle „${ROLE_LABELS[role]}" gegeben.`, deepLink: '/admin',
  }));
  res.json({ account: roleAccountView(account) });
});

// Klassen einer Rolle ändern (z. B. Lehrkraft übernimmt zusätzlich Klasse 4).
router.patch('/admin/users/:id/roles/:accountId', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const u = findUserById(req.params.id);
  const acc = findUserById(req.params.accountId);
  if (!u || !acc || !personAccounts(u).some((a) => a.id === acc.id)) return res.status(404).json({ error: 'Rolle nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, acc)) return;
  if (!canGrantRole(req.user, acc.role)) return res.status(403).json({ error: 'Keine Berechtigung für diese Rolle' });
  const before = { classIds: acc.classIds };
  const wanted = cleanRoleClassIds(acc.role, req.body?.classIds);
  if (STUDENT_ROLES.includes(acc.role)) {
    // Schüler-Rolle: Stammklasse wie überall mit Verlauf wechseln; Zusatzkurse bleiben.
    const target = wanted.find((c) => !isExtraClass(c)) || null;
    const had = homeClassId(acc);
    setHomeClass(acc, target, { by: req.user.id, reason: had && !isExtraClass(had) ? 'transfer' : 'joined' });
  } else {
    acc.classIds = wanted;
  }
  db.commit();
  audit(req.user.id, 'user.role_classes', 'user', acc.id, before, { classIds: acc.classIds });
  res.json({ account: roleAccountView(acc) });
});

// Rolle entziehen: das Rollenkonto wird deaktiviert (Verlauf bleibt erhalten,
// die Rolle lässt sich später wieder vergeben). Das Anmelde-Konto selbst wird
// hier nicht angetastet (dafür "Deaktivieren" in der Nutzerliste).
router.delete('/admin/users/:id/roles/:accountId', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const u = findUserById(req.params.id);
  const acc = findUserById(req.params.accountId);
  if (!u || !acc || !personAccounts(u).some((a) => a.id === acc.id)) return res.status(404).json({ error: 'Rolle nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, acc)) return;
  if (acc.email) return res.status(400).json({ error: 'Das ist das Anmelde-Konto der Person. Rolle hier über „Rolle ändern" anpassen oder das Konto deaktivieren.' });
  if (!canGrantRole(req.user, acc.role)) return res.status(403).json({ error: 'Keine Berechtigung für diese Rolle' });
  if (acc.id === req.user.id) return res.status(400).json({ error: 'Die eigene aktive Rolle kann nicht entzogen werden – wechsle vorher die Rolle' });
  if (acc.role === ROLES.SUPER_ADMIN && db.all('users').filter((x) => x.role === ROLES.SUPER_ADMIN && x.status !== 'disabled').length <= 1)
    return res.status(400).json({ error: 'Der letzte System-Administrator kann nicht entfernt werden' });
  acc.status = 'disabled';
  db.commit();
  audit(req.user.id, 'user.role_remove', 'user', acc.id, { role: acc.role }, null);
  res.json({ ok: true });
});

// =============================================================================
// Ankündigungen (offizielle Mitteilungen – WhatsApp-Ersatz)
// =============================================================================

// Dieselbe Zuständigkeit für Versand, Glocke, Startseite und die Leseliste.
// Bei Familien zählt jedes aktive Kind, das Konto aber nur einmal.
function inAnnouncementAudience(user, { audience }) {
  if (!activeAccount(user)) return false;
  if (audience.type === 'all') return true;
  if (audience.type === 'role') return user.role === audience.role;
  const matches = id => activeClass(id) && (audience.type === 'class'
    ? id === audience.classId
    : audience.type === 'classType' && findClass(id).type === audience.classType);
  if (user.role !== ROLES.ELTERN) return (user.classIds || []).some(matches);
  return (user.childIds || []).some(id => {
    const child = findUserById(id);
    return activeAccount(child) && STUDENT_ROLES.includes(child.role) && (child.classIds || []).some(matches);
  });
}
function announcementAudienceUsers(a) {
  return db.all('users').filter(u => inAnnouncementAudience(u, a));
}

const CLASS_TYPE_LABELS = { online: 'Online-Klassen', presence: 'Präsenz-Klassen' };

function canSeeAnnouncement(user, a) {
  if (!activeAccount(user)) return false;
  if (isAdmin(user)) return true;
  return inAnnouncementAudience(user, a) && thisYearFor(user, [a], item => item.createdAt).length > 0;
}

// Erlaubte Reaktionen auf Ankündigungen (wie bei WhatsApp).
const ANNOUNCEMENT_REACTIONS = ['❤️', '👍', '👎', '😂', '🤲', '😮'];

function announcementFrom(a) {
  if (a.fromLabel) return a.fromLabel;
  const author = findUserById(a.authorId);
  if (a.audience?.type === 'class' && TEACHING_ROLES.includes(a.authorRole)) return boxLabel(`klasse:${a.audience.classId}`);
  return boxLabel(staffBoxes(author || { role: a.authorRole })[0] || (a.authorRole === ROLES.SUPER_ADMIN ? 'system' : 'leitung'));
}
function canSeeAnnouncementReads(user, a) {
  return canSeeAnnouncement(user, a) && (isAdmin(user) ||
    (a.audience.type === 'class' && canDecideForClass(user, a.audience.classId)));
}
function announcementView(a, viewer = null) {
  let audienceLabel = 'Ganze Schule';
  if (a.audience.type === 'class') audienceLabel = findClass(a.audience.classId)?.name || 'Klasse';
  else if (a.audience.type === 'role') audienceLabel = ROLE_LABELS[a.audience.role] || a.audience.role;
  else if (a.audience.type === 'classType') audienceLabel = CLASS_TYPE_LABELS[a.audience.classType] || 'Klassen';
  const { readBy, reactions, authorName, ...rest } = a;
  const fromLabel = announcementFrom(a);
  const reactionSummary = {};
  Object.entries(reactions || {}).forEach(([emoji, ids]) => { if (ids.length) reactionSummary[emoji] = { count: ids.length, mine: Boolean(viewer && ids.includes(viewer.id)) }; });
  const view = { ...rest, audienceLabel, fromLabel, reactions: reactionSummary };
  // Mitarbeitende sehen zusätzlich, wer geschrieben hat, und wie viele gelesen haben.
  if (viewer && isStaff(viewer)) {
    view.authorName = authorName;
    if (canSeeAnnouncementReads(viewer, a)) {
      const audience = announcementAudienceUsers(a).filter((u) => u.id !== a.authorId && u.status === 'active');
      view.readStats = { read: audience.filter((u) => readBy?.[u.id]).length, total: audience.length };
    }
  }
  return view;
}

router.post('/announcements', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const { title, body, priority, audience } = req.body || {};
  if (!title || !title.trim() || !body || !body.trim())
    return res.status(400).json({ error: 'Titel und Text sind erforderlich' });
  const aud = audience || { type: 'class' };

  // Reichweite je nach Rolle begrenzen
  if (isAdmin(req.user)) {
    if (aud.type === 'class' && !activeClass(aud.classId)) return res.status(400).json({ error: 'Klasse nicht gefunden' });
    if (aud.type === 'role' && !ALL_ROLES.includes(aud.role)) return res.status(400).json({ error: 'Rolle ungültig' });
    if (aud.type === 'classType' && !['online', 'presence'].includes(aud.classType)) return res.status(400).json({ error: 'Klassentyp ungültig' });
    if (!['all', 'class', 'role', 'classType'].includes(aud.type)) return res.status(400).json({ error: 'Zielgruppe ungültig' });
  } else {
    // Klassenlehrer/Vertretung: nur eigene Klasse
    if (aud.type !== 'class' || !activeClass(aud.classId) || !canManageClass(req.user, aud.classId))
      return res.status(403).json({ error: 'Nur Ankündigungen an die eigene Klasse erlaubt' });
  }

  const a = {
    id: newId('ann'),
    authorId: req.user.id,
    authorName: req.user.name,
    authorRole: req.user.role,
    // Absender nach außen = Postfach (z. B. "Klassenleitung Klasse 3"), nicht die Person.
    fromLabel: aud.type === 'class' && TEACHING_ROLES.includes(req.user.role) ? boxLabel(`klasse:${aud.classId}`) : boxLabel(staffBoxes(req.user)[0] || 'leitung'),
    readBy: {},
    reactions: {},
    title: title.trim(),
    body: body.trim(),
    priority: priority === 'high' ? 'high' : 'normal',
    audience: aud,
    createdAt: new Date().toISOString(),
  };
  db.insert('announcements', a);
  audit(req.user.id, 'announcement.create', 'announcement', a.id);
  // Zielgruppe benachrichtigen (außer Autor)
  notifyBatch(announcementAudienceUsers(a).filter(u => u.id !== req.user.id).map(u => ({
    userId: u.id, type: 'announcement', level: a.priority === 'high' ? 'warning' : 'info',
    title: `${a.fromLabel}: ${a.title}`, body: a.body.slice(0, 140),
    deepLink: '/ankuendigungen', refId: a.id, groupId: a.id,
  })));
  res.json({ announcement: announcementView(a, req.user) });
});

router.get('/announcements', requireAuth, (req, res) => {
  const now = new Date().toISOString();
  let touched = false;
  const visible = db.all('announcements').filter(a => canSeeAnnouncement(req.user, a))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // Lesebestätigung: beim Öffnen der Liste gilt jede sichtbare Ankündigung als gelesen.
  visible.forEach((a) => {
    if (a.authorId === req.user.id) return;
    a.readBy = a.readBy || {};
    if (!a.readBy[req.user.id]) { a.readBy[req.user.id] = now; touched = true; }
  });
  const list = visible.map((a) => announcementView(a, req.user));
  // Ankündigungen gelten als gelesen, sobald die Liste geöffnet wird.
  const shown = new Set(visible.map(a => a.id));
  if (markNotificationsRead(req.user.id, n => n.type === 'announcement' && shown.has(n.refId || n.groupId)) || touched) db.commit();
  res.json({ announcements: list });
});

// Reaktion auf eine Ankündigung setzen/entfernen (alle, die sie sehen dürfen).
router.post('/announcements/:id/react', requireAuth, (req, res) => {
  const a = byId('announcements', req.params.id);
  if (!a || !canSeeAnnouncement(req.user, a)) return res.status(404).json({ error: 'Nicht gefunden' });
  const emoji = String(req.body?.emoji || '');
  if (!ANNOUNCEMENT_REACTIONS.includes(emoji)) return res.status(400).json({ error: 'Ungültige Reaktion' });
  a.reactions = a.reactions || {};
  // Eine Reaktion pro Person (wie WhatsApp): andere Reaktion ersetzt die alte.
  const had = (a.reactions[emoji] || []).includes(req.user.id);
  Object.keys(a.reactions).forEach((k) => { a.reactions[k] = a.reactions[k].filter((id) => id !== req.user.id); if (!a.reactions[k].length) delete a.reactions[k]; });
  if (!had) a.reactions[emoji] = [...(a.reactions[emoji] || []), req.user.id];
  db.commit();
  res.json({ announcement: announcementView(a, req.user) });
});

// Wer hat gelesen / reagiert? (Autor, Leitung/Admin, Lehrkraft der Zielklasse)
router.get('/announcements/:id/readers', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const a = byId('announcements', req.params.id);
  if (!a || !canSeeAnnouncementReads(req.user, a)) return res.status(404).json({ error: 'Nicht gefunden' });
  const reactionOf = (uid) => Object.entries(a.reactions || {}).find(([, ids]) => ids.includes(uid))?.[0] || null;
  const rows = announcementAudienceUsers(a)
    .filter((u) => u.id !== a.authorId && u.status === 'active')
    .map((u) => ({ id: u.id, name: u.name, roleLabel: ROLE_LABELS[u.role] || u.role, readAt: a.readBy?.[u.id] || null, reaction: reactionOf(u.id), lastSeenAt: u.lastSeenAt || null }))
    .sort((x, y) => (x.readAt ? 1 : 0) - (y.readAt ? 1 : 0) || x.name.localeCompare(y.name, 'de'));
  res.json({ readers: rows });
});

router.delete('/announcements/:id', requireAuth, (req, res) => {
  const list = db.all('announcements');
  const idx = list.findIndex((a) => a.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Nicht gefunden' });
  if (!isAdmin(req.user) && (list[idx].authorId !== req.user.id || !canSeeAnnouncementReads(req.user, list[idx])))
    return res.status(403).json({ error: 'Kein Zugriff' });
  const [removed] = list.splice(idx, 1);
  // Zugehörige Benachrichtigungen aller Empfänger entfernen (Zähler/Badges).
  const notes = db.all('notifications');
  for (let i = notes.length - 1; i >= 0; i--) if (notes[i].refId === removed.id) notes.splice(i, 1);
  db.commit();
  audit(req.user.id, 'announcement.delete', 'announcement', removed.id);
  res.json({ ok: true });
});

// =============================================================================
// Benachrichtigungen (DBZ-Inbox)
// =============================================================================

router.get('/notifications', requireAuth, (req, res) => {
  const items = db
    .all('notifications')
    .filter((n) => n.userId === req.user.id && visibleNote(n, req.user))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // Höchstens die 200 neuesten ausliefern (die Zahl der ungelesenen bleibt vollständig).
  const unread = items.filter(n => !n.read);
  const visible = req.query.unread === '1' ? unread : items;
  res.json({ items: visible.slice(0, 200), unread: unread.length, total: visible.length });
});

router.post('/notifications/read', requireAuth, (req, res) => {
  db.all('notifications').forEach((n) => {
    if (n.userId === req.user.id && !n.read && visibleNote(n, req.user)) n.read = true;
  });
  db.commit();
  res.json({ ok: true });
});

// Bereich geöffnet (z. B. Korrektur): dessen Benachrichtigungen gelten als gelesen.
router.post('/notifications/read-route', requireAuth, (req, res) => {
  const route = routeOf(req.body?.route);
  if (!route || OWN_READ_ROUTES.includes(route)) return res.json({ ok: true, marked: 0 });
  let marked = 0;
  db.all('notifications').forEach((n) => {
    if (n.userId !== req.user.id || n.read || routeOf(n.deepLink) !== route || !visibleNote(n, req.user)) return;
    if (n.type === 'family_review' && n.deepLink !== req.body.route) return;
    n.read = true;
    marked++;
  });
  if (marked) db.commit();
  res.json({ ok: true, marked });
});

// Mehrfachauswahl: ausgewählte Benachrichtigungen als gelesen markieren oder löschen.
router.post('/notifications/bulk', requireAuth, (req, res) => {
  const { ids, action } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 2000) return res.status(400).json({ error: 'Keine Auswahl' });
  if (!['read', 'delete'].includes(action)) return res.status(400).json({ error: 'Unbekannte Aktion' });
  if (action === 'delete' && !canDeleteHistory(req.user)) return res.status(403).json({ error: 'Benachrichtigungen können nur als gelesen markiert werden' });
  const wanted = new Set(ids.map(String));
  const notes = db.all('notifications');
  let changed = 0;
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    if (n.userId !== req.user.id || !wanted.has(n.id) || !visibleNote(n, req.user)) continue;
    if (action === 'delete') notes.splice(i, 1);
    else n.read = true;
    changed++;
  }
  db.commit();
  res.json({ ok: true, changed });
});

// Einzelne Benachrichtigung als gelesen markieren (beim Anklicken).
router.post('/notifications/:id/read', requireAuth, (req, res) => {
  const n = byId('notifications', req.params.id);
  if (!n || n.userId !== req.user.id || !visibleNote(n, req.user)) return res.status(404).json({ error: 'Nicht gefunden' });
  n.read = true;
  db.commit();
  res.json({ ok: true });
});

// =============================================================================
// Push-Benachrichtigungen (Browser/Handy) – Abo-Verwaltung
// =============================================================================

// Öffentlicher VAPID-Schlüssel + ob Push serverseitig verfügbar ist.
router.get('/push/status', requireAuth, (req, res) => {
  const enabled = pushConfigured();
  res.json({
    enabled,
    publicKey: enabled ? getPublicKeyB64() : null,
    subscribed: hasSubscription(req.user.id),
    apns: apnsEnabled(),
  });
});

// Die Gerätekennung gehört in den Request-Body, nicht in URLs oder Logs.
router.post('/push/device-status', requireAuth, (req, res) => {
  const enabled = req.body?.token ? apnsEnabled() : pushConfigured();
  res.json({ enabled, subscribed: hasDeviceSubscription(req.user.id, req.body || {}) });
});

// Gerät für Push anmelden (Browser-Subscription speichern).
router.post('/push/subscribe', requireAuth, (req, res) => {
  const rec = saveSubscription(req.user.id, req.body?.subscription);
  if (!rec) return res.status(400).json({ error: 'Ungültige Push-Anmeldung' });
  res.json({ ok: true });
});

// Native iPhone-App: Geräte-Token von Apple speichern (Versand über server/apns.js).
router.post('/push/apns', requireAuth, (req, res) => {
  const rec = saveApnsToken(req.user.id, req.body?.token);
  if (!rec) return res.status(400).json({ error: 'Ungültiges Geräte-Token' });
  res.json({ ok: true, apns: apnsEnabled() });
});
router.post('/push/apns/remove', requireAuth, (req, res) => {
  removeApnsToken(req.user.id, req.body?.token);
  res.json({ ok: true });
});

// Der aktuelle Client übergibt das konkrete Gerät. Leere Anfragen älterer
// Clients behalten die bisherige Funktion für alle eigenen Geräte.
router.post('/push/test', requireAuth, async (req, res) => {
  const device = Object.keys(req.body || {}).length ? req.body : null;
  if (device && (!hasDeviceSubscription(req.user.id, device) || (device.token && device.endpoint))) {
    return res.status(404).json({ error: 'Dieses Gerät ist für dein Konto nicht angemeldet.' });
  }
  const r = await pushToUser(req.user.id, {
    title: 'DBZ – Test ✅',
    body: 'Benachrichtigungen funktionieren. So siehst du neue Nachrichten auch auf dem Sperrbildschirm.',
    url: '/benachrichtigungen', tag: 'test',
  }, device);
  res.json(r);
});

// Gerät abmelden.
router.post('/push/unsubscribe', requireAuth, (req, res) => {
  if (typeof req.body?.endpoint === 'string' && !req.body.endpoint.startsWith('apns:'))
    removeSubscription(req.user.id, req.body.endpoint);
  res.json({ ok: true });
});

// =============================================================================
// Dashboard (rollenabhängig)
// =============================================================================

// Anstehende Termine (Unterricht + Fristen) für die nächsten Tage.
function currentWork(user, student) {
  const assignments = db.all('assignments').filter(a => !a.archived && assignedTo(a, student));
  return thisYearFor(user, workFor(student, assignments, db.all('submissions'), db.all('extensions')),
    a => a.day || a.createdAt).sort(byDueThenNew);
}

function learningFor(user) {
  const parent = user.role === ROLES.ELTERN;
  const learners = parent ? [...new Set(user.childIds || [])].map(findUserById) : [user];
  const students = learners.filter(s => STUDENT_ROLES.includes(s?.role));
  if (!students.length) return [];
  const dates = new Map(db.all('sessions').map(s => [s.id, s.date]));
  const today = schoolDate.format(new Date());
  return students.map(student => {
    const work = currentWork(user, student);
    const records = db.all('attendance').filter(a => a.studentId === student.id && countsForGrade(a.classId))
      .map(a => ({ classId: a.classId, status: a.status, day: dates.get(a.sessionId) || String(a.checkInAt || a.updatedAt || '').slice(0,10) }));
    const requests = db.all('absence_requests').filter(r => r.studentId === student.id);
    return { student, work, ...learningWeek(work, records, requests, today) };
  });
}

function upcomingFor(user, learners, days = 14, limit = 5) {
  const today = new Date(`${todayKey()}T00:00:00`);
  const end = new Date(today);
  end.setDate(end.getDate() + days);
  end.setHours(23, 59, 59, 999);
  const events = [];
  const classes = visibleClasses(user);
  const plan=timetable.events(user,today,end);
  for (const lesson of lessonsFor(classes, today, end)) {
    if(!plan.some(x=>x.planKind==='lesson'&&x.date===lesson.date&&x.classId===lesson.classId&&x.startTime===lesson.startTime&&x.endTime===lesson.endTime))events.push(lessonEvent(lesson));
  }
  for(const x of plan)events.push({...x,title:x.className+' · '+x.title});
  const addDue = (a, due, who) => {
    if (!due) return;
    const dd = new Date(due);
    if (dd < today || dd > end) return;
    events.push({ date: schoolDate.format(dd), type: 'deadline', title: who ? `${a.title} · ${who}` : a.title, time: schoolTime.format(dd) });
  };
  for (const { student, work } of learners) {
    for (const a of work) if (a.open) addDue(a, a.dueAt, user.role === ROLES.ELTERN ? student.name : null);
  }
  if (isClassManager(user)) db.all('assignments').filter((a) => !a.archived && canManageClass(user, a.classId)).forEach((a) => addDue(a, a.dueAt));
  for (const ev of db.all('events')) {
    if ((ev.status && ev.status !== 'approved') || !canSeeSharedEvent(user, ev)) continue;
    for (const date of expandEvent(ev, today, end)) {
      events.push({ date, title: ev.title, type: ev.scope || 'personal',
        time: ev.allDay ? '' : [ev.startTime, ev.endTime].filter(Boolean).join('–') });
    }
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
  // Die nächste Stunde bleibt auch sichtbar, wenn vorher fünf Fristen anstehen.
  const now = new Date();
  const day = schoolDate.format(now);
  const time = schoolTime.format(now);
  const nextLesson = events.find(e => e.type === 'lesson' && !e.cancelled && e.planKind!=='meeting' &&
    (e.date > day || (e.date === day && e.time.split('–')[1] > time)));
  return { upcoming: events.slice(0, limit), nextLesson: nextLesson || null };
}

function unreadMessagesFor(userId) {
  const viewer = findUserById(userId);
  return db.all('threads').reduce((n,t) => n + (mayReadThread(t, viewer) ? countThreadUnread(t, viewer) : 0), 0);
}

router.get('/dashboard', requireAuth, (req, res) => {
  const user = publicUser(req.user);
  const notifications = [];
  let unread = 0;
  for (const n of db.all('notifications')) {
    if (n.userId !== req.user.id || !visibleNote(n, req.user)) continue;
    if (!n.read) unread++;
    // Nur die sechs aktuellsten Einträge für die Startseite vorhalten.
    if (notifications.length === 6 && notifications[5].createdAt >= n.createdAt) continue;
    const index = notifications.findIndex(item => item.createdAt < n.createdAt);
    notifications.splice(index < 0 ? notifications.length : index, 0, n);
    if (notifications.length > 6) notifications.pop();
  }
  const announcements = db
    .all('announcements')
    .filter((a) => canSeeAnnouncement(req.user, a))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3)
    .map((a) => announcementView(a, req.user));
  const learners = learningFor(req.user);
  const { upcoming, nextLesson } = upcomingFor(req.user, learners);
  const unreadMessages = unreadMessagesFor(req.user.id);

  const base = { user, notifications, unread, announcements, upcoming, unreadMessages, org: publicOrg(),
    classLabels: (req.user.classIds || []).map(id => findClass(id)?.name).filter(Boolean),
  };
  if (isAdmin(req.user) && !inSandbox() && lastPersistError) base.storageWarning = true;

  if (STUDENT_ROLES.includes(req.user.role)) {
    const [{ work, reminders }] = learners;
    const open = work.filter(a => a.open).slice(0, 5).map(a => ({
      id: a.id, title: a.title, dueAt: a.dueAt, studentStatus: a.studentStatus,
      subjectName: findSubject(a.subjectId)?.name || null,
    }));
    return res.json({
      ...base,
      // Klassensprecher bleibt Schüler seiner Klasse (gleiche Felder), bekommt
      // aber eine eigene role-Kennung, damit die Startseite zusätzlich die
      // Klassensprecher-Karte (Protokoll) zeigen kann.
      role: req.user.role === ROLES.KLASSENSPRECHER ? 'klassensprecher' : 'schueler',
      attendance: attendanceStats(req.user.id),
      openCount: work.filter(a => a.open).length, openAssignments: open, reminders, nextLesson,
      learning: {
        total: work.length,
        passed: work.filter(a => a.studentStatus === 'passed').length,
        missed: work.filter(a => a.studentStatus === 'missed').length,
      },
      nextSession: nextSessionFor(req.user),
    });
  }

  // Nur echte Lehrkräfte (nicht Admin/Leitung) bekommen die Lehrer-Startseite:
  // isClassManager()/CLASS_MANAGERS schließt Super-Admin/Leitung mit ein (für
  // Berechtigungsprüfungen dort korrekt), die Startseiten-Auswahl braucht hier
  // aber die engere Rolle, sonst sähe Admin/Leitung nie die eigene Verwaltungs-
  // Startseite (bisheriger, unbemerkter Fehler: isClassManager traf zuerst zu).
  if (TEACHING_ROLES.includes(req.user.role)) {
    const classes = visibleClasses(req.user).filter(c => c.active !== false);
    const todaySessions = classes
      .filter((c) => canManageClass(req.user, c.id))
      .map((c) => sessionView(ensureTodaySession(c), c, req.user));
    const pendingAbsences = db
      .all('absence_requests')
      .filter((r) => r.status === 'pending' && canManageClass(req.user, r.classId)).length;
    const pendingReviews = db
      .all('submissions')
      .filter((s) => s.status === 'submitted' && inReviewQueue(req.user, s)).length;
    const pendingProtocols = db
      .all('protocols')
      .filter((p) => p.status === 'submitted' && canManageClass(req.user, p.classId)).length;
    return res.json({
      ...base,
      role: 'lehrer',
      todaySessions,
      pending: { absences: pendingAbsences, reviews: pendingReviews, protocols: pendingProtocols },
      classes: classes.map((c) => ({ id: c.id, name: c.name })),
    });
  }

  if (req.user.role === ROLES.ELTERN) {
    const children = learners.map(({ student, work, weeks, reminders }) => ({
      openCount: work.filter(a => a.open).length,
      id: student.id, name: student.name, hasClass: !!homeClassId(student), attendance: attendanceStats(student.id),
      weeks, reminders,
    }));
    return res.json({ ...base, role: 'eltern', children });
  }

  // Admin/Leitung
  return res.json({
    ...base,
    role: 'admin',
    stats: {
      users: db.all('users').length,
      classes: db.all('classes').length,
      students: db.all('users').filter((u) => STUDENT_ROLES.includes(u.role)).length,
      pendingUsers: db.all('users').filter((u) => u.status === 'pending').length,
    },
  });
});

function publicOrg() {
  const o = org();
  return { name: o.name, shortName: o.shortName, socialLinks: o.socialLinks };
}

function nextSessionFor(user) {
  const classId = homeClassId(user);
  const klass = findClass(classId);
  if (!klass) return null;
  const today = db.all('sessions').find((s) => s.classId === classId && s.date === todayKey());
  if (today) return sessionView(today, klass, user);
  return {
    className: klass.name,
    weekday: klass.weekday,
    scheduledStart: null,
    startTime: klass.startTime,
    endTime: klass.endTime,
  };
}

// =============================================================================
// Admin: Nutzer & Klassen
// =============================================================================

// Genehmigungen: Grundlegende Struktur-Änderungen der Leitung (neue Konten,
// neue Klassen) werden NICHT sofort wirksam, sondern müssen vom
// System-Administrator bestätigt werden. Der System-Administrator selbst wirkt
// sofort (er bestätigt nicht sich selbst).
// Seit 16.11.2026 entschieden: Die Leitung darf Konten anlegen, freischalten und
// Klassen anlegen, ohne dass der Administrator bestätigt. Er wird weiter
// informiert. Die Bestätigungspflicht lässt sich in den Einstellungen wieder
// einschalten (nur Administrator).
function needsApproval(user) {
  return user.role === ROLES.LEITUNG && org().leitungNeedsApproval === true;
}
/** Administrator über eine direkt wirksame Änderung der Leitung informieren. */
function informAdmins(user, summary) {
  if (user.role !== ROLES.LEITUNG) return;
  superAdminIds().forEach((id) => notify(id, { type: 'approval', level: 'info', title: 'Änderung durch die Leitung', body: `${user.name}: ${summary}`, deepLink: '/admin' }));
}
function superAdminIds() {
  return db.all('users').filter((u) => u.role === ROLES.SUPER_ADMIN && u.status !== 'disabled').map((u) => u.id);
}
function leitungIds() {
  return db.all('users').filter((u) => u.role === ROLES.LEITUNG && u.status !== 'disabled').map((u) => u.id);
}
// --- Genehmigungsanträge ------------------------------------------------------
// Jede Antragsart hat feste Genehmiger und eine Sicherheitsstufe (nie vom
// Antrag selbst bestimmt). Ein Antrag gilt nur für genau den Datenstand, für
// den er gestellt wurde (Prüfsumme), läuft nach CR_EXPIRE_DAYS ab und wird
// höchstens einmal ausgeführt. Siehe docs/KI-ASSISTENT.md (E5).
const CR_EXPIRE_DAYS = 14;
const CR_TYPES = {
  create_user: { label: 'Neues Konto', level: 2, approvers: [ROLES.SUPER_ADMIN] },
  create_class: { label: 'Neue Klasse', level: 2, approvers: [ROLES.SUPER_ADMIN] },
  assign_class: { label: 'Klassenzuweisung', level: 2, approvers: [ROLES.SUPER_ADMIN] },
  remove_student: { label: 'Schüler aus der Klasse nehmen', level: 3, approvers: [ROLES.SUPER_ADMIN, ROLES.LEITUNG] },
  deactivate_user: { label: 'Konto deaktivieren (Löschantrag)', level: 3, approvers: [ROLES.SUPER_ADMIN, ROLES.LEITUNG] },
};
const CR_STATUS_OPEN = 'pending';
/** Prüfsumme des betroffenen Datensatzes – ändert er sich, verfällt die Genehmigung. */
function crFingerprint(type, payload) {
  if (type === 'remove_student' || type === 'deactivate_user') {
    const u = findUserById(payload?.userId);
    if (!u) return 'missing';
    return crypto.createHash('sha256').update(JSON.stringify([u.status, u.role, homeClassId(u), (u.classIds || []).slice().sort()])).digest('hex').slice(0, 16);
  }
  return null;
}
function canDecideRequest(user, cr) {
  const t = CR_TYPES[cr.type];
  if (!t || !t.approvers.includes(user.role)) return false;
  // Niemand genehmigt den eigenen Antrag (auch nicht über eine andere eigene Rolle).
  return !personAccounts(findUserById(cr.requestedBy) || { id: cr.requestedBy }).some((a) => a.id === user.id);
}
/** Abgelaufene offene Anträge kennzeichnen (beim Lesen, ohne Hintergrundjob). */
function expireRequests() {
  const cutoff = Date.now() - CR_EXPIRE_DAYS * 86400000;
  let changed = false;
  for (const cr of db.all('change_requests')) {
    if (cr.status === CR_STATUS_OPEN && new Date(cr.createdAt).getTime() < cutoff) { cr.status = 'expired'; cr.decidedAt = new Date().toISOString(); changed = true; }
  }
  if (changed) db.commit();
}
function crView(cr, viewer) {
  const p = { ...(cr.payload || {}) };
  delete p.passwordHash; // niemals den Passwort-Hash nach außen geben
  const t = CR_TYPES[cr.type] || {};
  const target = p.userId ? findUserById(p.userId) : null;
  return {
    id: cr.id, type: cr.type, typeLabel: t.label || cr.type, level: t.level || 2, summary: cr.summary, payload: p,
    reason: cr.reason || null, requestedByName: cr.requestedByName, requestedByRole: cr.requestedByRole || null,
    status: cr.status, createdAt: cr.createdAt, decidedByName: cr.decidedByName, decidedAt: cr.decidedAt,
    result: cr.result || null, error: cr.error || null,
    // Was sich ändern würde (für die Vorschau beim Genehmigen).
    preview: target ? { name: target.name, classNow: findClass(homeClassId(target))?.name || null, statusNow: target.status } : null,
    canDecide: viewer ? cr.status === CR_STATUS_OPEN && canDecideRequest(viewer, cr) : false,
    mine: viewer ? cr.requestedBy === viewer.id : false,
  };
}
function submitChangeRequest(user, type, summary, payload, extra = {}) {
  const cr = {
    id: newId('chg'), type, summary, payload,
    requestedBy: user.id, requestedByName: user.name, requestedByRole: user.role,
    status: CR_STATUS_OPEN, createdAt: new Date().toISOString(),
    decidedBy: null, decidedByName: null, decidedAt: null,
    fingerprint: crFingerprint(type, payload),
    ...extra,
  };
  db.insert('change_requests', cr);
  audit(user.id, 'change_request.create', 'change_request', cr.id, null, { type });
  const approvers = CR_TYPES[type]?.approvers || [ROLES.SUPER_ADMIN];
  const ids = new Set([...(approvers.includes(ROLES.SUPER_ADMIN) ? superAdminIds() : []), ...(approvers.includes(ROLES.LEITUNG) ? leitungIds() : [])]);
  ids.delete(user.id);
  ids.forEach((id) => notify(id, {
    type: 'approval', level: 'action', title: 'Bestätigung nötig',
    body: `${user.name}: ${summary}`, deepLink: '/admin?tab=approvals', refId: cr.id, groupId: cr.id,
  }));
  return cr;
}
// Führt eine genehmigte Änderung tatsächlich aus.
function applyChangeRequest(cr) {
  if (cr.type === 'create_user') {
    if (findUserByEmail(cr.payload.email)) throw new Error('E-Mail ist inzwischen bereits vergeben');
    const u = {
      id: newId('user'), name: cr.payload.name, email: cr.payload.email,
      passwordHash: cr.payload.passwordHash, role: cr.payload.role,
      classIds: cr.payload.classIds || [], childIds: cr.payload.childIds || [],
      ...(cr.payload.validUntil ? { validUntil: cr.payload.validUntil } : {}),
      status: 'active', createdAt: new Date().toISOString(),
    };
    db.insert('users', u);
    return u.id;
  }
  if (cr.type === 'create_class') {
    const c = {
      id: newId('class'), organizationId: org().id, name: cr.payload.name,
      kind: cr.payload.kind === 'extra' ? 'extra' : 'regular',
      type: cr.payload.type || 'presence', language: cr.payload.language || 'de',
      weekday: Number.isFinite(cr.payload.weekday) ? cr.payload.weekday : 6,
      startTime: cr.payload.startTime || '14:00', endTime: cr.payload.endTime || '18:00',
      active: true, createdAt: new Date().toISOString(),
    };
    db.insert('classes', c);
    return c.id;
  }
  if (cr.type === 'remove_student') {
    const u = findUserById(cr.payload.userId);
    if (!u || !STUDENT_ROLES.includes(u.role)) throw new Error('Schüler nicht mehr vorhanden');
    if (homeClassId(u) !== cr.payload.classId) throw new Error('Schüler ist nicht mehr in dieser Klasse');
    setHomeClass(u, null, { by: cr.decidedBy, reason: 'left' });
    return u.id;
  }
  if (cr.type === 'deactivate_user') {
    const u = findUserById(cr.payload.userId);
    if (!u) throw new Error('Konto nicht mehr vorhanden');
    if (isLastSuperAdmin(u)) throw new Error('Der letzte System-Administrator kann nicht deaktiviert werden');
    u.status = 'disabled';
    revokeSessions(u);
    return u.id;
  }
  if (cr.type === 'assign_class') {
    const u = findUserById(cr.payload.userId);
    if (!u || u.status !== 'pending') throw new Error('Registrierung nicht mehr offen');
    const role = cr.payload.role || ROLES.SCHUELER;
    const classIds = cr.payload.classIds || (cr.payload.classId ? [cr.payload.classId] : []);
    if (classIds.some((id) => !findClass(id))) throw new Error('Klasse nicht gefunden');
    if (STUDENT_ROLES.includes(role) && classIds.length !== 1) throw new Error('Klasse nicht gefunden');
    if(STUDENT_ROLES.includes(role)&&!availableSeat(findClass(classIds[0])))throw new Error('Klasse voll oder inaktiv');
    activatePending(u, role, classIds);
    return u.id;
  }
  throw new Error('Unbekannter Änderungstyp');
}

// Wartende offene Registrierungen (ohne Klasse) auflisten/zuweisen/ablehnen.
function availableSeat(c){
  return c && c.active!==false&&!isExtraClass(c.id)&&(!c.capacity||targetStudentsOfClass(c.id).length<c.capacity);
}
router.post('/admin/pending-registrations/:id/wait',requireAuth,requireRole(ROLES.SUPER_ADMIN,ROLES.LEITUNG),(req,res)=>{
  const u=findUserById(req.params.id), c=findClass(req.body?.classId);
  if(!u||u.status!=='pending'||Boolean(req.user.isDemo)!==Boolean(u.isDemo))return res.sendStatus(404);
  if(pendingPlacement(u.id))return res.status(409).json({error:'Zuweisung wartet auf Freigabe.'});
  if(req.body?.classId===null)delete u.waiting;
  else if(!c||c.active===false||isExtraClass(c.id)||!visibleClasses(req.user).some(k=>k.id===c.id))return res.sendStatus(400);
  else if(u.waiting?.classId!==c.id)u.waiting={classId:c.id,since:new Date().toISOString()};
  audit(req.user.id,'registration.wait','user',u.id,null,u.waiting);
  res.json({ok:true});
});
router.get('/admin/student-archive',requireAuth,requireRole(ROLES.SUPER_ADMIN,ROLES.LEITUNG),(req,res)=>{
 const allowed=new Map(visibleClasses(req.user).filter(c=>canManageClass(req.user,c.id)).map(c=>[c.id,c.name]));
 const pupils=db.all('users').filter(s=>STUDENT_ROLES.includes(s.role)&&s.status!=='pending'&&!cannotAssess(req.user,s.id)&&(!req.user.isDemo||s.isDemo));
 if(!req.query.id)return res.json({people:pupils.map(({id,name,studentNumber})=>({id,name,studentNumber})).sort((a,b)=>a.name.localeCompare(b.name,'de'))});
 const pupil=pupils.find(p=>p.id===req.query.id);
 if(!pupil)return res.sendStatus(404);
 const years=new Map(), dates=new Map(db.all('sessions').map(s=>[s.id,s.date]));
 function row(id,date){
   if(!date||!allowed.has(id))return;
   const start=Number(date.slice(0,4))-(date.slice(5,7)<'09'?1:0);
   if(!Number.isInteger(start))return;
   const key=start+'-'+id;
   if(!years.has(key))years.set(key,{start,name:allowed.get(id),present:0,late:0,minutes:0,excused:0,unexcused:0,reports:[],exams:[]});
   return years.get(key);
 }
 for(const a of db.all('attendance'))if(a.studentId===pupil.id){
   const r=row(a.classId,dates.get(a.sessionId));
   if(!r||!['present','late','excused','unexcused'].includes(a.status))continue;
   r[a.status]++; if(a.status==='late')r.minutes+=a.minutesLate||0;
 }
 for(const a of db.all('exam_attempts'))if(a.studentId===pupil.id&&a.status==='released'&&Number.isFinite(a.percent))row(a.classId,a.releasedAt)?.exams.push(a.percent);
 for(const a of db.all('student_reports'))if(a.studentId===pupil.id&&a.status==='released'){
   const period=byId('report_periods',a.periodId);
   row(a.classId,period?.startsOn||a.releasedAt||a.createdAt)?.reports.push({name:a.periodName||period?.name,grades:(a.grades||[]).filter(g=>g.grade!=null).map(g=>({subject:a.subjects?.find(s=>s.id===g.subject)?.name||g.subject,grade:g.grade}))});
 }
 res.json({years:[...years.values()].sort((a,b)=>b.start-a.start)});
});
router.get('/admin/pending-registrations', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  let list = db.all('users').filter((u) => u.status === 'pending');
  if (req.user.isDemo) list = list.filter((u) => u.isDemo);
  const places=visibleClasses(req.user).filter(c=>c.active!==false&&!isExtraClass(c.id)).map(c=>({id:c.id,name:c.name,free:c.capacity?Math.max(0,c.capacity-targetStudentsOfClass(c.id).length):null}));
  res.json({ places,users: list.map(u=>({...publicUser(u),waiting:u.waiting})), needsApproval: needsApproval(req.user) });
});

// Offene Registrierung freischalten: als Schüler einer Klasse (Standard) oder
// direkt mit einer anderen Rolle (Lehrkraft, Leitung, ...).
function activatePending(target, role, classIds, by = null) {
  delete target.waiting;
  target.role = role;
  target.status = 'active';
  if (STUDENT_ROLES.includes(role)) {
    // Stammklasse mit Eintrag im Klassenverlauf („Einstieg“, mit Datum).
    target.classIds = classIds.filter(isExtraClass);
    const home = classIds.find((c) => !isExtraClass(c));
    if (home) setHomeClass(target, home, { by, reason: 'joined' });
    else target.classIds = classIds;
  } else {
    target.classIds = classIds;
  }
  const names = classIds.map((id) => findClass(id)?.name).filter(Boolean);
  const body = STUDENT_ROLES.includes(role)
    ? `Du bist jetzt Klasse „${names[0]}" zugeteilt.`
    : `Dein Konto ist freigeschaltet: ${ROLE_LABELS[role] || role}${names.length ? ` (${names.join(', ')})` : ''}.`;
  notify(target.id, { type: 'approval', level: 'info', title: 'Willkommen!', body, deepLink: '/dashboard' });
}

const pendingPlacement=id=>db.all('change_requests').some(c=>c.type==='assign_class' && c.status===CR_STATUS_OPEN && c.payload.userId===id);
router.post('/admin/pending-registrations/:id/assign', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const target = findUserById(req.params.id);
  if (!target || target.status !== 'pending') return res.status(404).json({ error: 'Registrierung nicht gefunden' });
  const role = req.body?.role || ROLES.SCHUELER;
  if (!ALL_ROLES.includes(role)) return res.status(400).json({ error: 'Unbekannte Rolle' });
  if (!canGrantRole(req.user, role)) return res.status(403).json({ error: 'Die DBZ-Leitung kann höchstens die Rolle „DBZ-Leitung" vergeben' });
  let classIds = Array.isArray(req.body?.classIds) ? req.body.classIds : (req.body?.classId ? [req.body.classId] : []);
  classIds = [...new Set(classIds.map(String))];
  if (classIds.some((id) => !findClass(id))) return res.status(400).json({ error: 'Klasse nicht gefunden' });
  if (STUDENT_ROLES.includes(role)) {
    if (classIds.length !== 1) return res.status(400).json({ error: 'Bitte genau eine Klasse auswählen' });
  } else if (!TEACHING_ROLES.includes(role)) {
    classIds = []; // Leitung/Admin/Eltern: keine Klassen
  }
  if (STUDENT_ROLES.includes(role) && isExtraClass(classIds[0])) return res.status(400).json({error:'Bitte eine Stammklasse wählen.'});
  if (pendingPlacement(target.id)) return res.status(409).json({error:'Die Zuweisung wartet bereits auf Freigabe.'});
  if(STUDENT_ROLES.includes(role)&&!availableSeat(findClass(classIds[0])))return res.status(409).json({error:'Keine freien Plätze. Bitte die Warteliste nutzen.'});
  const label = ROLE_LABELS[role] || role;
  const klassNames = classIds.map((id) => findClass(id).name).join(', ');

  if (needsApproval(req.user)) {
    const cr = submitChangeRequest(req.user, 'assign_class', `Freischalten: ${target.name} → ${label}${klassNames ? ` (${klassNames})` : ''}`, { userId: target.id, classId: classIds[0] || null, classIds, role });
    return res.json({ pending: true, changeRequest: crView(cr) });
  }

  activatePending(target, role, classIds, req.user.id);
  db.commit();
  audit(req.user.id, 'user.assign_class', 'user', target.id, null, { classIds, role });
  informAdmins(req.user, `Freischalten: ${target.name} → ${label}${klassNames ? ` (${klassNames})` : ''}`);
  res.json({ ok: true });
});

// Klassenlehrkraft: offene Schüler-Anmeldungen (allgemeiner Link) sehen und in die
// eigene Klasse aufnehmen -- z. B. nach dem Probeunterricht. Nur Name und Datum
// (keine Adresse/Telefonnummer); Ablehnen und andere Rollen bleiben bei Leitung/Admin.
router.get('/classes/pending-students', requireAuth, requireRole(ROLES.KLASSENLEHRER, ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const list = db.all('users').filter((u) => u.status === 'pending' && STUDENT_ROLES.includes(u.role) && (!u.waiting||canManageClass(req.user,u.waiting.classId)) && Boolean(u.isDemo) === Boolean(req.user.isDemo));
  res.json({ students: list.map((u) => ({ id: u.id, name: u.name, createdAt: u.createdAt || null })) });
});
router.post('/classes/:id/take-pending/:userId', requireAuth, requireRole(ROLES.KLASSENLEHRER, ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const klass = findClass(req.params.id);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!isAdmin(req.user) && !canDecideForClass(req.user, klass.id)) return res.status(403).json({ error: 'Nur in die eigene Klasse' });
  if (klass.kind === 'extra') return res.status(400).json({ error: 'Aufnahme in eine Stammklasse – Zusatzkurse werden danach im Kurs belegt' });
  const target = findUserById(req.params.userId);
  if (!target || target.status !== 'pending' || !STUDENT_ROLES.includes(target.role)) return res.status(404).json({ error: 'Anmeldung nicht gefunden' });
  if (Boolean(target.isDemo) !== Boolean(req.user.isDemo)) return res.status(403).json({ error: 'Demo-Konten dürfen nur Demo-Daten bearbeiten, keine echten Konten/Klassen' });
  if (pendingPlacement(target.id)) return res.status(409).json({error:'Die Zuweisung wartet bereits auf Freigabe.'});
  if(!availableSeat(klass)||target.waiting&&target.waiting.classId!==klass.id)return res.status(409).json({error:'Kein Platz oder andere Wunschklasse.'});
  activatePending(target, ROLES.SCHUELER, [klass.id], req.user.id);
  db.commit();
  audit(req.user.id, 'user.assign_class', 'user', target.id, null, { classIds: [klass.id], role: ROLES.SCHUELER });
  if (!isAdmin(req.user)) [...new Set([...superAdminIds(), ...leitungIds()])].forEach((id) => notify(id, {
    type: 'approval', level: 'info', title: 'Neuer Schüler aufgenommen', body: `${req.user.name} hat ${target.name} in „${klass.name}" aufgenommen.`, deepLink: '/admin',
  }));
  res.json({ ok: true });
});

router.post('/admin/pending-registrations/:id/reject', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const arr = db.all('users');
  const idx = arr.findIndex((u) => u.id === req.params.id && u.status === 'pending');
  if (idx === -1) return res.status(404).json({ error: 'Registrierung nicht gefunden' });
  if (pendingPlacement(req.params.id)) return res.status(409).json({error:'Bitte erst den offenen Antrag entscheiden.'});
  const [removed] = arr.splice(idx, 1);
  const hints=db.all('notifications');
  for(let i=hints.length-1;i>=0;i--) if(hints[i].type==='approval'&&hints[i].refId===removed.id)hints.splice(i,1);
  db.commit();
  audit(req.user.id, 'user.reject_registration', 'user', removed.id, { name: removed.name, email: removed.email });
  res.json({ ok: true });
});

// Liste offener/eigener Anträge. System-Admin: alle offenen. Leitung: eigene.
router.get('/admin/change-requests', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  expireRequests();
  let list = db.all('change_requests');
  if (req.user.isDemo) list = list.filter((c) => findUserById(c.requestedBy)?.isDemo);
  // Zu entscheiden (offen, ich darf genehmigen), eigene Anträge, und das zuletzt Entschiedene meiner Arten.
  const recent = Date.now() - 30 * 86400000;
  list = list.filter((c) => c.requestedBy === req.user.id
    || (CR_TYPES[c.type]?.approvers || [ROLES.SUPER_ADMIN]).includes(req.user.role) && (c.status === CR_STATUS_OPEN || new Date(c.decidedAt || c.createdAt).getTime() > recent));
  list = [...list].sort((a, b) => (a.status === CR_STATUS_OPEN) - (b.status === CR_STATUS_OPEN) === 0
    ? (b.createdAt || '').localeCompare(a.createdAt || '') : (a.status === CR_STATUS_OPEN ? -1 : 1)).slice(0, 100);
  res.json({ requests: list.map((c) => crView(c, req.user)) });
});

// Eigene Anträge (z. B. Lehrkraft: „Schüler aus der Klasse nehmen“).
router.get('/change-requests/mine', requireAuth, (req, res) => {
  expireRequests();
  const list = db.all('change_requests').filter((c) => c.requestedBy === req.user.id)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, 50);
  res.json({ requests: list.map((c) => crView(c, req.user)) });
});

// Antrag stellen (Stufe 3): Lehrkraft der Stammklasse, Leitung oder Administrator.
router.post('/change-requests', requireAuth, requireRole(ROLES.KLASSENLEHRER, ROLES.LEITUNG, ROLES.SUPER_ADMIN), (req, res) => {
  const { type, userId, reason } = req.body || {};
  if (!['remove_student', 'deactivate_user'].includes(type)) return res.status(400).json({ error: 'Unbekannte Antragsart' });
  const target = findUserById(String(userId || ''));
  if (!target || !STUDENT_ROLES.includes(target.role) || target.status === 'disabled') return res.status(404).json({ error: 'Schüler nicht gefunden' });
  if (req.user.isDemo && !target.isDemo) return res.status(403).json({ error: 'Demo-Konten dürfen nur Demo-Daten bearbeiten, keine echten Konten/Klassen' });
  const home = homeClassId(target);
  const homeRegular = home && !isExtraClass(home) ? home : null;
  if (!isAdmin(req.user) && !(homeRegular && canDecideForClass(req.user, homeRegular)))
    return res.status(403).json({ error: 'Anträge nur für Schüler der eigenen Stammklasse' });
  if (type === 'remove_student' && !homeRegular) return res.status(400).json({ error: 'Schüler hat keine Stammklasse' });
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (why.length < 3 || why.length > 500) return res.status(400).json({ error: 'Bitte kurz begründen' });
  if (db.all('change_requests').some((c) => c.status === CR_STATUS_OPEN && c.type === type && c.payload?.userId === target.id))
    return res.status(409).json({ error: 'Dazu gibt es schon einen offenen Antrag' });
  const cls = findClass(homeRegular)?.name;
  const summary = type === 'remove_student' ? `${target.name} aus „${cls}" nehmen` : `Konto von ${target.name} deaktivieren${cls ? ` („${cls}")` : ''}`;
  const cr = submitChangeRequest(req.user, type, summary, { userId: target.id, classId: homeRegular }, { reason: why });
  res.json({ request: crView(cr, req.user) });
});

router.post('/change-requests/:id/withdraw', requireAuth, (req, res) => {
  const cr = byId('change_requests', req.params.id);
  if (!cr || cr.requestedBy !== req.user.id) return res.status(404).json({ error: 'Antrag nicht gefunden' });
  if (cr.status !== CR_STATUS_OPEN) return res.status(409).json({ error: 'Antrag ist nicht mehr offen' });
  cr.status = 'withdrawn'; cr.decidedAt = new Date().toISOString();
  db.commit();
  audit(req.user.id, 'change_request.withdraw', 'change_request', cr.id);
  res.json({ ok: true, request: crView(cr, req.user) });
});

// Genehmigen: Status, Ablauf, Genehmiger, unveränderter Datenstand und die Rechte
// des Antragstellers werden HIER erneut geprüft; die Ausführung läuft ohne
// Unterbrechung (kein await), daher höchstens einmal.
router.post('/admin/change-requests/:id/approve', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  expireRequests();
  const cr = byId('change_requests', req.params.id);
  if (!cr || cr.status !== CR_STATUS_OPEN) return res.status(409).json({ error: 'Antrag nicht gefunden oder bereits entschieden' });
  if (req.user.isDemo && !findUserById(cr.requestedBy)?.isDemo)
    return res.status(403).json({ error: 'Demo-Konten dürfen nur Demo-Daten bearbeiten, keine echten Konten/Klassen' });
  if (!canDecideRequest(req.user, cr)) return res.status(403).json({ error: 'Diesen Antrag darfst du nicht genehmigen' });
  const now = new Date().toISOString();
  const finish = (status, extra) => {
    Object.assign(cr, { status, decidedBy: req.user.id, decidedByName: req.user.name, decidedAt: now, ...extra });
    db.commit();
    audit(req.user.id, `change_request.${status}`, 'change_request', cr.id, null, extra || null);
  };
  if (cr.fingerprint && crFingerprint(cr.type, cr.payload) !== cr.fingerprint) {
    finish('expired', { error: 'Die betroffenen Daten haben sich seit dem Antrag geändert – bitte neu beantragen.' });
    notify(cr.requestedBy, { type: 'approval', level: 'warn', title: 'Antrag abgelaufen', body: cr.summary, deepLink: '/klassenliste' });
    return res.status(409).json({ error: cr.error, request: crView(cr, req.user) });
  }
  const requester = findUserById(cr.requestedBy);
  if (['remove_student', 'deactivate_user'].includes(cr.type) && requester && !isAdmin(requester)
    && !(cr.payload.classId && canDecideForClass(requester, cr.payload.classId))) {
    finish('expired', { error: 'Die antragstellende Person ist für diese Klasse nicht mehr zuständig.' });
    return res.status(409).json({ error: cr.error, request: crView(cr, req.user) });
  }
  cr.decidedBy = req.user.id; // für den Klassenverlauf (wer hat ausgeführt)
  let resultId;
  try { resultId = applyChangeRequest(cr); } catch (e) {
    finish('failed', { error: e.message });
    return res.status(400).json({ error: e.message, request: crView(cr, req.user) });
  }
  finish(['remove_student', 'deactivate_user'].includes(cr.type) ? 'executed' : 'approved', { result: resultId || null });
  notify(cr.requestedBy, { type: 'approval', level: 'info', title: 'Antrag genehmigt und ausgeführt', body: cr.summary, deepLink: '/klassenliste' });
  res.json({ ok: true, request: crView(cr, req.user) });
});

router.post('/admin/change-requests/:id/reject', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const cr = byId('change_requests', req.params.id);
  if (!cr || cr.status !== CR_STATUS_OPEN) return res.status(409).json({ error: 'Antrag nicht gefunden oder bereits entschieden' });
  if (req.user.isDemo && !findUserById(cr.requestedBy)?.isDemo)
    return res.status(403).json({ error: 'Demo-Konten dürfen nur Demo-Daten bearbeiten, keine echten Konten/Klassen' });
  if (!canDecideRequest(req.user, cr)) return res.status(403).json({ error: 'Diesen Antrag darfst du nicht entscheiden' });
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
  cr.status = 'rejected'; cr.decidedBy = req.user.id; cr.decidedByName = req.user.name; cr.decidedAt = new Date().toISOString();
  if (note) cr.error = note;
  db.commit();
  audit(req.user.id, 'change_request.reject', 'change_request', cr.id);
  notify(cr.requestedBy, { type: 'approval', level: 'warn', title: 'Antrag abgelehnt', body: note ? `${cr.summary} – ${note}` : cr.summary, deepLink: '/klassenliste' });
  res.json({ ok: true });
});

router.get('/admin/users', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  if (!req.user.isDemo) assignMissingStudentNumbers();
  const list = req.user.isDemo ? db.all('users').filter((u) => u.isDemo) : db.all('users');
  res.json({
    users: list.filter(u=>!protectedStudent(req.user,u)).map((u) => {
      const others = (u.linkedAccountIds || []).map(findUserById).filter((x) => x && x.status !== 'disabled');
      const main = u.email ? u : others.find((x) => x.email);
      return {
        ...publicUser(u),
        lastSeenAt: u.lastSeenAt || null,
        personId: personMain(u).id,
        guardianConsentMissing: guardianConsentMissing(u),
        classNames: (u.classIds || []).map((c) => findClass(c)?.name).filter(Boolean),
        otherRoles: others.map((x) => ROLE_LABELS[x.role] || x.role),
        loginEmail: main?.email || null,
      };
    }),
  });
});

// Steckbrief einer Person (Verwaltung): alle Stammdaten an einem Ort.
router.get('/admin/users/:id', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const u = findUserById(req.params.id);
  if (!u || (req.user.isDemo && !u.isDemo)) return res.status(404).json({ error: 'Nutzer nicht gefunden' });
  const others = (u.linkedAccountIds || []).map(findUserById).filter((x) => x && x.status !== 'disabled');
  const main = u.email ? u : others.find((x) => x.email);
  res.json({
    user: {
      ...publicUser(u),
      lastSeenAt: u.lastSeenAt || null,
      classNames: (u.classIds || []).map((c) => findClass(c)?.name).filter(Boolean),
      childNames: (u.childIds || []).map((c) => findUserById(c)?.name).filter(Boolean),
      parentNames: db.all('users').filter((p) => (p.childIds || []).includes(u.id)).map((p) => p.name),
      otherRoles: others.map((x) => ROLE_LABELS[x.role] || x.role),
      loginEmail: main?.email || null,
      canEditRole: canGrantRole(req.user, u.role),
      // Klassenverlauf (nur Schüler): neueste zuerst.
      enrollments: STUDENT_ROLES.includes(u.role)
        ? enrollmentsOf(u).map((e) => ({ id: e.id, className: findClass(e.classId)?.name || 'Gelöschte Klasse', from: e.from, to: e.to, reason: e.reason, byName: e.by ? findUserById(e.by)?.name || null : null })).reverse()
        : [],
    },
  });
});

// Eine Klasse pro Import. Kein gemeinsames Passwort, kein automatischer
// Versand. Erst nach individueller Passwortvergabe ist eine Anmeldung möglich.
router.post('/admin/student-import', requireAuth, requireRole(ROLES.SUPER_ADMIN), (req, res) => {
  const { rows, classId } = req.body || {};
  if (!findClass(classId) || isExtraClass(classId)) return res.status(400).json({ error: 'Bitte eine Stammklasse wählen.' });
  if (!Array.isArray(rows) || !rows.length || rows.length > 100)
    return res.status(400).json({ error: 'Bitte 1 bis 100 Schüler auswählen.' });
  const existing = new Set(db.all('users').map(u => u.email?.trim().toLowerCase()));
  const users = [];
  for (const row of rows) {
    const name = typeof row?.name === 'string' ? row.name.trim() : '';
    const email = typeof row?.email === 'string' ? row.email.trim().toLowerCase() : '';
    if (!name || name.length > 120 || /^[=+@-]|[\r\n]/.test(name) || email.length > 254 || !/^[^\s@=+-][^\s@]*@[^\s@]+\.[^\s@]+$/.test(email))
      return res.status(400).json({ error: 'Name oder E-Mail in Zeile ' + (users.length + 2) + ' prüfen.' });
    if (existing.has(email) || DEMO_ACCOUNT_EMAILS.has(email))
      return res.status(409).json({ error: 'E-Mail in Zeile ' + (users.length + 2) + ' ist bereits vergeben. Kein Konto angelegt.' });
    existing.add(email);
    users.push({ id: newId('user'), name, email, passwordHash: null, role: ROLES.SCHUELER,
      classIds: [classId], childIds: [], status: 'active', isDemo: Boolean(req.user.isDemo), createdAt: new Date().toISOString() });
  }
  db.all('users').push(...users);
  db.commit();
  audit(req.user.id, 'user.import', 'class', classId, null, { count: users.length });
  res.json({ count: users.length });
});

router.post('/admin/users', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), async (req, res) => {
  const { name, email, password, role, classIds, childIds } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, E-Mail, Passwort erforderlich' });
  if (password.length < MIN_PASSWORD) return res.status(400).json({ error: `Das Passwort muss mindestens ${MIN_PASSWORD} Zeichen lang sein` });
  const validUntil = parseValidUntil(req.body?.validUntil) ?? (role === ROLES.VERTRETUNG ? todayIso() : null);
  if (validUntil === false) return res.status(400).json({ error: 'Ungültiges Enddatum' });
  if (!ALL_ROLES.includes(role)) return res.status(400).json({ error: 'Ungültige Rolle' });
  if (role === ROLES.SUPER_ADMIN && req.user.role !== ROLES.SUPER_ADMIN)
    return res.status(403).json({ error: 'Nur der System-Administrator kann diese Rolle vergeben' });
  if (findUserByEmail(email)) return res.status(409).json({ error: 'E-Mail bereits vergeben' });
  const passwordHash = await hashPassword(password);
  if (findUserByEmail(email) || db.all('change_requests').some(r=>r.status===CR_STATUS_OPEN && r.payload?.email?.toLowerCase()===email.trim().toLowerCase())) return res.status(409).json({error:'Konto oder Antrag bereits vorhanden.'});
  const payload = { name: name.trim(), email: email.trim(), passwordHash, role, classIds: classIds || [], childIds: childIds || [], ...(role === ROLES.VERTRETUNG && validUntil ? { validUntil } : {}) };

  // Leitung: erst nach Bestätigung durch den System-Administrator wirksam.
  if (needsApproval(req.user)) {
    const cr = submitChangeRequest(req.user, 'create_user', `Neues Konto: ${payload.name} (${ROLE_LABELS[role] || role})`, payload);
    return res.json({ pending: true, changeRequest: crView(cr) });
  }

  const user = {
    id: newId('user'), name: payload.name, email: payload.email, passwordHash,
    role, classIds: payload.classIds, childIds: payload.childIds,
    ...(payload.validUntil ? { validUntil: payload.validUntil } : {}),
    status: 'active', isDemo: Boolean(req.user.isDemo), createdAt: new Date().toISOString(),
  };
  db.insert('users', user);
  audit(req.user.id, 'user.create', 'user', user.id, null, { role });
  informAdmins(req.user, `Neues Konto: ${payload.name} (${ROLE_LABELS[role] || role})`);
  res.json({ user: publicUser(user) });
});

/** Enddatum prüfen: gültiges JJJJ-MM-TT -> Text, leer/null -> null, sonst false. */
function parseValidUntil(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(`${v}T00:00:00Z`).getTime()) || new Date(v).toISOString().slice(0, 10) !== v) return false;
  return v;
}

// Nutzer nachträglich verwalten: Name, Rolle, Klassen, Eltern-Kind, Status.
/** Klassenwechsel mitteilen: Schüler, Eltern und die Lehrkräfte der alten und neuen Klasse. */
function announceMove(u, moved) {
  if (!moved || !moved.to) return;
  const name = findClass(moved.to)?.name || 'neue Klasse';
  const who = [u.id, ...db.all('users').filter((p) => (p.childIds || []).includes(u.id)).map((p) => p.id)];
  who.forEach((id) => notify(id, { type: 'class_assigned', level: 'info', title: 'Klassenwechsel', body: id === u.id ? `Du bist jetzt in „${name}".` : `${u.name} ist jetzt in „${name}".`, deepLink: '/dashboard' }));
  db.all('users').filter((t) => t.role === ROLES.KLASSENLEHRER && t.status === 'active' && [moved.from, moved.to].some((c) => c && (t.classIds || []).includes(c)))
    .forEach((t) => notify(t.id, { type: 'class_assigned', level: 'info', title: 'Klassenwechsel', body: `${u.name}: ${findClass(moved.from)?.name || 'ohne Klasse'} → ${name}`, deepLink: '/klassenliste' }));
}

// Mehrere Schüler auf einmal in eine Stammklasse versetzen (Schuljahresbeginn,
// Halbjahr). Nur Leitung/Administrator; jeder Wechsel steht im Klassenverlauf.
router.post('/admin/users/bulk-class', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const { ids, classId, reason } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) return res.status(400).json({ error: 'Keine Nutzer ausgewählt' });
  const cls = typeof classId === 'string' ? findClass(classId) : null;
  if (!cls) return res.status(400).json({ error: 'Klasse nicht gefunden' });
  if (cls.kind === 'extra') return res.status(400).json({ error: 'Zusatzkurse werden in der Klasse selbst belegt – hier geht es um die Stammklasse' });
  if (reason !== undefined && !ENROLL_REASONS.includes(reason)) return res.status(400).json({ error: 'Ungültiger Grund für den Klassenwechsel' });
  const results = [...new Set(ids.map(String))].map((id) => {
    const u = findUserById(id);
    if (!u) return { id, ok: false, error: 'Nicht gefunden' };
    if (req.user.isDemo && !u.isDemo) return { id, ok: false, error: 'Demo-Konten dürfen nur Demo-Daten bearbeiten, keine echten Konten/Klassen' };
    if (!STUDENT_ROLES.includes(u.role)) return { id, ok: false, error: 'Kein Schüler' };
    const had = homeClassId(u);
    const hadClass = Boolean(had) && !isExtraClass(had);
    const moved = setHomeClass(u, cls.id, { by: req.user.id, reason: reason || (hadClass ? 'transfer' : 'joined') });
    if (!moved) return { id, ok: true, unchanged: true };
    announceMove(u, moved);
    audit(req.user.id, 'user.class_move', 'user', u.id, { classId: moved.from }, { classId: moved.to, reason: reason || null });
    return { id, ok: true };
  });
  db.commit();
  res.json({ results });
});

// Schuljahreswechsel: alle Stammklassen auf einmal versetzen (z. B. Klasse 1 ->
// Klasse 2, Abschlussklasse -> Austritt). Wer in welcher Klasse ist, wird VOR
// dem ersten Wechsel festgehalten -- „1 -> 2“ und „2 -> 3“ verschieben also
// niemanden doppelt. Jeder Wechsel steht mit Grund im Klassenverlauf;
// einzelne Ausnahmen danach über „Versetzen“ in der Nutzerliste.
router.get('/admin/school-year/archive',requireAuth,requireRole(ROLES.SUPER_ADMIN,ROLES.LEITUNG),(req,res)=>{
  const allowed=new Set(visibleClasses(req.user).filter(c=>canManageClass(req.user,c.id)).map(c=>c.id));
  res.json({archives:db.all('school_archives').map(a=>({...a,classes:a.classes.filter(c=>allowed.has(c.id))})).filter(a=>a.classes.length).reverse()});
});
router.post('/admin/school-year/advance', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), async (req, res) => {
  if (req.user.isDemo) return res.status(403).json({ error: 'Im Demo-Modus nicht möglich' });
  const moves = Array.isArray(req.body?.moves) ? req.body.moves : null;
  if (!moves || !moves.length || moves.length > 100) return res.status(400).json({ error: 'Keine Zuordnung angegeben' });
  const seen = new Set();
  for (const m of moves) {
    const from = findClass(String(m?.from || ''));
    if (!from || from.kind === 'extra') return res.status(400).json({ error: 'Ausgangsklasse nicht gefunden (nur Stammklassen)' });
    if(!canManageClass(req.user,from.id))return res.status(403).json(independent);
    if (seen.has(from.id)) return res.status(400).json({ error: `„${from.name}" ist doppelt angegeben` });
    seen.add(from.id);
    if (m.to !== 'stay' && m.to !== 'left') {
      const to = findClass(String(m.to || ''));
      if (!to || to.kind === 'extra') return res.status(400).json({ error: `Zielklasse für „${from.name}" nicht gefunden (nur Stammklassen)` });
      if(!canManageClass(req.user,to.id))return res.status(403).json(independent);
      if (to.id === from.id) return res.status(400).json({ error: `„${from.name}" bleibt – dafür „bleibt“ wählen` });
    }
  }
  // Schnappschuss vor jeder Änderung.
  const students = db.all('users').filter((u) => STUDENT_ROLES.includes(u.role) && u.status !== 'disabled');
  const plan = moves.map((m) => {
    const from = findClass(m.from);
    const members = students.filter((u) => homeClassId(u) === from.id);
    const to = m.to === 'stay' || m.to === 'left' ? null : findClass(m.to);
    return { from, to, action: m.to === 'stay' ? 'stay' : m.to === 'left' ? 'left' : 'move', members };
  });
  const view = plan.map((p) => ({
    from: p.from.id, fromName: p.from.name, action: p.action, to: p.to?.id || null, toName: p.to?.name || null,
    count: p.members.length, names: p.members.map((u) => u.name).sort((a, b) => a.localeCompare(b, 'de')),
  }));
  const snapshot=()=>JSON.stringify({
    moves,classes:db.all('classes').filter(c=>moves.some(m=>[m.from,m.to].includes(c.id))).map(c=>[c.id,c.name,c.capacity,c.active,c.kind]),
    members:db.all('users').filter(u=>STUDENT_ROLES.includes(u.role)&&u.status!=='disabled'&&moves.some(m=>[m.from,m.to].includes(homeClassId(u)))).map(u=>[u.id,u.name,homeClassId(u),adminOnlyTarget(req.user,u)])
  });
  if(plan.some(p=>p.action!=='stay'&&p.members.some(u=>adminOnlyTarget(req.user,u))))return res.status(403).json(independent);
  const stamp=crypto.createHash('sha256').update(snapshot()).digest('hex');
  const warnings=[];
  for(const id of new Set(plan.filter(p=>p.to).map(p=>p.to.id))){
    const c=findClass(id);
    if(c.active===false)return res.status(400).json({error:'Zielklasse ist inaktiv.'});
    const stays=plan.some(p=>p.from.id===id&&p.action!=='stay')?0:students.filter(u=>homeClassId(u)===id).length;
    const size=stays+plan.filter(p=>p.to?.id===id).reduce((n,p)=>n+p.members.length,0);
    if(c.capacity&&size>c.capacity)warnings.push(c.name+' · '+size+' Schüler bei '+c.capacity+' Plätzen');
  }
  if (req.body?.dryRun !== false) return res.json({ dryRun: true, moves: view,stamp,warnings });
  const changed=()=>res.status(409).json({error:'Die Klassenbelegung hat sich geändert. Bitte Vorschau neu erstellen.'});
  if(req.body.stamp!==stamp)return changed();

  if (!(await safeguard('schuljahreswechsel'))) return res.status(503).json({ error: BACKUP_FAILED });
  if(crypto.createHash('sha256').update(snapshot()).digest('hex')!==stamp)return changed();
  const archive={id:newId('archive'),year:schoolYearLabel(),date:todayKey(),classes:plan.map(p=>{
    const totals={sessions:0,present:0,late:0,excused:0,unexcused:0,totalMinutesLate:0};
    for(const member of p.members){
      const stats=attendanceStats(member.id,yearWin(),{classId:p.from.id});
      for(const key in totals)totals[key]+=stats[key]||0;
    }
    return {id:p.from.id,name:p.from.name,count:p.members.length,destination:p.to?.name|| (p.action==='left'?'Abschluss':'Verbleib'),...totals};
  })};
  let moved = 0; let left = 0;
  for (const p of plan) {
    if (p.action === 'stay') continue;
    for (const u of p.members) {
      const r = setHomeClass(u, p.action === 'left' ? null : p.to.id, { by: req.user.id, reason: p.action === 'left' ? 'left' : 'promotion' });
      if (!r) continue;
      if (p.action === 'left') left++; else { moved++; announceMove(u, r); }
    }
  }
  if(moved||left)db.all('school_archives').push(archive);
  db.commit();
  audit(req.user.id, 'school_year.advance', 'organization', org()?.id, null, { moves: view.map(({ names, ...v }) => v), moved, left });
  res.json({ ok: true, moved, left, moves: view });
});

router.patch('/admin/users/:id', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const u = findUserById(req.params.id);
  if (!u) return res.status(404).json({ error: 'Nutzer nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, u)) return;
  // Nur der System-Administrator darf Super-Admins bearbeiten.
  if (u.role === ROLES.SUPER_ADMIN && req.user.role !== ROLES.SUPER_ADMIN)
    return res.status(403).json({ error: 'Nur der System-Administrator darf diese Rolle bearbeiten' });

  const { name, role, classIds, childIds, status } = req.body || {};
  if(req.body.expectedClassIds && JSON.stringify(req.body.expectedClassIds)!==JSON.stringify(u.classIds || [])) return res.status(409).json({error:'Zuordnung inzwischen geändert. Bitte neu laden.'});
  const before = { role: u.role, status: u.status, classIds: u.classIds, childIds: u.childIds };

  if (name && name.trim()) {
    u.name = name.trim();
    personAccounts(u).forEach((a) => { if (!a.email) a.name = u.name; });
  }

  if (role && role !== u.role) {
    if (!ALL_ROLES.includes(role)) return res.status(400).json({ error: 'Ungültige Rolle' });
    if ((role === ROLES.SUPER_ADMIN || u.role === ROLES.SUPER_ADMIN) && req.user.role !== ROLES.SUPER_ADMIN)
      return res.status(403).json({ error: 'Nur der System-Administrator darf diese Rolle vergeben/entziehen' });
    if (u.role === ROLES.SUPER_ADMIN) {
      const admins = db.all('users').filter((x) => x.role === ROLES.SUPER_ADMIN);
      if (admins.length <= 1) return res.status(400).json({ error: 'Der letzte System-Administrator kann nicht geändert werden' });
    }
    u.role = role;
  }

  // Neue Vertretungen laufen ohne explizites Datum am Ende des Schultags aus.
  if (role === ROLES.VERTRETUNG && before.role !== role) u.validUntil = todayIso();
  if (req.body?.validUntil !== undefined) {
    const until = parseValidUntil(req.body.validUntil);
    if (until === false) return res.status(400).json({ error: 'Ungültiges Enddatum' });
    if (u.role === ROLES.VERTRETUNG) u.validUntil = until || todayIso();
  }
  if (u.role !== ROLES.VERTRETUNG) delete u.validUntil;
  if (Array.isArray(classIds)) {
    const valid = [...new Set(classIds.filter((c) => findClass(c)))];
    if (STUDENT_ROLES.includes(u.role)) {
      // Schüler: höchstens eine Stammklasse; bestehende Zusatzkurse bleiben erhalten.
      const regular = valid.filter((c) => !isExtraClass(c));
      if (regular.length > 1) return res.status(400).json({ error: 'Ein Schüler kann nur eine Stammklasse haben' });
      const reason = req.body?.classChangeReason;
      if (reason !== undefined && !ENROLL_REASONS.includes(reason)) return res.status(400).json({ error: 'Ungültiger Grund für den Klassenwechsel' });
      const hadClass = Boolean(homeClassId(u)) && !isExtraClass(homeClassId(u));
      const moved = setHomeClass(u, regular[0] || null, { by: req.user.id, reason: reason || (hadClass ? 'transfer' : 'joined') });
      const extras = [...new Set([...(u.classIds || []).filter(isExtraClass), ...valid.filter(isExtraClass)])];
      u.classIds = [...(u.classIds || []).filter((c) => !isExtraClass(c)), ...extras];
      announceMove(u, moved);
    } else {
      u.classIds = valid;
    }
  }
  if (Array.isArray(childIds))
    u.childIds = childIds.filter((id) => STUDENT_ROLES.includes(findUserById(id)?.role));
  // Einwilligung der Erziehungsberechtigten nachtragen (z. B. Formular liegt vor) oder zurücknehmen.
  if (req.body?.guardianConsent === true && !u.guardianConsentAt) {
    u.guardianConsentAt = new Date().toISOString(); u.guardianConsentVia = 'recorded'; u.guardianConsentRecordedBy = req.user.id;
  } else if (req.body?.guardianConsent === false) {
    delete u.guardianConsentAt; delete u.guardianConsentVia; delete u.guardianConsentRecordedBy; delete u.guardianConsentBy;
  }

  if (status === 'active' || status === 'disabled') {
    if (status === 'disabled' && u.id === req.user.id)
      return res.status(400).json({ error: 'Das eigene Konto kann nicht deaktiviert werden' });
    u.status = status;
  }

  db.commit();
  audit(req.user.id, 'user.update', 'user', u.id, before, { role: u.role, status: u.status });
  res.json({ user: publicUser(u) });
});

// Entfernt einen Nutzer-Datensatz vollständig (inkl. Passwort-Hash,
// Kontaktdaten) und räumt Verknüpfungen zu anderen Konten (z. B. Eltern-Kind)
// auf, damit keine toten Referenzen bleiben. Historische Einträge (Anwesenheit,
// Abgaben, Audit-Log) bleiben bestehen und zeigen den Namen weiterhin an.
// Ruft db.commit() NICHT selbst auf – das übernimmt der Aufrufer (auch bei
// mehreren Löschungen in Folge reicht ein Commit am Ende).
function hardDeleteUser(u) {
  const removed=new Set([u.id,...roleAccountsOf(u).map(a=>a.id)]);
  const talks=db.all('learning_meetings');
  for(let i=talks.length-1;i>=0;i--)if(removed.has(talks[i].studentId)||removed.has(talks[i].author))talks.splice(i,1);
  const slots=db.all('school_plan');
  for(const x of [...slots]){
    if(removed.has(x.invited)||removed.has(x.requester)){delete x.invited;delete x.requester;x.version++;}
    if(removed.has(x.absentId))delete x.absentId;
    if(removed.has(x.handoverAuthor)){delete x.handover;delete x.handoverAuthor;x.version++;}
    if(removed.has(x.teacher)){
      if(x.kind==='lesson' && x.date<todayKey()){x.teacher=null;x.version++;}
      else slots.splice(slots.indexOf(x),1);
    }
    else if(removed.has(x.parent)||removed.has(x.child)){delete x.parent;delete x.child;x.version++;}
  }
  const plans=db.all('learning_goals');
  for(let i=plans.length-1;i>=0;i--)if(removed.has(plans[i].studentId))plans.splice(i,1);
  for(const game of db.all('quiz_games')){
    if(game.roster)game.roster=game.roster.filter(id=>!removed.has(id));
    game.players=game.players.filter(p=>!removed.has(p.id));
    if(removed.has(game.owner))game.owner=null;
  }
  for(const week of db.all('class_weeks')){week.rows=week.rows.filter(r=>!removed.has(r.id));week.team=week.team?.filter(t=>!removed.has(t.id));}
  for(const lesson of db.all('sessions'))if(lesson.expectedIds)lesson.expectedIds=lesson.expectedIds.filter(id=>!removed.has(id));
  const arr = db.all('users');
  const idx = arr.findIndex((x) => x.id === u.id);
  arr.splice(idx, 1);
  // Rollenkonten (ohne eigene Anmeldung) gehören zur Person und gehen mit.
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i].roleOf === u.id && !arr[i].email) arr.splice(i, 1);
  arr.forEach((x) => {
    if (x.childIds?.includes(u.id)) x.childIds = x.childIds.filter((id) => id !== u.id);
    if (x.linkedAccountIds?.includes(u.id)) x.linkedAccountIds = x.linkedAccountIds.filter((id) => id !== u.id);
  });
}

// Der letzte verbleibende System-Administrator darf nie gelöscht werden –
// sonst hat niemand mehr Zugriff auf die Verwaltung.
const isLastSuperAdmin = (u) => u.role === ROLES.SUPER_ADMIN && db.all('users').filter((x) => x.role === ROLES.SUPER_ADMIN).length <= 1;
// Rollenkonten ohne eigene Anmeldung werden mit dem Anmelde-Konto gelöscht --
// die Schutzregeln (eigenes Konto, letzter Administrator) gelten auch für sie.
const roleAccountsOf = (u) => db.all('users').filter((x) => x.roleOf === u.id && !x.email);
function deleteBlocker(actor, u) {
  const all = [u, ...roleAccountsOf(u)];
  if (all.some((x) => x.id === actor.id)) return 'Eigenes Konto kann nicht gelöscht werden';
  const admins = db.all('users').filter((x) => x.role === ROLES.SUPER_ADMIN);
  if (admins.length && admins.every((x) => all.includes(x))) return 'Letzter System-Administrator kann nicht gelöscht werden';
  return null;
}

// Endgültiges Löschen (nicht nur deaktivieren) – z. B. wenn ein Schüler sich
// komplett abmeldet. Zweistufig als Sicherheitsnetz: das Konto muss zuerst
// deaktiviert sein, bevor es unwiderruflich gelöscht werden kann.
router.delete('/admin/users/:id', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const u = findUserById(req.params.id);
  if (!u) return res.status(404).json({ error: 'Nutzer nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, u)) return;
  if (u.id === req.user.id) return res.status(400).json({ error: 'Das eigene Konto kann nicht gelöscht werden' });
  if (u.status !== 'disabled')
    return res.status(400).json({ error: 'Konto muss zuerst deaktiviert werden, bevor es gelöscht werden kann' });
  if (isLastSuperAdmin(u))
    return res.status(400).json({ error: 'Der letzte System-Administrator kann nicht gelöscht werden' });
  const blocked = deleteBlocker(req.user, u);
  if (blocked) return res.status(400).json({ error: blocked });

  hardDeleteUser(u);
  db.commit();
  audit(req.user.id, 'user.delete', 'user', u.id, { name: u.name, email: u.email, role: u.role }, null);
  res.json({ ok: true });
});

// Sammel-Löschung mehrerer Konten in einem Rutsch (z. B. um Test-/Demo-Konten
// aufzuräumen). Im Gegensatz zur Einzel-Löschung ist die vorherige
// Deaktivierung hier keine Voraussetzung – ausgewählte Konten werden direkt
// und vollständig entfernt. Jeder Eintrag durchläuft weiterhin die
// Schutzregeln (eigenes Konto, letzter System-Administrator); fehlgeschlagene
// Einträge werden einzeln zurückgemeldet, ohne die restliche Löschung zu stoppen.
router.post('/admin/users/bulk-delete', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), async (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'Keine Nutzer ausgewählt' });
  if (!(await safeguard('nutzer-loeschen'))) return res.status(503).json({ error: BACKUP_FAILED });

  // Eine Person = mehrere Konten: Rollenkonten verschwinden mit dem Anmelde-Konto.
  const gone = new Set();
  const results = ids.map((id) => {
    const u = findUserById(id);
    if (!u && gone.has(id)) return { id, ok: true };
    if (!u) return { id, ok: false, error: 'Nicht gefunden' };
    if (req.user.isDemo && !u.isDemo) return { id, ok: false, error: 'Demo-Konten dürfen nur Demo-Daten bearbeiten, keine echten Konten/Klassen' };
    if (u.id === req.user.id) return { id, ok: false, error: 'Eigenes Konto kann nicht gelöscht werden' };
    if (isLastSuperAdmin(u)) return { id, ok: false, error: 'Letzter System-Administrator kann nicht gelöscht werden' };
    // Wie beim Einzel-Löschen: nur, wer vorher deaktiviert wurde (Schutz vor Fehlgriffen).
    // Rollenkonten zählen über ihr Anmelde-Konto (roleOf).
    const login = (!u.email && u.roleOf && findUserById(u.roleOf)) || u;
    if (login.status !== 'disabled') return { id, ok: false, error: 'Erst deaktivieren, dann löschen' };
    const blocked = deleteBlocker(req.user, u);
    if (blocked) return { id, ok: false, error: blocked };

    const before = { name: u.name, email: u.email, role: u.role };
    roleAccountsOf(u).forEach((x) => gone.add(x.id));
    hardDeleteUser(u);
    audit(req.user.id, 'user.delete', 'user', u.id, before, null);
    return { id, ok: true };
  });

  db.commit();
  res.json({ results });
});

router.post('/admin/classes', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const { name, weekday = 6, startTime = '14:00', endTime = '18:00', type, language, kind } = req.body || {};
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)
    return res.status(400).json({ error: 'Ungültiger Wochentag' });
  if (![startTime, endTime].every((v) => typeof v === 'string' && HHMM.test(v)) || startTime >= endTime)
    return res.status(400).json({ error: 'Das Kursende muss nach dem Beginn liegen.' });
  if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Name erforderlich' });
  if (kind !== undefined && !CLASS_KINDS.includes(kind)) return res.status(400).json({ error: 'Ungültige Art der Klasse' });
  if(db.all('classes').some(c=>c.active!==false && c.name.trim().toLowerCase()===name.trim().toLowerCase() && c.weekday===weekday && c.startTime===startTime && c.endTime===endTime)) return res.status(409).json({error:'Diese Klasse gibt es zu dieser Zeit bereits.'});
  const payload = { name: name.trim(), kind: kind === 'extra' ? 'extra' : 'regular', type: type || 'presence', language: language || 'de', weekday, startTime, endTime };

  // Leitung: erst nach Bestätigung durch den System-Administrator wirksam.
  if (needsApproval(req.user)) {
    const cr = submitChangeRequest(req.user, 'create_class', `Neue Klasse: ${payload.name}`, payload);
    return res.json({ pending: true, changeRequest: crView(cr) });
  }

  const klass = { id: newId('class'), organizationId: org().id, ...payload, active: true, isDemo: Boolean(req.user.isDemo), createdAt: new Date().toISOString() };
  db.insert('classes', klass);
  audit(req.user.id, 'class.create', 'class', klass.id);
  informAdmins(req.user, `Neue Klasse: ${payload.name}`);
  res.json({ class: klass });
});

// Art einer Klasse ändern (Stammklasse <-> Zusatzkurs) und umbenennen.
// Eine Stammklasse mit Schülern kann nicht zum Zusatzkurs werden -- die
// Schüler hätten sonst keine Stammklasse mehr.
router.patch('/admin/classes/:id', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const c = findClass(req.params.id);
  if (!c) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, c)) return;
  const { name, kind } = req.body || {};
  const before = { name: c.name, kind: c.kind || 'regular' };
  if (name !== undefined) {
    if (!String(name).trim()) return res.status(400).json({ error: 'Name erforderlich' });
    c.name = String(name).trim();
  }
  if (kind !== undefined && kind !== (c.kind || 'regular')) {
    if (!CLASS_KINDS.includes(kind)) return res.status(400).json({ error: 'Ungültige Art der Klasse' });
    const members = db.all('users').filter((u) => STUDENT_ROLES.includes(u.role) && (u.classIds || []).includes(c.id));
    if (kind === 'extra') {
      const stranded = members.filter((u) => !(u.classIds || []).some((id) => id !== c.id && !isExtraClass(id)));
      if (stranded.length) { c.name = before.name; return res.status(400).json({ error: `${stranded.length} Schüler hätten dann keine Stammklasse mehr. Bitte zuerst einer Stammklasse zuordnen.` }); }
    } else {
      const doubled = members.filter((u) => (u.classIds || []).some((id) => id !== c.id && !isExtraClass(id)));
      if (doubled.length) { c.name = before.name; return res.status(400).json({ error: `${doubled.length} Teilnehmer haben schon eine Stammklasse. Ein Schüler kann nur eine Stammklasse haben.` }); }
    }
    c.kind = kind;
  }
  db.commit();
  audit(req.user.id, 'class.update', 'class', c.id, before, { name: c.name, kind: c.kind || 'regular' });
  res.json({ class: classView(c, req.user) });
});

// Teilnehmer eines ZUSATZKURSES: aufnehmen und austragen. Die Stammklasse
// bleibt davon unberührt. Erlaubt für Leitung/Admin und die Lehrkraft des Kurses.
router.get('/classes/:id/members', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const c = findClass(req.params.id);
  if (!c) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, c.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const students = db.all('users').filter((u) => STUDENT_ROLES.includes(u.role) && u.status === 'active' && (!req.user.isDemo || u.isDemo));
  const mini = (u) => ({
    id: u.id, name: u.name, className: findClass(homeClassId(u))?.name || null,
    conflicts: (u.classIds || []).map(findClass).filter((other) =>
      other && other.id !== c.id && other.active !== false && other.weekday === c.weekday &&
      c.startTime < other.endTime && c.endTime > other.startTime)
      .map((other) => canManageClass(req.user, other.id)
        ? `${other.name} (${other.startTime}–${other.endTime})` : 'Weiterer Unterricht'),
  });
  const byName = (a, b) => a.name.localeCompare(b.name, 'de');
  res.json({
    kind: c.kind === 'extra' ? 'extra' : 'regular',
    members: students.filter((u) => (u.classIds || []).includes(c.id)).map(mini).sort(byName),
    available: c.kind === 'extra' ? students.filter((u) => !(u.classIds || []).includes(c.id)).map(mini).sort(byName) : [],
  });
});
router.post('/classes/:id/members', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const c = findClass(req.params.id);
  if (!c) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, c.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  if (c.kind !== 'extra') return res.status(400).json({ error: 'Nur bei Zusatzkursen. Die Stammklasse wird in der Verwaltung bei der Person geändert.' });
  const u = findUserById(req.body?.studentId);
  if (!u || !STUDENT_ROLES.includes(u.role)) return res.status(404).json({ error: 'Schüler nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, u)) return;
  if ((u.classIds || []).includes(c.id)) return res.status(400).json({ error: 'Nimmt schon teil' });
  u.classIds = [...(u.classIds || []), c.id]; // hinten anhängen: die Stammklasse bleibt vorn
  db.commit();
  audit(req.user.id, 'class.member.add', 'class', c.id, null, { studentId: u.id });
  notify(u.id, { type: 'class_assigned', level: 'info', title: 'Zusatzkurs', body: `Du nimmst jetzt am Kurs „${c.name}" teil.`, deepLink: '/dashboard' });
  res.json({ ok: true });
});

// --- Lehrkräfte einer Klasse zuordnen (z. B. Vertretung) --------------------
// Admin/Leitung gibt einer Lehrkraft Zugang zu einer Klasse und nimmt ihn wieder
// weg. So kann eine Vertretung „in eine Klasse rein und wieder raus".
const TEACHER_ASSIGN_ROLES = [ROLES.KLASSENLEHRER, ROLES.VERTRETUNG];
const teacherMini = (u) => ({ id: u.id, name: u.name, email: u.email, roleLabel: ROLE_LABELS[u.role] || u.role });

router.get('/admin/classes/:id/teachers', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const c = findClass(req.params.id);
  if (!c) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, c)) return;
  const users = db.all('users').filter((u) => TEACHER_ASSIGN_ROLES.includes(u.role) && u.status !== 'disabled' && (!req.user.isDemo || u.isDemo));
  res.json({
    classId: c.id,
    className: c.name,
    assigned: users.filter((u) => (u.classIds || []).includes(c.id)).map(teacherMini),
    available: users.filter((u) => !(u.classIds || []).includes(c.id)).map(teacherMini),
  });
});

router.post('/admin/classes/:id/teachers', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const c = findClass(req.params.id);
  if (!c) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, c)) return;
  const u = findUserById(req.body?.userId);
  if (!u || !TEACHER_ASSIGN_ROLES.includes(u.role)) return res.status(400).json({ error: 'Keine passende Lehrkraft' });
  if (blockDemoOnRealTarget(req, res, u)) return;
  if (u.classIds?.includes(c.id)) return res.json({ok:true,unchanged:true});
  u.classIds = [...new Set([...(u.classIds || []), c.id])];
  db.commit();
  audit(req.user.id, 'class.teacher.add', 'class', c.id, null, { userId: u.id });
  notify(u.id, { type: 'class_assigned', level: 'info', title: 'Klasse zugewiesen', body: `Du hast jetzt Zugang zur Klasse „${c.name}".`, deepLink: '/dashboard' });
  res.json({ ok: true });
});

router.delete('/admin/classes/:id/teachers/:userId', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const c = findClass(req.params.id);
  if (!c) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, c)) return;
  const u = findUserById(req.params.userId);
  if (!u) return res.status(404).json({ error: 'Lehrkraft nicht gefunden' });
  u.classIds = (u.classIds || []).filter((x) => x !== c.id);
  db.commit();
  audit(req.user.id, 'class.teacher.remove', 'class', c.id, null, { userId: u.id });
  res.json({ ok: true });
});

// Löst Akteur und betroffenen Datensatz zu einem lesbaren Namen auf, sofern
// dieser noch existiert oder im before/after-Schnappschuss mitgespeichert wurde.
// Erfindet keine Angaben: bleibt null, wenn nichts davon vorliegt.
function auditEntityName(l) {
  if (l.entityType === 'user') return findUserById(l.entityId)?.name || l.before?.name || l.after?.name || null;
  if (l.entityType === 'class') return findClass(l.entityId)?.name || null;
  return null;
}

router.get('/admin/audit', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  let logs = db.all('audit_logs');
  if (req.user.isDemo) logs = logs.filter((l) => findUserById(l.actorId)?.isDemo);
  const enriched = logs.slice(-200).reverse().map((l) => ({
    ...l,
    actorName: findUserById(l.actorId)?.name || null,
    entityName: auditEntityName(l),
  }));
  res.json({ logs: enriched });
});

// --- Datensicherung -------------------------------------------------------------
// Eine Sicherung enthält ALLES (auch Passwort-Hashes und private Nachrichten).
// Herunterladen und Wiederherstellen darf deshalb nur der System-Administrator.

// Geheimnisse, die auch in einem heruntergeladenen Abzug nichts zu suchen haben.
function withoutSecrets(snap) {
  const out = { ...snap };
  out.users = (snap.users || []).map(({ passwordHash, familyCode, calendarToken, ...u }) => u);
  for (const k of ['password_resets', 'invites', 'push_subscriptions', 'push_keys']) delete out[k];
  return out;
}

router.get('/admin/backup.json', requireAuth, requireRole(ROLES.SUPER_ADMIN), (req, res) => {
  audit(req.user.id, 'backup.download', 'organization', org().id);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="dbz-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(withoutSecrets(db.snapshot()), null, 2));
});

// Nur Konfigurationsmerkmale. Keine Schlüssel, URLs oder Adressen an den Client.
router.get('/admin/services', requireAuth, requireRole(ROLES.SUPER_ADMIN), (_req, res) => {
  if (inSandbox()) return res.json({ demo: true });
  const mail = emailMode() === 'http';
  const legal = legalInfo();
  res.json({
    diagnostics: serviceStats(),
    mail, sender: mail && !!process.env.EMAIL_FROM?.trim(),
    apple: apnsEnabled(), uploads: useR2() ? 'R2' : useSupabaseFiles ? 'Supabase' : 'Lokal',
    contact: !!legal.email?.trim(), register: !!legal.register?.trim(),
  });
});

router.get('/admin/backups', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (_req, res) => {
  if (inSandbox()) return res.json({ backups: [] });
  try { res.json({ backups: await listBackups(), archive: archiveStatus(), day: schoolDate.format(new Date()) }); }
  catch { res.status(503).json({ error: 'Sicherungen momentan nicht erreichbar' }); }
});

router.post('/admin/backups', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req, res) => {
  const r = await backupNow('event', 'manuell');
  if (!r.ok) return res.status(503).json({ error: BACKUP_FAILED });
  audit(req.user.id, 'backup.create', 'organization', org().id, null, { name: r.name });
  res.json(r);
});

// Stand einer Sicherung wieder einspielen. Der aktuelle Stand wird vorher
// selbst gesichert, die Wiederherstellung lässt sich also zurücknehmen.
// Sicherung prüfen, OHNE wiederherzustellen: lässt sie sich öffnen, ist sie
// vollständig, und wie viel steckt darin (im Vergleich zum heutigen Stand)?
const VERIFY_COLLECTIONS = ['users', 'classes', 'sessions', 'attendance', 'assignments', 'submissions', 'messages', 'enrollments'];
function collectionCount(data, key) {
  if (key === 'messages' && Array.isArray(data.threads)) {
    return data.threads.reduce((n, t) => n + (Array.isArray(t?.messages) ? t.messages.length : 0), 0);
  }
  return Array.isArray(data[key]) ? data[key].length : 0;
}

router.post('/admin/backups/:name/verify', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req, res) => {
  let data;
  try { data = await loadBackup(req.params.name); } catch (err) { return res.json({ ok: false, problem: `Lässt sich nicht öffnen: ${err.message}` }); }
  if (!data) return res.status(404).json({ error: 'Sicherung nicht gefunden' });
  const problems = backupProblems(data);
  const counts = VERIFY_COLLECTIONS.map((k) => ({
    key: k, backup: collectionCount(data, k), now: collectionCount({ [k]: db.all(k), threads: db.all('threads') }, k),
  }));
  audit(req.user.id, 'backup.verify', 'organization', org()?.id, null, { name: req.params.name, ok: !problems.length });
  res.json({ ok: !problems.length, problems, counts });
});

router.post('/admin/backups/:name/restore', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req, res) => {
  if (inSandbox()) return res.status(403).json({ error: 'Im Demo-Modus nicht möglich' });
  if (req.body?.confirm !== 'WIEDERHERSTELLEN') return res.status(400).json({ error: 'Zur Bestätigung bitte WIEDERHERSTELLEN eingeben' });
  let data;
  try { data = await loadBackup(req.params.name); }
  catch { return res.status(503).json({ error: 'Sicherung konnte nicht gelesen werden. Der aktuelle Stand bleibt erhalten.' }); }
  if (!data) return res.status(404).json({ error: 'Sicherung nicht gefunden' });
  const problems = backupProblems(data);
  if (problems.length) return res.status(400).json({ error: problems.join(' · ') });
  if (!(await safeguard('vor-wiederherstellung'))) return res.status(503).json({ error: BACKUP_FAILED });
  const actor = req.user.id;
  try { db.restore(data); } catch (err) { return res.status(400).json({ error: err.message }); }
  audit(actor, 'backup.restore', 'organization', org()?.id, null, { name: req.params.name });
  res.json({ ok: true, users: db.all('users').length });
});

// Passwort eines Nutzers zurücksetzen (Leitung/Admin). Neues Passwort wird
// von der Leitung vergeben und der Person übergeben.
router.post('/admin/users/:id/reset-password', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), async (req, res) => {
  const u = findUserById(req.params.id);
  if (!u) return res.status(404).json({ error: 'Nutzer nicht gefunden' });
  if (blockDemoOnRealTarget(req, res, u)) return;
  if (u.role === ROLES.SUPER_ADMIN && req.user.role !== ROLES.SUPER_ADMIN)
    return res.status(403).json({ error: 'Nur der System-Administrator darf dieses Passwort zurücksetzen' });
  const { newPassword } = req.body || {};
  if (!newPassword || newPassword.length < MIN_PASSWORD)
    return res.status(400).json({ error: `Das neue Passwort muss mindestens ${MIN_PASSWORD} Zeichen lang sein` });
  const previous=u.passwordHash;
  const hash=await hashPassword(newPassword);
  if (previous!==u.passwordHash || adminOnlyTarget(req.user,u)) return res.status(409).json({error:'Konto inzwischen geändert.'});
  u.passwordHash = hash;
  revokeSessions(u);
  audit(req.user.id, 'user.reset_password', 'user', u.id);
  res.json({ ok: true });
});

// =============================================================================
// Einladungen verwalten (Leitung/Admin; Lehrkräfte für die eigene Klasse)
// =============================================================================

const INVITE_ROLES_FOR_MANAGER = [ROLES.SCHUELER, ROLES.KLASSENSPRECHER, ROLES.ELTERN];

router.post('/admin/invites', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const { role, classId, expiresInDays, maxUses, childId } = req.body || {};
  if (!ALL_ROLES.includes(role)) return res.status(400).json({ error: 'Ungültige Rolle' });

  if (isAdmin(req.user)) {
    if (role === ROLES.SUPER_ADMIN && req.user.role !== ROLES.SUPER_ADMIN)
      return res.status(403).json({ error: 'Nur der System-Administrator darf diese Rolle einladen' });
    if (classId && !findClass(classId)) return res.status(400).json({ error: 'Klasse nicht gefunden' });
  } else {
    if (!INVITE_ROLES_FOR_MANAGER.includes(role))
      return res.status(403).json({ error: 'Lehrkräfte können nur Schüler, Klassensprecher oder Eltern einladen' });
    if (!classId || !canManageClass(req.user, classId))
      return res.status(403).json({ error: 'Nur Einladungen für die eigene Klasse' });
  }
  if (childId && !STUDENT_ROLES.includes(findUserById(childId)?.role))
    return res.status(400).json({ error: 'Verknüpftes Kind ist kein Schüler' });

  const token = crypto.randomBytes(24).toString('base64url');
  const inv = {
    id: newId('inv'),
    tokenHash: hashInviteToken(token),
    intendedRole: role,
    classId: classId || null,
    childId: role === ROLES.ELTERN ? childId || null : null,
    organizationId: org().id,
    expiresAt: new Date(Date.now() + Math.min(90, Math.max(1, parseInt(expiresInDays, 10) || 14)) * 86400000).toISOString(),
    maxUses: Math.min(100, Math.max(1, parseInt(maxUses, 10) || 1)),
    usedCount: 0,
    createdBy: req.user.id,
    revoked: false,
    createdAt: new Date().toISOString(),
  };
  db.insert('invites', inv);
  audit(req.user.id, 'invite.create', 'invite', inv.id, null, { role, classId: classId || null });
  res.json({ token, invite: inviteView(inv) });
});

router.get('/admin/invites', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  let list = db.all('invites');
  if (req.user.isDemo) list = list.filter((i) => i.createdBy === req.user.id);
  else if (!isAdmin(req.user)) list = list.filter((i) => i.createdBy === req.user.id);
  res.json({ invites: list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(inviteView) });
});

router.post('/admin/invites/:id/revoke', requireAuth, requireRole(CLASS_MANAGERS), noSubstitute, (req, res) => {
  const inv = byId('invites', req.params.id);
  if (!inv) return res.status(404).json({ error: 'Einladung nicht gefunden' });
  if (inv.createdBy !== req.user.id && !isAdmin(req.user)) return res.status(403).json({ error: 'Kein Zugriff' });
  inv.revoked = true;
  db.commit();
  audit(req.user.id, 'invite.revoke', 'invite', inv.id);
  res.json({ ok: true });
});

// =============================================================================
// CSV-Export (Verwaltung)
// =============================================================================

// Zellen, die mit = + - @ beginnen, würde Excel als Formel ausführen. Namen
// kommen aus der Registrierung -> solche Zellen als Text kennzeichnen (').
// Reine Zahlen (auch negative) bleiben Zahlen.
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = `'${s}`;
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
function sendCsv(res, filename, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(toCsv(rows));
}

// Anwesenheitsübersicht einer Klasse als CSV (Verwalter der Klasse).
router.get('/export/attendance.csv', requireAuth, requireRole(CLASS_MANAGERS), (req, res) => {
  const klass = findClass(req.query.classId);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canManageClass(req.user, klass.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  const overview = classAttendance(klass, req.query.schoolYear);
  if (!overview) return res.status(400).json({ error: 'Ungültiges Schuljahr' });
  const rows = [['Name', 'Sitzungen', 'Anwesend', 'Verspätet', 'Entschuldigt', 'Unentschuldigt', 'Ø Versp. (Min)', 'Quote %', 'Minuten gesamt', 'Davon unentschuldigt (Min)', 'Früher gegangen','Online','Sonstige','Nicht erfasst', ...overview.lessons.map(l => l.date + (l.scheduledStart ? ' ' + new Date(l.scheduledStart).toLocaleTimeString('de-DE', { timeZone:'Europe/Berlin', hour:'2-digit', minute:'2-digit' }) : ''))]];
  for (const a of overview.rows) {
    const rate = a.sessions ? Math.round(((a.present + a.late) / a.sessions) * 100) : '';
    rows.push([a.name, a.sessions, a.present, a.late, a.excused, a.unexcused, a.avgMinutesLate, rate,a.totalMinutesLate,a.unexcusedMinutes,a.leftEarly,a.remote,a.other,a.missing,
      ...a.days.map(d => !d ? '' : d.status === 'late' ? 'Verspätet (' + d.minutes + ' Min)' :
        ({present:'Anwesend', excused:'Entschuldigt', unexcused:'Unentschuldigt', remote:'Online', left_early:'Früher gegangen', missing:'Nicht erfasst', open:'Offen'})[d.status] || 'Sonstige')]);
  }
  audit(req.user.id, 'export.attendance', 'class', klass.id);
  sendCsv(res, `anwesenheit_${klass.name.replace(/\s+/g, '_')}.csv`, rows);
});

// Klassenliste als CSV (nur Leitung/Admin – enthält Kontaktdaten).
router.get('/export/roster.csv', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const klass = findClass(req.query.classId);
  if (!klass) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  const members = db.all('users').filter((u) => (u.classIds || []).includes(klass.id));
  const rows = [['Name', 'E-Mail', 'Rolle', 'Status']];
  members.forEach((u) => rows.push([u.name, u.email, ROLE_LABELS[u.role] || u.role, u.status]));
  audit(req.user.id, 'export.roster', 'class', klass.id);
  sendCsv(res, `klassenliste_${klass.name.replace(/\s+/g, '_')}.csv`, rows);
});

// =============================================================================
// Klassenregeln & Strafenkatalog (Strafprotokoll)
// =============================================================================
// Der Katalog (Kategorien/Verstöße) ist als Vorlage vorgegeben. Editierbar ist
// die Konsequenz je Verstoß: schulweit (Admin/Leitung) und pro Klasse
// (Klassenlehrer/Vertretung/Klassensprecher). Effektiv gilt: Klasse > Schule > Vorlage.
// `structured` bildet die Maßnahme(n) hinter dem lesbaren `consequence`-Text
// maschinenlesbar ab, damit das Erfassungsformular NIE den Freitext parsen
// muss (fehleranfällig, siehe docs/PROJECT_DECISIONS). Von Hand anhand des
// jeweiligen `consequence`-Texts übertragen, keine Beträge geändert. Form:
//   { mode: 'alt', options: [Knoten, Knoten] }   – Lehrkraft wählt EINE Option
//   { mode: 'all', parts: [Knoten, Knoten] }     – ALLE Teile gelten zusammen
//   Blatt: { kind: 'money'|'pages', amount } ODER { kind: 'money'|'pages', min } (bei "ab X")
//   Blatt: { kind: 'other', description }        – sonstige Maßnahme (Freitext-Beschreibung)
const money = (amount) => ({ kind: 'money', amount });
const moneyMin = (min) => ({ kind: 'money', min });
const pages = (amount) => ({ kind: 'pages', amount });
const pagesMin = (min) => ({ kind: 'pages', min });
const other = (description) => ({ kind: 'other', description });
const alt = (...options) => ({ mode: 'alt', options });
const all = (...parts) => ({ mode: 'all', parts });

const DEFAULT_PENALTY_CATALOG = [
  { id: 'verspaetung', title: 'Verspätungen und Fehlen', note: 'Der/die Klassenlehrer/in kann jederzeit hiervon abweichen.', items: [
    { id: 'v_30', label: 'Bis zu 30 Min unentschuldigt', consequence: '2 € oder 1 Seite', structured: alt(money(2), pages(1)) },
    { id: 'v_45', label: 'Bis zu 45 Min unentschuldigt', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'v_60', label: 'Bis zu 1 Stunde unentschuldigt', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'v_60plus', label: 'Ab 1 Stunde unentschuldigt', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'v_komplett', label: 'Komplettes unentschuldigtes Fehlen', consequence: '20 € oder Räumlichkeiten säubern', structured: alt(money(20), other('Räumlichkeiten säubern')) },
  ] },
  { id: 'stoerungen', title: 'Störungen', note: 'Der/die Klassenlehrer/in kann jederzeit hiervon abweichen. Uneinsichtigkeit kann bis zum Unterrichtsausschluss führen.', items: [
    { id: 's_mehrfach', label: 'Mehrfache Unterrichtsstörungen', consequence: '2 € oder 1 Seite', structured: alt(money(2), pages(1)) },
    { id: 's_auffaellig', label: 'Auffällige Störungen', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 's_regelmaessig', label: 'Regelmäßige mehrfache Unterrichtsstörungen', consequence: '10 € oder 4 Seiten + Gespräch mit Direktoren und/oder Eltern', structured: all(alt(money(10), pages(4)), other('Gespräch mit Direktoren und/oder Eltern')) },
  ] },
  { id: 'hausaufgaben', title: 'Hausaufgaben', note: 'Der/die Klassenlehrer/in kann jederzeit hiervon abweichen.', items: [
    { id: 'h_unvollstaendig', label: 'Unvollständige oder fehlende Hausaufgaben', consequence: '2 € oder 2 Seiten', structured: alt(money(2), pages(2)) },
    { id: 'h_quiz', label: 'Fehlendes Quiz (Klassen 3a, 3b, 4 und 5)', consequence: 'Essen für die gesamte Klasse bringen', structured: other('Essen für die gesamte Klasse bringen') },
    { id: 'h_3xfolge', label: '3-mal in Folge fehlende Hausaufgaben', consequence: 'Vor-/Nachsitzen', structured: other('Vor-/Nachsitzen') },
  ] },
  { id: 'materialien', title: 'Unterrichtsmaterialien', note: 'Der/die Klassenlehrer/in kann jederzeit hiervon abweichen.', items: [
    { id: 'm_heft', label: 'Grünes Heft / Abu Laq Laq / DBZ Lehrbuch vergessen', consequence: '2 € oder 1 Seite', structured: alt(money(2), pages(1)) },
    { id: 'm_koran', label: 'Koran vergessen', consequence: '2 € oder 2 Seiten', structured: alt(money(2), pages(2)) },
    { id: 'm_schreibhefte', label: 'Schreibhefte vergessen', consequence: '2 € oder 2 Seiten', structured: alt(money(2), pages(2)) },
    { id: 'm_mittel', label: 'Unterrichtsmittel im Klassenzimmer vergessen', consequence: '2 € oder 1 Seite', structured: alt(money(2), pages(1)) },
  ] },
  { id: 'klassenzimmer', title: 'Ordnung & Sauberkeit – Klassenzimmer', note: 'Jede Klasse ist für sich verantwortlich. Der/die Klassenlehrer/in kann jederzeit hiervon abweichen.', items: [
    { id: 'kz_tafel', label: 'Tafel nicht gereinigt', consequence: '2 € oder 1 Seite', structured: alt(money(2), pages(1)) },
    { id: 'kz_licht', label: 'Licht/TV etc. nicht ausgeschaltet', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'kz_fenster', label: 'Fenster nicht geschlossen', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'kz_heizung', label: 'Heizung angelassen', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'kz_stuehle', label: 'Stühle nicht hochgestellt', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
  ] },
  { id: 'raeume', title: 'Ordnung & Sauberkeit – Räumlichkeiten (Ordnungsdienst)', note: 'Der Verein kann jederzeit hiervon abweichen. Zusätzlich: Verlängerung des Ordnungsdienstes um eine weitere Woche.', items: [
    { id: 'r_treppe', label: 'Treppenhaus dreckig', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'r_licht', label: 'Lichter nicht ausgeschaltet', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'r_fenster', label: 'Fenster nicht geschlossen', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'r_boden', label: 'Boden nicht sauber', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'r_toiletten', label: 'Toiletten nicht gereinigt', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'r_kueche', label: 'Küche nicht sauber', consequence: '10 € oder 6 Seiten', structured: alt(money(10), pages(6)) },
  ] },
  { id: 'sonstiges', title: 'Sonstiges', note: 'Der Verein kann jederzeit hiervon abweichen.', items: [
    { id: 'x_grundstueck', label: 'Verlassen des Grundstücks ohne Erlaubnis', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'x_schuhe', label: 'Schuhe in den Räumlichkeiten', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'x_fahrlaessig', label: 'Fahrlässiger Umgang mit den Räumlichkeiten', consequence: 'ab 5 € oder ab 3 Seiten', structured: alt(moneyMin(5), pagesMin(3)) },
    { id: 'x_aufzug', label: 'Benutzung des Aufzugs ohne Erlaubnis', consequence: '5 € oder 3 Seiten', structured: alt(money(5), pages(3)) },
    { id: 'x_parkplatz', label: 'Rücksichtsloses Fahren auf dem Parkplatz', consequence: '10 € oder 6 Seiten', structured: alt(money(10), pages(6)) },
  ] },
];

const DEFAULT_CLASS_RULES = `1. Allgemeines Verhalten
• Pünktlichkeit: Spätestens um 14:15 Uhr sitzt jeder Schüler am Platz – mit dem großen Koran und den Unterrichts-Utensilien. Wer nach 14:15 Uhr kommt, bekommt eine Strafe.
• Unterrichtsbeginn: Der Unterricht beginnt um 14:00 Uhr mit gemeinsamem Qur'anlesen (5–7 Seiten). Während alle lesen, holen die Lehrer einzelne Schüler zum individuellen Lesen heraus.
• Respekt: Niemand lacht, stört oder redet, während andere rezitieren oder der Lehrer spricht.
• Ende: Nur der Lehrer beendet den Unterricht. Wer früher gehen muss, sagt dem Lehrer vorher Bescheid.

2. Verhalten im Unterricht
• Essen und Trinken sind im Unterricht verboten (außer der Lehrer erlaubt es).
• Handys lautlos – keine Nutzung im Unterricht, außer der Lehrer erlaubt es.
• Wer etwas sagen will: melden, nicht dazwischenrufen.
• Immer respektvoll sprechen – keine Schimpfwörter, keine Beleidigungen.
• Über den Islam nur reden, wenn man es gelernt hat oder der Lehrer fragt.

3. Hausaufgaben
• Hausaufgaben sind Pflicht und werden streng kontrolliert.
• Mehr als 5 Schüler ohne Hausaufgabe → Strafe für die ganze Klasse.
• Weniger → individuelle Strafe (z. B. 3 Seiten abschreiben + am selben Tag nachholen).
• Fehlen alle Hausaufgaben einer Woche → Sonntag nachsitzen.

4. Fehlzeiten & Entschuldigungen
• Fehlzeiten müssen mit Grund entschuldigt werden (schriftlich oder mündlich).
• Unentschuldigtes Fehlen: Stoff selbstständig nachholen, Geldstrafe oder 2 Sonntage nachsitzen.
• Wiederholtes unentschuldigtes Fehlen hat Konsequenzen.`;

function effectivePenaltyCatalog(classId) {
  const school = org().penaltyCatalog || {};
  const klass = classId ? findClass(classId)?.penaltyOverrides || {} : {};
  return DEFAULT_PENALTY_CATALOG.map((cat) => ({
    id: cat.id,
    title: cat.title,
    note: cat.note,
    items: cat.items.map((it) => {
      const overridden = klass[it.id] ?? school[it.id] ?? null;
      return {
        id: it.id,
        label: it.label,
        defaultConsequence: it.consequence,
        schoolConsequence: school[it.id] ?? null,
        classConsequence: klass[it.id] ?? null,
        consequence: overridden ?? it.consequence,
        // Nur für den unveränderten Standardtext bekannt -- ein überschriebener
        // Freitext hat keine bekannte Struktur, das Formular fragt dann
        // manuell ab, statt den Text zu raten/parsen.
        structured: overridden ? null : it.structured,
      };
    }),
  }));
}

function rulesTextFor(classId) {
  const klass = classId ? findClass(classId)?.classRules : null;
  return { text: klass || org().classRulesDefault || DEFAULT_CLASS_RULES, isClassSpecific: !!klass };
}

// Darf der Nutzer den Katalog/die Regeln DIESER Klasse bearbeiten?
function canEditClassRules(user, classId) {
  if (!classId || user.role === ROLES.VERTRETUNG) return false;
  if (isAdmin(user)) return true;
  if (isClassManager(user) && canManageClass(user, classId)) return true;
  if (user.role === ROLES.KLASSENSPRECHER && (user.classIds || []).includes(classId)) return true;
  return false;
}

function resolveRulesClass(req) {
  if (req.user.role === ROLES.SCHUELER || req.user.role === ROLES.KLASSENSPRECHER) return homeClassId(req.user);
  if (req.user.role === ROLES.ELTERN) {
    const child = findUserById((req.user.childIds || [])[0]);
    return homeClassId(child);
  }
  // Verwalter: gewünschte Klasse, falls erlaubt – sonst erste eigene.
  const wanted = req.query.classId;
  if (wanted && (isAdmin(req.user) || canManageClass(req.user, wanted))) return wanted;
  return visibleClasses(req.user)[0]?.id || null;
}

router.get('/rules', requireAuth, (req, res) => {
  const classId = resolveRulesClass(req);
  res.json({
    classId,
    className: classId ? findClass(classId)?.name || null : null,
    classes: visibleClasses(req.user).map((c) => ({ id: c.id, name: c.name })),
    catalog: effectivePenaltyCatalog(classId),
    rules: rulesTextFor(classId),
    canEditSchool: isAdmin(req.user),
    canEditClass: canEditClassRules(req.user, classId),
  });
});

// Schulweite Konsequenzen (Admin/Leitung) – gilt für die ganze Koran-Schule.
router.put('/rules/catalog', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const overrides = req.body?.overrides || {};
  const o = org();
  o.penaltyCatalog = sanitizeOverrides(overrides);
  db.commit();
  audit(req.user.id, 'rules.catalog.school', 'organization', o.id);
  res.json({ catalog: effectivePenaltyCatalog(resolveRulesClass(req)) });
});

// Konsequenzen NUR für eine Klasse (Klassenlehrer/Vertretung/Klassensprecher/Admin).
router.put('/rules/catalog/:classId', requireAuth, noSubstitute, (req, res) => {
  const c = findClass(req.params.classId);
  if (!c) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canEditClassRules(req.user, c.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  c.penaltyOverrides = sanitizeOverrides(req.body?.overrides || {});
  db.commit();
  audit(req.user.id, 'rules.catalog.class', 'class', c.id);
  res.json({ catalog: effectivePenaltyCatalog(c.id) });
});

router.put('/rules/text', requireAuth, requireRole(ROLES.SUPER_ADMIN, ROLES.LEITUNG), (req, res) => {
  const o = org();
  o.classRulesDefault = String(req.body?.text || '').slice(0, 8000);
  db.commit();
  audit(req.user.id, 'rules.text.school', 'organization', o.id);
  res.json({ rules: rulesTextFor(resolveRulesClass(req)) });
});

router.put('/rules/text/:classId', requireAuth, noSubstitute, (req, res) => {
  const c = findClass(req.params.classId);
  if (!c) return res.status(404).json({ error: 'Klasse nicht gefunden' });
  if (!canEditClassRules(req.user, c.id)) return res.status(403).json({ error: 'Kein Zugriff' });
  c.classRules = String(req.body?.text || '').slice(0, 8000);
  db.commit();
  audit(req.user.id, 'rules.text.class', 'class', c.id);
  res.json({ rules: rulesTextFor(c.id) });
});

// Nur bekannte Katalog-Item-IDs mit Text (max. 200 Zeichen) übernehmen.
function sanitizeOverrides(input) {
  const known = new Set(DEFAULT_PENALTY_CATALOG.flatMap((c) => c.items.map((i) => i.id)));
  const out = {};
  for (const [k, v] of Object.entries(input || {})) {
    if (known.has(k) && typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, 200);
  }
  return out;
}

const timetable=planner(router,{schoolHoliday,requireAuth,addDays,visibleClasses,canManageClass,activeAccount,activeStudentIn,findUserById,validDay,todayKey,personMain,cannotAssess});
learning(router,{requireAuth,canManageClass,cannotAssess,activeStudentIn,visibleClasses,findUserById,attendanceStats,reportData,addDays,todayKey,validDay,enrollmentsOf});
mountQuiz(router,{requireAuth,canManageClass,activeStudentIn,visibleClasses});
export const schoolTick=(now)=>{officeTick(now);timetable.tick(now);};
const officeTick=schoolOffice(router,{noClass,cannotAssess,requireAuth,canManageClass,activeAccount,activeStudentIn,visibleClasses,attendanceStats,reportData,todayKey,addDays,expandEvent,canSeeSharedEvent,personMain,finishDueLessons,yearWin});
export default router;
