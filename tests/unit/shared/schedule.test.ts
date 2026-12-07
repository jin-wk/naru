import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isValidTimezone,
  nextOccurrence,
  occurrencesBetween,
  type Schedule,
  scheduleProblem,
  zonedTimeToUtc,
} from '@notifyhub/shared';

const daily = (time: string, timezone: string): Schedule => ({
  frequency: 'DAILY',
  time,
  timezone,
});
const next = (schedule: Schedule, after: string) =>
  nextOccurrence(schedule, new Date(after)).toISOString();

describe('nextOccurrence in a zone without DST', () => {
  it('is strictly after the given instant', () => {
    // 2026-12-07 09:00 KST == 00:00Z
    assert.equal(
      next(daily('09:00', 'Asia/Seoul'), '2026-12-06T23:59:59Z'),
      '2026-12-07T00:00:00.000Z',
    );
    assert.equal(
      next(daily('09:00', 'Asia/Seoul'), '2026-12-07T00:00:00Z'),
      '2026-12-08T00:00:00.000Z',
    );
  });

  it('uses the local date, which can differ from the UTC date', () => {
    // 2026-12-07 00:00 KST == 2026-12-06T15:00Z, 00:30 KST the same local day
    assert.equal(
      next(daily('00:30', 'Asia/Seoul'), '2026-12-06T15:00:00Z'),
      '2026-12-06T15:30:00.000Z',
    );
  });

  it('picks the next chosen weekday', () => {
    const schedule: Schedule = {
      frequency: 'WEEKLY',
      time: '09:00',
      timezone: 'Asia/Seoul',
      weekdays: [1, 3],
    };

    // 2026-12-06 is Sunday, 12-07 Monday, 12-09 Wednesday
    assert.equal(next(schedule, '2026-12-05T00:00:00Z'), '2026-12-07T00:00:00.000Z');
    assert.equal(next(schedule, '2026-12-07T00:00:00Z'), '2026-12-09T00:00:00.000Z');
    assert.equal(next(schedule, '2026-12-09T00:00:00Z'), '2026-12-14T00:00:00.000Z');
  });

  it('moves a day-of-month that does not exist to the last day of the month', () => {
    const schedule: Schedule = {
      frequency: 'MONTHLY',
      time: '09:00',
      timezone: 'Asia/Seoul',
      dayOfMonth: 31,
    };

    assert.equal(next(schedule, '2027-01-31T00:00:00Z'), '2027-02-28T00:00:00.000Z');
    assert.equal(next(schedule, '2027-02-28T00:00:00Z'), '2027-03-31T00:00:00.000Z');
    assert.equal(next(schedule, '2028-01-31T00:00:00Z'), '2028-02-29T00:00:00.000Z');
  });
});

describe('daylight saving time (America/New_York)', () => {
  const zone = 'America/New_York';

  it('keeps the local time across the spring-forward day', () => {
    // 2026-03-08 02:00 EST -> 03:00 EDT. 09:00 is 14:00Z before and 13:00Z after.
    assert.equal(next(daily('09:00', zone), '2026-03-07T14:00:00Z'), '2026-03-08T13:00:00.000Z');
  });

  it('moves a time that does not exist to just after the gap', () => {
    // 02:30 on 2026-03-08 does not exist -> 03:30 EDT == 07:30Z
    assert.equal(next(daily('02:30', zone), '2026-03-07T12:00:00Z'), '2026-03-08T07:30:00.000Z');
    assert.equal(zonedTimeToUtc(2026, 3, 8, 2, 30, zone).toISOString(), '2026-03-08T07:30:00.000Z');
  });

  it('uses the first of a repeated time on the fall-back day, once', () => {
    // 2026-11-01 01:30 happens twice: EDT 05:30Z then EST 06:30Z. Only the first runs.
    const schedule = daily('01:30', zone);

    assert.equal(next(schedule, '2026-10-31T12:00:00Z'), '2026-11-01T05:30:00.000Z');
    assert.equal(next(schedule, '2026-11-01T05:30:00Z'), '2026-11-02T06:30:00.000Z');
  });

  it('runs exactly once per local day across the whole DST period', () => {
    const runs = occurrencesBetween(
      daily('09:00', zone),
      new Date('2026-03-01T00:00:00Z'),
      new Date('2026-04-01T00:00:00Z'),
    );

    // March 1..31 (EST until the 7th, EDT from the 8th); the local time stays 09:00
    assert.equal(runs.length, 31);
    assert.ok(
      runs.every((run) =>
        new Intl.DateTimeFormat('en-US', {
          timeZone: zone,
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        })
          .format(run)
          .startsWith('09:00'),
      ),
    );
  });
});

describe('validation', () => {
  it('rejects bad schedules with a reason', () => {
    assert.match(scheduleProblem(daily('25:00', 'Asia/Seoul')) ?? '', /HH:MM/);
    assert.match(scheduleProblem(daily('09:00', 'Mars/Base')) ?? '', /time zone/);
    assert.match(
      scheduleProblem({
        frequency: 'WEEKLY',
        time: '09:00',
        timezone: 'Asia/Seoul',
        weekdays: [],
      }) ?? '',
      /weekdays/,
    );
    assert.match(
      scheduleProblem({
        frequency: 'MONTHLY',
        time: '09:00',
        timezone: 'Asia/Seoul',
        dayOfMonth: 32,
      }) ?? '',
      /dayOfMonth/,
    );
    assert.equal(scheduleProblem(daily('09:00', 'Asia/Seoul')), undefined);
    assert.throws(() => nextOccurrence(daily('9:00', 'Asia/Seoul'), new Date()), RangeError);
  });

  it('knows valid IANA zones', () => {
    assert.equal(isValidTimezone('Asia/Seoul'), true);
    assert.equal(isValidTimezone('Mars/Base'), false);
  });
});
