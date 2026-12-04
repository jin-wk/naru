import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeRetryDelayMs } from '@notifyhub/shared';

const base = { baseMs: 5_000, maxMs: 900_000, random: () => 1 };

test('지연은 시도할 때마다 두 배가 된다', () => {
  const delays = [1, 2, 3, 4].map((attempt) => computeRetryDelayMs({ ...base, attempt }));

  assert.deepEqual(delays, [5_000, 10_000, 20_000, 40_000]);
});

test('상한을 넘지 않는다', () => {
  assert.equal(computeRetryDelayMs({ ...base, attempt: 30 }), 900_000);
});

test('jitter는 절반까지 줄인다', () => {
  assert.equal(computeRetryDelayMs({ ...base, attempt: 2, random: () => 0 }), 5_000);
});

test('Retry-After보다 일찍 재시도하지 않는다', () => {
  assert.equal(computeRetryDelayMs({ ...base, attempt: 1, retryAfterMs: 60_000 }), 60_000);
  assert.equal(computeRetryDelayMs({ ...base, attempt: 5, retryAfterMs: 1_000 }), 80_000);
});
