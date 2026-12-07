import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { BackIcon, CalendarIcon, NextIcon } from './icons';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = Array.from({ length: 60 }, (_, minute) => minute);

const pad = (value: number) => String(value).padStart(2, '0');

/** 브라우저 시간대의 YYYY-MM-DDTHH:mm. datetime-local 입력과 같은 형식이다. */
export function toLocalInput(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const dayKey = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

const addMonths = (date: Date, months: number) => {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();

  // 31일에서 다음 달로 가면 그 달의 마지막 날로 맞춘다.
  return new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), lastDay));
};

const parse = (value: string) => {
  const date = value ? new Date(value) : null;

  return date && !Number.isNaN(date.getTime()) ? date : null;
};

const STEPS: Record<string, (date: Date) => Date> = {
  ArrowLeft: (date) => addDays(date, -1),
  ArrowRight: (date) => addDays(date, 1),
  ArrowUp: (date) => addDays(date, -7),
  ArrowDown: (date) => addDays(date, 7),
  PageUp: (date) => addMonths(date, -1),
  PageDown: (date) => addMonths(date, 1),
  Home: (date) => addDays(date, -date.getDay()),
  End: (date) => addDays(date, 6 - date.getDay()),
};

const fullDate = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'full' });

const weekKey = (week: (Date | null)[]) => {
  const first = week.find((day) => day !== null);

  return first ? dayKey(first) : 'empty';
};

const monthTitle = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long' });
const summary = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'full',
  timeStyle: 'short',
});

/**
 * 날짜와 시각을 고르는 입력. 값은 'YYYY-MM-DDTHH:mm'(브라우저 시간대)이다.
 * 떠 있는 팝업 대신 폼 안에서 펼쳐서, 패널 밖으로 잘리거나 위치를 계산할 필요가 없다.
 * 달력은 화살표 키로 움직인다(←→ 하루, ↑↓ 한 주, PageUp/PageDown 한 달, Home/End 주의 처음/끝).
 */
