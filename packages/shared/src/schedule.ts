// 반복 발송의 다음 실행 시각 계산. 브라우저(미리보기)에서도 쓰므로 Node 전용 모듈을 import하지 않는다.
// Temporal이 아직 Node에 없어서 Intl로 계산한다. 새 의존성은 쓰지 않는다.

export type ScheduleFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface Schedule {
  frequency: ScheduleFrequency;
  /** 현지 시각 HH:MM(24시간) */
  time: string;
  /** IANA 시간대. 예: Asia/Seoul */
  timezone: string;
  /** WEEKLY: 실행할 요일. 1=월요일 … 7=일요일 */
  weekdays?: number[];
  /** MONTHLY: 실행할 날. 그 달에 없으면(예: 31일) 마지막 날로 당긴다 */
  dayOfMonth?: number;
}

const DAY_MS = 86_400_000;
/** 가장 드문 일정(매월 31일이 아닌 달만 건너뜀)도 이 안에서 다음 실행을 찾는다 */
const SEARCH_DAYS = 400;
const formatters = new Map<string, Intl.DateTimeFormat>();

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });

    return true;
  } catch {
    return false;
  }
}

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);

  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timezone, formatter);
  }

  return formatter;
}

/** 순간(ms)을 그 시간대의 벽시계 시각으로 읽어, 같은 숫자를 UTC로 해석한 ms로 돌려준다. */
function wallClock(instantMs: number, timezone: string): number {
  const parts: Record<string, number> = {};

  for (const part of formatterFor(timezone).formatToParts(new Date(instantMs))) {
    if (part.type !== 'literal') {
      parts[part.type] = Number(part.value);
    }
  }

  return Date.UTC(
    parts.year as number,
    (parts.month as number) - 1,
    parts.day as number,
    parts.hour as number,
    parts.minute as number,
    parts.second as number,
  );
}

/** 초 미만은 버린다. 벽시계와의 차이가 곧 UTC 오프셋이다. */
function offsetAt(instantMs: number, timezone: string): number {
  const whole = instantMs - (((instantMs % 1000) + 1000) % 1000);

  return wallClock(whole, timezone) - whole;
}

/**
 * 현지 날짜와 시각이 가리키는 순간. 서머타임 경계에서는
 * - 없는 시각(건너뛰는 시간)은 오프셋이 바뀐 뒤의 시각으로 앞당겨 넘어가고(02:30 → 03:30),
 * - 두 번 있는 시각은 첫 번째를 쓴다.
 */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const before = offsetAt(wall - DAY_MS, timezone);
  const after = offsetAt(wall + DAY_MS, timezone);
  const candidates = [...new Set([before, after])]
    .map((offset) => wall - offset)
    .filter((instant) => wallClock(instant, timezone) === wall);

  // 없는 시각이면 바뀌기 전 오프셋으로 계산한 순간이 곧 바뀐 뒤의 더 늦은 벽시계 시각이다.
  return new Date(candidates.length > 0 ? Math.min(...candidates) : wall - before);
}

const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** 요일 1(월)~7(일) */
const isoWeekday = (year: number, month: number, day: number) =>
  ((new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7) + 1;

function runsOn(schedule: Schedule, year: number, month: number, day: number): boolean {
  if (schedule.frequency === 'DAILY') {
    return true;
  }

  if (schedule.frequency === 'WEEKLY') {
    return (schedule.weekdays ?? []).includes(isoWeekday(year, month, day));
  }

  return day === Math.min(schedule.dayOfMonth ?? 1, daysInMonth(year, month));
}

/** 문제가 있으면 이유를 돌려주고, 없으면 undefined. */
export function scheduleProblem(schedule: Schedule): string | undefined {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)) {
    return 'time must be HH:MM (24-hour)';
  }

  if (!isValidTimezone(schedule.timezone)) {
    return 'timezone must be an IANA time zone such as Asia/Seoul';
  }

  if (schedule.frequency === 'WEEKLY') {
    const days = schedule.weekdays ?? [];

    if (days.length === 0 || days.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
      return 'weekdays must list days from 1 (Monday) to 7 (Sunday)';
    }
  }

  if (schedule.frequency === 'MONTHLY') {
    const day = schedule.dayOfMonth;

    if (day === undefined || !Number.isInteger(day) || day < 1 || day > 31) {
      return 'dayOfMonth must be from 1 to 31';
    }
  }

  return undefined;
}

/** `after` 다음(그 순간은 제외)의 첫 실행 순간. 하루에 한 번보다 잦게는 실행하지 않는다. */
export function nextOccurrence(schedule: Schedule, after: Date): Date {
  const problem = scheduleProblem(schedule);

  if (problem) {
    throw new RangeError(problem);
  }

  const [hour, minute] = schedule.time.split(':').map(Number) as [number, number];
  // 시간대에 따라 현지 날짜가 UTC 날짜보다 하루 앞이나 뒤일 수 있어 하루 전부터 훑는다.
  const start = new Date(wallClock(after.getTime(), schedule.timezone) - DAY_MS);

  for (let offset = 0; offset <= SEARCH_DAYS; offset++) {
    const date = new Date(start.getTime() + offset * DAY_MS);
    const [year, month, day] = [
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
    ] as const;

    if (!runsOn(schedule, year, month, day)) {
      continue;
    }

    const instant = zonedTimeToUtc(year, month, day, hour, minute, schedule.timezone);

    if (instant.getTime() > after.getTime()) {
      return instant;
    }
  }

  throw new RangeError('No occurrence found within the search window');
}

/** `from` 이후 `to` 이하의 실행 순간들. 하루 한 번 이하라서 개수가 일수를 넘지 않는다. */
export function occurrencesBetween(schedule: Schedule, from: Date, to: Date): Date[] {
  const result: Date[] = [];
  let cursor = from;

  for (;;) {
    const next = nextOccurrence(schedule, cursor);

    if (next.getTime() > to.getTime()) {
      return result;
    }

    result.push(next);
    cursor = next;
  }
}
