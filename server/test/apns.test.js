// Apple-Push (server/apns.js): Schlüssel, Anmelde-JWT, Nutzlast – ohne Netz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { normalizeP8, apnsConfig, apnsJwt, apnsPayload, isApnsToken, apnsTokenGone } from '../apns.js';

const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });

test('normalizeP8: Schlüssel bleibt gültig, auch wenn Zeilenumbrüche beim Einfügen verloren gehen', () => {
  const flat = pem.replace(/\n/g, ' ');
  assert.doesNotThrow(() => crypto.createPrivateKey(normalizeP8(flat)));
  assert.doesNotThrow(() => crypto.createPrivateKey(normalizeP8(pem.replace(/\n/g, '\\n'))));
  assert.equal(normalizeP8(''), '');
});

test('apnsConfig: ohne vollständige Angaben aus, mit Angaben an (Produktion als Standard)', () => {
  assert.equal(apnsConfig({}), null);
  assert.equal(apnsConfig({ APNS_KEY_ID: 'ABC', APNS_TEAM_ID: 'T' }), null);
  assert.equal(apnsConfig({ APNS_KEY_ID: 'ABC', APNS_TEAM_ID: 'T', APNS_KEY_P8: 'kein Schlüssel' }), null);
  const cfg = apnsConfig({ APNS_KEY_ID: 'KEY1234567', APNS_TEAM_ID: 'TEAM123456', APNS_KEY_P8: pem });
  assert.equal(cfg.host, 'https://api.push.apple.com');
  assert.equal(cfg.bundleId, 'org.deenbildungszentrum.dbz');
  assert.equal(apnsConfig({ APNS_KEY_ID: 'K', APNS_TEAM_ID: 'T', APNS_KEY_P8: pem, APNS_SANDBOX: '1' }).host, 'https://api.sandbox.push.apple.com');
});

test('apnsJwt: ES256-Token mit kid/iss, von Apple prüfbar (Signatur passt zum öffentlichen Schlüssel)', () => {
  const cfg = apnsConfig({ APNS_KEY_ID: 'KEY1234567', APNS_TEAM_ID: 'TEAM123456', APNS_KEY_P8: pem });
  const jwt = apnsJwt(cfg, 1_000_000_000_000);
  const [h, p, s] = jwt.split('.');
  const dec = (x) => JSON.parse(Buffer.from(x.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
  assert.deepEqual(dec(h), { alg: 'ES256', kid: 'KEY1234567' });
  assert.equal(dec(p).iss, 'TEAM123456');
  const sig = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, sig));
  assert.equal(apnsJwt(cfg, 1_000_000_000_000 + 60_000), jwt, 'wird zwischengespeichert');
});

test('apnsPayload/isApnsToken/apnsTokenGone', () => {
  assert.deepEqual(apnsPayload({ title: 'T', body: 'B', url: '/x', as: 'u1', tag: 'msg' }),
    { aps: { alert: { title: 'T', body: 'B' }, sound: 'default', 'thread-id': 'msg' }, url: '/x', as: 'u1' });
  assert.ok(isApnsToken('a'.repeat(64)));
  assert.ok(!isApnsToken('xyz'));
  assert.ok(!isApnsToken('a'.repeat(64) + '/../'));
  assert.ok(apnsTokenGone({ status: 410 }));
  assert.ok(apnsTokenGone({ status: 400, reason: 'BadDeviceToken' }));
  assert.ok(!apnsTokenGone({ status: 429, reason: 'TooManyRequests' }));
});
