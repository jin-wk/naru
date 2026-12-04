import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashRequest } from '@notifyhub/shared';

test('객체 키 순서가 달라도 같은 해시다', () => {
  assert.equal(
    hashRequest({ text: 'a', metadata: { x: 1, y: { b: 2, a: 3 } } }),
    hashRequest({ metadata: { y: { a: 3, b: 2 }, x: 1 }, text: 'a' }),
  );
});

test('값이나 배열 순서가 다르면 다른 해시다', () => {
  assert.notEqual(hashRequest({ text: 'a' }), hashRequest({ text: 'b' }));
  assert.notEqual(hashRequest({ targets: [1, 2] }), hashRequest({ targets: [2, 1] }));
  assert.notEqual(hashRequest({ n: 1 }), hashRequest({ n: '1' }));
});

test('undefined 속성은 없는 것과 같다', () => {
  assert.equal(hashRequest({ text: 'a', subject: undefined }), hashRequest({ text: 'a' }));
});
