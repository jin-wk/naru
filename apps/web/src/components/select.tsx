import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { compactControlClass, controlClass } from './ui';

export interface SelectOption {
  value: string;
  label: string;
  /** 이름 뒤에 작게 붙는 표시. "이 브라우저" 같은 보조 정보에 쓴다. */
  badge?: string;
  /** 이름 앞의 아이콘. 이름보다 먼저 눈에 들어와야 하는 종류 구분에 쓴다. */
  prefix?: ReactNode;
  /** 이름과 떨어져 오른쪽에 흐리게 붙는 글자. 아이콘의 뜻을 글로도 알려준다. */
  hint?: string;
}

const LIST_MAX_HEIGHT = 288;
const SCREEN_MARGIN = 12;
const TYPEAHEAD_MS = 600;

interface Placement {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
}

/** 목록이 화면 아래로 잘리면 위로 연다. 스크롤 영역(패널)에 잘리지 않게 fixed로 띄운다. */
function placementOf(trigger: HTMLElement, compact: boolean): Placement {
  const rect = trigger.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - SCREEN_MARGIN;
  const above = rect.top - SCREEN_MARGIN;
  const up = below < 200 && above > below;

  return {
    left: rect.left,
    width: Math.max(rect.width, compact ? 96 : 0),
    ...(up ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    maxHeight: Math.min(LIST_MAX_HEIGHT, up ? above : below),
  };
}

const haystack = (option: SelectOption) =>
  `${option.label} ${option.label.replaceAll('_', ' ')} ${option.badge ?? ''} ${option.hint ?? ''}`.toLowerCase();

/**
 * 앱 디자인에 맞춘 선택 상자. 키보드(↑↓ Home End Enter Esc, 글자 입력)와 스크린 리더를 지원한다.
 * `searchable`이면 목록 위에 검색 칸이 생긴다(시간대처럼 항목이 많을 때).
 */
export function Select({
  value,
  onChange,
  options,
  label,
  placeholder = '선택하세요',
  searchable = false,
  compact = false,
  disabled = false,
  className = '',
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  /** 화면에 보이는 라벨이 없을 때(필터 줄 등)의 접근성 이름 */
  label?: string;
  placeholder?: string;
  searchable?: boolean;
  compact?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const selected = options.find((option) => option.value === value);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();

    return needle ? options.filter((option) => haystack(option).includes(needle)) : options;
  }, [options, query]);

  const show = () => {
    if (disabled || !trigger.current) {
      return;
    }

    setQuery('');
    setActive(
      Math.max(
        0,
        options.findIndex((option) => option.value === value),
      ),
    );
    setPlacement(placementOf(trigger.current, compact));
    setOpen(true);
  };

  const hide = (refocus: boolean) => {
    setOpen(false);

    if (refocus) {
      trigger.current?.focus();
    }
  };

  const pick = (option: SelectOption | undefined) => {
    if (option) {
      onChange(option.value);
    }

    hide(true);
  };

  // 바깥을 누르거나 화면이 움직이면 닫는다.
  useEffect(() => {
    if (!open) {
      return;
    }

    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const moved = (event: Event) => {
      if (!list.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    document.addEventListener('pointerdown', outside);
    window.addEventListener('scroll', moved, true);
    window.addEventListener('resize', moved);

    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('scroll', moved, true);
      window.removeEventListener('resize', moved);
    };
  }, [open]);

  // 열리면 검색 칸으로 포커스를 옮기고, 선택된 항목이 보이게 한다.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 열릴 때와 활성 항목이 바뀔 때만 맞춘다
  useEffect(() => {
    if (open && searchable) {
      search.current?.focus();
    }
  }, [open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 활성 항목이 바뀔 때만 스크롤한다
  useEffect(() => {
    if (open) {
      list.current?.querySelector(`[id="${id}-${active}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, active]);

  const move = (to: number) => setActive(Math.min(Math.max(to, 0), shown.length - 1));

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
        event.preventDefault();
        show();
      }

      return;
    }

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        move(active + 1);

        return;
      case 'ArrowUp':
        event.preventDefault();
        move(active - 1);

        return;
      case 'Home':
        event.preventDefault();
        move(0);

        return;
      case 'End':
        event.preventDefault();
        move(shown.length - 1);

        return;
      case 'Enter':
        event.preventDefault();
        pick(shown[active]);

        return;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        hide(true);

        return;
      case 'Tab':
        setOpen(false);

        return;
    }

    // 검색 칸이 없을 때는 글자를 치면 그 글자로 시작하는 항목으로 간다.
    if (!searchable && event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
      const now = Date.now();
      const text =
        now - typed.current.at < TYPEAHEAD_MS ? typed.current.text + event.key : event.key;

      typed.current = { text, at: now };

      const found = shown.findIndex((option) =>
        option.label.toLowerCase().startsWith(text.toLowerCase()),
      );

      if (found >= 0) {
        setActive(found);
      }
    }
  };

  return (
    <div ref={root} className={`relative ${compact ? 'inline-block' : 'block'} ${className}`}>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && !searchable ? `${id}-${active}` : undefined}
        disabled={disabled}
        onClick={() => (open ? hide(false) : show())}
        onKeyDown={onKeyDown}
        className={`${compact ? compactControlClass : controlClass} flex items-center justify-between gap-2 text-left disabled:opacity-50`}
      >
        <span className={`flex min-w-0 flex-1 items-center gap-2 ${selected ? '' : 'text-muted'}`}>
          {selected?.prefix}
          <span className="truncate">{selected?.label ?? placeholder}</span>
          {selected?.badge && <Badge>{selected.badge}</Badge>}
        </span>
        {selected?.hint && <span className="shrink-0 text-xs text-muted">{selected.hint}</span>}
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className={`size-4 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m5 8 5 5 5-5" />
        </svg>
      </button>
      {open && placement && (
        // biome-ignore lint/a11y/noStaticElementInteractions: 라벨이 안쪽 클릭을 상자 열기로 넘기지 않게 막는다
        <div
          ref={list}
          style={{ ...placement, position: 'fixed' }}
          className="z-50 flex flex-col overflow-hidden rounded-lg border border-line bg-raised shadow-2xl"
          onClick={(event) => event.preventDefault()}
          onKeyDown={undefined}
        >
          {searchable && (
            <input
              ref={search}
              type="search"
              aria-label="목록에서 찾기"
              aria-controls={listId}
              aria-activedescendant={`${id}-${active}`}
              autoComplete="off"
              spellCheck={false}
              placeholder="검색"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
              className="w-full border-b border-line bg-transparent px-3 py-2 text-sm text-ink outline-none placeholder:text-muted/70"
            />
          )}
          <div
            id={listId}
            role="listbox"
            aria-label={label}
            className="overflow-y-auto"
            style={{ maxHeight: placement.maxHeight }}
          >
            {shown.length === 0 ? (
              <p className="px-3 py-2 text-sm text-muted">일치하는 항목이 없습니다</p>
            ) : (
              shown.map((option, index) => (
                <div
                  key={option.value}
                  id={`${id}-${index}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={option.value === value}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setActive(index)}
                  onClick={() => pick(option)}
                  onKeyDown={undefined}
                  className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-sm ${
                    index === active ? 'bg-line/60' : ''
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {option.prefix}
                    <span className="truncate">{option.label}</span>
                    {option.badge && <Badge>{option.badge}</Badge>}
                  </span>
                  {option.hint && (
                    <span className="ml-auto shrink-0 text-xs text-muted">{option.hint}</span>
                  )}
                  <span className="size-4 shrink-0">
                    {option.value === value && (
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 20 20"
                        className="size-4 shrink-0 text-ink"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="m4.5 10.5 3.5 3.5 7.5-8" />
                      </svg>
                    )}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Badge({ children }: { children: string }) {
  return (
    <span className="shrink-0 rounded border border-line bg-surface px-1.5 py-px text-[11px] text-muted">
      {children}
    </span>
  );
}
