import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CircuitBreaker, type CircuitOutcome, computeDeferDelayMs } from './circuit-breaker.js';

function setup() {
  const clock = { time: 0 };
  const breaker = new CircuitBreaker({
    failureThreshold: 3,
    openMs: 10_000,
    now: () => clock.time,
  });
  const run = (outcome: CircuitOutcome, key = 'a') => {
    const permit = breaker.tryAcquire(key);
    assert.ok(permit.allowed);

    return permit.report(outcome);
  };
  const open = () => {
    run('failure');
    run('failure');
    assert.equal(run('failure'), 'opened');
  };

  return { clock, breaker, run, open };
}

describe('CircuitBreaker', () => {
  it('opens after consecutive failures and only for that key', () => {
    const { breaker, open } = setup();
    open();

    assert.deepEqual(breaker.tryAcquire('a'), { allowed: false, retryAfterMs: 10_000 });
    assert.ok(breaker.tryAcquire('b').allowed);
  });

  it('resets the count on success and ignores neutral outcomes', () => {
    const { run } = setup();
    run('failure');
    run('failure');
    run('success');
    run('failure');
    run('neutral');

    assert.equal(run('failure'), null);
    assert.equal(run('failure'), 'opened');
  });

  it('allows a single probe after the open time and closes on success', () => {
    const { clock, breaker, open } = setup();
    open();
    clock.time = 10_000;
    const probe = breaker.tryAcquire('a');

    assert.ok(probe.allowed);
    assert.deepEqual(breaker.tryAcquire('a'), { allowed: false, retryAfterMs: 5_000 });
    assert.equal(probe.report('success'), 'closed');
    assert.ok(breaker.tryAcquire('a').allowed);
  });

  it('reopens when the probe fails, and probes again after a neutral probe', () => {
    const { clock, breaker, run, open } = setup();
    open();
    clock.time = 10_000;

    assert.equal(run('neutral'), null);
    assert.equal(run('failure'), 'opened');
    assert.deepEqual(breaker.tryAcquire('a'), { allowed: false, retryAfterMs: 10_000 });
  });

  it('does not extend the open time for late failures', () => {
    const { clock, breaker, run } = setup();
    const late = breaker.tryAcquire('a');
    assert.ok(late.allowed);
    run('failure');
    run('failure');
    run('failure');
    clock.time = 4_000;
    late.report('failure');

    assert.deepEqual(breaker.tryAcquire('a'), { allowed: false, retryAfterMs: 6_000 });
  });

  it('counts only the first report of a permit', () => {
    const { breaker, run } = setup();
    const permit = breaker.tryAcquire('a');
    assert.ok(permit.allowed);
    permit.report('failure');
    permit.report('failure');

    assert.equal(run('failure'), null);
  });
});

describe('computeDeferDelayMs', () => {
  const delay = (deferrals: number, retryAfterMs = 100) =>
    computeDeferDelayMs({ deferrals, retryAfterMs, openMs: 1_000, maxMs: 5_000 });

  it('starts with the breaker wait and doubles up to the cap', () => {
    assert.deepEqual(
      [0, 1, 2, 3, 4, 20].map((n) => delay(n)),
      [100, 1000, 2000, 4000, 5000, 5000],
    );
  });

  it('never comes back earlier than the breaker allows', () => {
    assert.equal(delay(1, 30_000), 30_000);
  });
});
