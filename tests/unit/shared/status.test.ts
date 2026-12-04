import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canTransition, deriveMessageStatus } from '@notifyhub/shared';

test('deriveMessageStatus covers the design table', () => {
  assert.equal(deriveMessageStatus(['PENDING', 'QUEUED']), 'PENDING');
  assert.equal(deriveMessageStatus(['SENT', 'SENDING']), 'PROCESSING');
  assert.equal(deriveMessageStatus(['FAILED', 'QUEUED']), 'PROCESSING');
  assert.equal(deriveMessageStatus(['SENT', 'DELIVERED']), 'COMPLETED');
  assert.equal(deriveMessageStatus(['SENT', 'FAILED']), 'PARTIALLY_FAILED');
  assert.equal(deriveMessageStatus(['FAILED', 'FAILED']), 'FAILED');
  assert.equal(deriveMessageStatus(['CANCELED']), 'CANCELED');
});

test('canTransition allows the happy path and rejects invalid moves', () => {
  assert.equal(canTransition('QUEUED', 'SENDING'), true);
  assert.equal(canTransition('SENDING', 'SENT'), true);
  assert.equal(canTransition('SENT', 'QUEUED'), false);
  // 수동 재시도
  assert.equal(canTransition('FAILED', 'PENDING'), true);
  assert.equal(canTransition('SENT', 'PENDING'), false);
  assert.equal(canTransition('CANCELED', 'SENDING'), false);
});
