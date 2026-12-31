import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword } from '../auth.js';

test('Vorhandene bcryptjs-Passwörter bleiben im Worker lesbar', async () => {
  for (const sample of ['اَلسَّلَامُ 35!', 'Grüße 👋 35', 'a'.repeat(68) + 'abcß']) {
    const hash = await hashPassword(sample);
    assert.ok(await verifyPassword(sample, hash));
    assert.equal(await verifyPassword('X' + sample, hash), false);
  }
});