export function DateTimePicker({
  label,
  name,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  min: Date;
  max: Date;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const selected = parse(value);
  const [focused, setFocused] = useState(() => startOfDay(selected ?? min));
  const grid = useRef<HTMLTableElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // 키보드로 옮겼을 때만 새 칸으로 포커스를 보낸다. 마우스로 달을 넘길 때는 가져가지 않는다.
  const moveFocus = useRef(false);

  // 값이 밖에서 바뀌면(빠른 선택 등) 그 날이 보이는 달로 간다.
  useEffect(() => {
    const date = parse(value);

    if (date) {
      setFocused(startOfDay(date));
    }
  }, [value]);

  useEffect(() => {
    if (open && moveFocus.current) {
      moveFocus.current = false;
      grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    }
  });

  const firstDay = startOfDay(min);
  const lastDay = startOfDay(max);
  const allowed = (date: Date) => date >= firstDay && date <= lastDay;
  // 달을 넘기거나 키로 움직일 때 허용 범위 밖으로 나가면 가장 가까운 허용 날짜로 맞춘다.
  const clamp = (date: Date) => (date < firstDay ? firstDay : date > lastDay ? lastDay : date);

  /** 범위를 벗어난 시각은 가장 가까운 허용 시각으로 맞춘다. */
  const commit = (date: Date) => {
    const floor = new Date(min);

    floor.setSeconds(0, 0);

    if (floor < min) {
      floor.setMinutes(floor.getMinutes() + 1);
    }

    onChange(toLocalInput(date < floor ? floor : date > max ? max : date));
  };

  const pickDay = (day: Date) => {
    // 이미 고른 시각이 있으면 그대로 두고 날짜만 바꾼다. 없으면 오늘은 다음 정시, 이후는 오전 9시.
    const base = selected ?? defaultTime(day, min);

    commit(
      new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        base.getHours(),
        base.getMinutes(),
      ),
    );
  };

  const pickTime = (hours: number, minutes: number) => {
    const day = selected ?? focused;

    commit(new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes));
  };

  const onGridKey = (event: KeyboardEvent<HTMLTableElement>) => {
    const step = STEPS[event.key];

    if (!step) {
      return;
    }

    event.preventDefault();
    moveFocus.current = true;
    setFocused(clamp(step(focused)));
  };

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const year = focused.getFullYear();
  const month = focused.getMonth();
  const offset = new Date(year, month, 1).getDay();
  const days = new Date(year, month + 1, 0).getDate();
  const cells: (Date | null)[] = [
    ...Array<null>(offset).fill(null),
    ...Array.from({ length: days }, (_, index) => new Date(year, month, index + 1)),
  ];

  while (cells.length % 7 !== 0) {
    cells.push(null);
  }

  const weeks = Array.from({ length: cells.length / 7 }, (_, week) =>
    cells.slice(week * 7, week * 7 + 7),
  );
  const today = dayKey(new Date());
  const monthStart = new Date(year, month, 1);
  const monthEnd = new Date(year, month + 1, 0);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc로 접는 키 처리만 한다
    <div
      className="space-y-2"
      onKeyDown={(event) => {
        // 패널(dialog)이 Esc로 통째로 닫히지 않게, 열린 달력만 먼저 접는다.
        if (open && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <span className="block text-sm font-medium" id={`${id}-label`}>
        {label}
      </span>
      <input type="hidden" name={name} value={value} />
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        aria-labelledby={`${id}-label ${id}-value`}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full items-center gap-2 rounded-md border border-line bg-surface px-3 py-2 text-left text-sm hover:bg-raised"
      >
        <CalendarIcon className="size-4 shrink-0 text-muted" />
        <span id={`${id}-value`} className={selected ? '' : 'text-muted/70'}>
          {selected ? summary.format(selected) : '날짜와 시각을 고르세요'}
        </span>
      </button>

      {open && (
        <div id={`${id}-body`} className="space-y-3 rounded-lg border border-line bg-canvas p-3">
          <div className="flex items-center justify-between">
            <button
              type="button"
              aria-label="이전 달"
              disabled={monthStart <= firstDay}
              onClick={() => setFocused(clamp(addMonths(focused, -1)))}
              className="rounded-md p-1.5 text-muted hover:bg-raised hover:text-ink disabled:opacity-30"
            >
              <BackIcon className="size-4" />
            </button>
            <p aria-live="polite" className="text-sm font-semibold">
              {monthTitle.format(focused)}
            </p>
            <button
              type="button"
              aria-label="다음 달"
              disabled={monthEnd >= lastDay}
              onClick={() => setFocused(clamp(addMonths(focused, 1)))}
              className="rounded-md p-1.5 text-muted hover:bg-raised hover:text-ink disabled:opacity-30"
            >
              <NextIcon className="size-4" />
            </button>
          </div>

          <table
            ref={grid}
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: 화살표 키로 움직이는 달력은 grid 패턴이다
            role="grid"
            aria-labelledby={`${id}-label`}
            onKeyDown={onGridKey}
            className="w-full table-fixed border-collapse"
          >
            <thead>
              <tr>
                {WEEKDAYS.map((weekday) => (
                  <th key={weekday} scope="col" className="py-1 text-xs font-normal text-muted">
                    {weekday}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week) => (
                <tr key={weekKey(week)}>
                  {week.map((day, index) => {
                    if (!day) {
                      // biome-ignore lint/suspicious/noArrayIndexKey: 빈 칸은 요일 자리만 지킨다
                      return <td key={index} />;
                    }

                    const key = dayKey(day);
                    const isSelected = selected !== null && key === dayKey(selected);

                    return (
                      // biome-ignore lint/a11y/useAriaPropsSupportedByRole: grid 안의 칸이라 gridcell이다
                      <td key={key} aria-selected={isSelected} className="p-0 text-center">
                        <button
                          type="button"
                          tabIndex={key === dayKey(focused) ? 0 : -1}
                          disabled={!allowed(day)}
                          aria-label={fullDate.format(day)}
                          aria-current={key === today ? 'date' : undefined}
                          onClick={() => pickDay(day)}
                          className={`mx-auto flex size-9 items-center justify-center rounded-md text-sm tabular-nums disabled:cursor-not-allowed disabled:opacity-30 ${
                            isSelected
                              ? 'bg-accent font-semibold text-canvas'
                              : `hover:bg-raised ${key === today ? 'border border-muted' : ''}`
                          }`}
                        >
                          {day.getDate()}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>

          <fieldset className="flex items-center gap-2 border-t border-line pt-3">
            <legend className="sr-only">시각</legend>
            <TimeSelect
              label="시"
              values={HOURS}
              value={selected?.getHours() ?? defaultTime(focused, min).getHours()}
              onChange={(hours) => pickTime(hours, selected?.getMinutes() ?? 0)}
            />
            <span aria-hidden="true">:</span>
            <TimeSelect
              label="분"
              values={MINUTES}
              value={selected?.getMinutes() ?? 0}
              onChange={(minutes) =>
                pickTime(selected?.getHours() ?? defaultTime(focused, min).getHours(), minutes)
              }
            />
            <button
              type="button"
              onClick={close}
              className="ml-auto rounded-md px-2.5 py-1.5 text-sm font-medium text-muted hover:bg-raised hover:text-ink"
            >
              닫기
            </button>
          </fieldset>
        </div>
      )}
    </div>
  );
}

/** 시각을 아직 고르지 않았을 때의 시작값. 오늘이면 다음 정시, 다른 날이면 오전 9시. */
function defaultTime(day: Date, min: Date) {
  if (dayKey(day) === dayKey(min)) {
    return new Date(min.getFullYear(), min.getMonth(), min.getDate(), min.getHours() + 1, 0);
  }

  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 0);
}

function TimeSelect({
  label,
  values,
  value,
  onChange,
}: {
  label: string;
  values: number[];
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
      className="rounded-md border border-line bg-surface px-2 py-1.5 text-sm tabular-nums"
    >
      {values.map((item) => (
        <option key={item} value={item}>
          {pad(item)}
        </option>
      ))}
    </select>
  );
}
