import test from 'node:test';
import assert from 'node:assert/strict';
import { notificationTag } from '../domain.js';

test('Web-Push ersetzt nur Hinweise im selben Chat und Konto', () => {
  const n = {userId:'parent',type:'message',groupId:'t1',refId:'m1'};
  assert.equal(notificationTag(n),notificationTag({...n,refId:'m2'}));
  assert.notEqual(notificationTag(n),notificationTag({...n,groupId:'t2'}));
  assert.notEqual(notificationTag(n),notificationTag({...n,userId:'teacher'}));
  const a = {...n,type:'absence_pending'};
  assert.notEqual(notificationTag(a),notificationTag({...a,refId:'a2'}));
  assert.notEqual(notificationTag(a,'review-1'),notificationTag(a,'review-2'));
});
