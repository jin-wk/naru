import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decryptJson, encryptJson } from '@notifyhub/shared';

process.env.ENCRYPTION_KEY = 'a'.repeat(64);

test('encryptJson/decryptJson round-trips a value', () => {
  const secret = { apiKey: 're_123', nested: { n: 1 } };
  const encrypted = encryptJson(secret);

  assert.deepEqual(decryptJson(encrypted, 1), secret);
});

test('ciphertext does not contain the plaintext and differs per call', () => {
  const first = encryptJson({ apiKey: 'super-secret' });
  const second = encryptJson({ apiKey: 'super-secret' });

  assert.equal(first.includes('super-secret'), false);
  assert.notDeepEqual(first, second);
});

test('tampered ciphertext fails authentication', () => {
  const encrypted = encryptJson({ a: 1 });
  encrypted[encrypted.length - 1] = (encrypted[encrypted.length - 1] ?? 0) ^ 0xff;

  assert.throws(() => decryptJson(encrypted, 1));
});

test('a missing key version is rejected', () => {
  assert.throws(() => encryptJson({ a: 1 }, 2), /ENCRYPTION_KEY_V2/);
});
