import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
} from 'react';
import { ApiError } from '../lib/api';
import { CloseIcon } from './icons';

const BUTTON_STYLES = {
  primary: 'bg-accent text-canvas hover:bg-accent-strong',
  secondary: 'border border-line bg-surface text-ink hover:bg-raised',
  danger: 'text-bad hover:bg-bad-soft',
  ghost: 'text-muted hover:bg-raised hover:text-ink',
};

export function Button({
  variant = 'primary',
  className = '',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof BUTTON_STYLES }) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50 ${BUTTON_STYLES[variant]} ${className}`}
      {...props}
    />
  );
}

const inputClass =
  'rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted/70 focus:border-accent';

export const controlClass = `w-full ${inputClass}`;
/** 내용 너비만 차지하는 입력. 필터 줄에서 쓴다. */
export const compactControlClass = `w-auto ${inputClass}`;

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: 입력 요소는 children으로 감싼다
    <label className="block space-y-2.5">
      <span className="block text-sm font-medium">{label}</span>
      {children}
    </label>
  );
}

export function TextField({
  label,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <Field label={label}>
      <input className={controlClass} {...props} />
    </Field>
  );
}

export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-muted">{description}</p>
      </div>
      {action}
    </header>
  );
}

/**
 * 목록과 본문을 담는 면. 화면마다 하나를 기본으로 하고 겹쳐 쌓지 않는다.
 * relative가 없으면 표 안의 sr-only(absolute) 글자가 페이지 폭을 넓힌다.
 */
export function Surface({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <section
      className={`relative overflow-x-auto rounded-xl border border-line bg-surface ${className}`}
    >
      {children}
    </section>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
      <p className="font-semibold">{title}</p>
      {description && <p className="max-w-sm text-sm text-muted">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

const SKELETON_WIDTHS = ['w-full', 'w-5/6', 'w-2/3'];

/** 내용이 들어올 자리를 줄로 잡아 두어, 도착했을 때 화면이 덜컥 바뀌지 않게 한다. */
export function Loading() {
  return (
    <div role="status" className="space-y-3 px-4 py-6">
      <span className="sr-only">불러오는 중...</span>
      {SKELETON_WIDTHS.map((width) => (
        <div
          key={width}
          aria-hidden="true"
          className={`h-4 rounded bg-raised motion-safe:animate-pulse ${width}`}
        />
      ))}
    </div>
  );
}

const MODAL_WIDTH = { md: 'sm:max-w-lg', lg: 'sm:max-w-2xl' };
/** 내용에 따라 항목 수가 달라지는 창은 높이를 고정해, 내용이 바뀔 때 창의 위아래가 같이 움직이지 않게 한다. */
const MODAL_HEIGHT = {
  fit: 'sm:max-h-[min(90dvh,760px)]',
  fixed: 'sm:h-[min(88dvh,760px)]',
  medium: 'sm:h-[min(88dvh,32rem)]',
};

/**
 * 화면 가운데에 뜨는 입력 창. 네이티브 dialog라서 포커스 가두기와 Esc 닫기가 따라온다.
 * 입력 중인 내용을 잃지 않도록 바깥을 눌러서는 닫지 않는다. 내용이 길면 본문만 스크롤된다
 * (긴 폼은 하단에 고정할 버튼을 `FormActions`로 감싼다). 좁은 화면에서는 화면 전체를 채운다.
 */
export function Modal({
  title,
  open = true,
  size = 'md',
  height,
  onClose,
  children,
}: {
  title: string;
  open?: boolean;
  size?: keyof typeof MODAL_WIDTH;
  /** 기본은 내용에 맞춘다. 큰 폼(`lg`)은 기본으로 고정 높이다. */
  height?: keyof typeof MODAL_HEIGHT;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  // 화면에서 사라지기 전에 닫아야 열기 전의 위치로 포커스가 돌아간다.
  useLayoutEffect(() => {
    const dialog = ref.current;

    if (!open || !dialog) {
      return;
    }

    dialog.showModal();
    // 닫기 버튼 대신 창 자체에서 시작한다. Tab을 누르면 첫 요소로 간다.
    dialog.focus();

    return () => dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // 브라우저가 스스로 닫은 경우만 알린다. 위의 정리 후 다시 연 경우는 건너뛴다.
      onClose={() => {
        if (open && !ref.current?.open) {
          onClose();
        }
      }}
      className={`m-auto w-full flex-col overflow-hidden border border-line bg-surface text-ink shadow-2xl outline-none backdrop:bg-black/70 open:flex max-sm:h-dvh max-sm:max-h-dvh max-sm:max-w-none max-sm:border-0 sm:rounded-xl ${MODAL_WIDTH[size]} ${MODAL_HEIGHT[height ?? (size === 'lg' ? 'fixed' : 'fit')]}`}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-line px-6 py-4">
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        <Button variant="ghost" aria-label="닫기" onClick={onClose}>
          <CloseIcon />
        </Button>
      </div>
      {/* 폼은 본문 높이를 채워서, 내용이 짧아도 FormActions가 창 맨 아래에 붙는다. */}
      <div className="flex flex-1 flex-col space-y-4 overflow-y-auto px-6 py-5 [&>form]:flex [&>form]:flex-1 [&>form]:flex-col">
        {children}
      </div>
    </dialog>
  );
}

/** 긴 폼의 오류와 제출 버튼. 내용이 짧아도, 본문이 스크롤돼도 창 맨 아래에 붙어 있다. */
export function FormActions({ children }: { children: ReactNode }) {
  return (
    <div className="sticky -bottom-5 -mx-6 -mb-5 mt-auto space-y-4 border-t border-line bg-surface px-6 py-4">
      {children}
    </div>
  );
}

const BADGE_STYLES = {
  green: 'bg-ok-soft text-ok',
  gray: 'bg-raised text-muted',
  red: 'bg-bad-soft text-bad',
  amber: 'bg-warn-soft text-warn',
  blue: 'bg-info-soft text-info',
};

export function Badge({
  tone = 'gray',
  children,
}: {
  tone?: keyof typeof BADGE_STYLES;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${BADGE_STYLES[tone]}`}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

/** 몇 개 중 하나를 고르는 버튼 묶음 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="inline-flex rounded-md border border-line bg-surface p-0.5">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`whitespace-nowrap rounded px-3 py-1.5 text-sm font-medium ${option.value === value ? 'bg-raised text-ink' : 'text-muted hover:text-ink'}`}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

export function ErrorMessage({ error }: { error: unknown }) {
  if (!error) {
    return null;
  }

  const details =
    error instanceof ApiError && Array.isArray(error.details)
      ? (error.details as { path?: string[]; message?: string }[])
      : [];

  return (
    <div role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
      <p>{error instanceof Error ? error.message : String(error)}</p>
      {details.map((detail) => (
        <p key={`${detail.path?.join('.')}-${detail.message}`}>
          {detail.path?.join('.')} {detail.message}
        </p>
      ))}
    </div>
  );
}

/** 목록의 로딩, 오류, 빈 상태를 한곳에서 처리한다. */
export function QueryState({
  query,
  empty,
  children,
}: {
  query: { isPending: boolean; error: unknown; data?: { data: unknown[] } };
  empty: ReactNode;
  children: ReactNode;
}) {
  if (query.error) {
    return (
      <div className="p-4">
        <ErrorMessage error={query.error} />
      </div>
    );
  }

  if (query.isPending) {
    return <Loading />;
  }

  if (query.data?.data.length === 0) {
    return empty;
  }

  return children;
}
