// Authentifizierung der DBZ-App: bcrypt-Passwörter + JWT im httpOnly-Cookie.
//
// Sicherheitsgrundsätze (docs/SECURITY_PRIVACY.md):
// - Passwörter niemals im Klartext speichern (bcrypt).
// - Token im httpOnly-Cookie (kein Zugriff durch JavaScript / XSS-Schutz).
// - JWT_SECRET zwingend über Umgebungsvariable in Produktion setzen.

import { createSecretKey, createHmac } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

export const JWT_SECRET =
  process.env.JWT_SECRET || 'dbz-dev-secret-nur-fuer-lokale-entwicklung-bitte-aendern';
const signingKey=createSecretKey(Buffer.from(JWT_SECRET));
export function attendanceKey(user,session) {
  return createHmac('sha256',signingKey).update(JSON.stringify(['attendance-draft-v1',user.id,user.sessionVersion||0,session.id,session.date])).digest('base64');
}
const COOKIE_NAME = 'dbz_token';
const TOKEN_TTL = '7d';

export async function hashPassword(plain) {
  return bcrypt.hash(plain, 10);
}

export { verifyPassword } from './passwordCheck.js';

export function issueToken(res, user, extra = {}) {
  // extra.sb: Demo-Sandkasten-Sitzung (siehe api.js) -- nur Demo-Daten.
  // v: Sitzungs-Version der Person. Wird sie erhöht (Passwort geändert, „überall
  // abmelden"), sind alle älteren Tokens sofort ungültig (siehe sessionValid).
  const token = jwt.sign({ id: user.id, role: user.role, v: user.sessionVersion || 0, ...(extra.sb ? { sb: true } : {}) }, signingKey, { expiresIn: TOKEN_TTL });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export function clearToken(res) {
  res.clearCookie(COOKIE_NAME);
}

export function readToken(req) {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return null;
  try {
    return jwt.verify(token, signingKey,{algorithms:['HS256']});
  } catch {
    return null;
  }
}

/** Gehört dieses Token noch zur aktuellen Sitzungs-Version des Kontos? */
export function sessionValid(payload, user) {
  return Boolean(payload && user) && (payload.v || 0) === (user.sessionVersion || 0);
}
