import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { ApiError } from '../lib/api';

const BUTTON_STYLES = {
  primary: 'bg-slate-900 text-white hover:bg-slate-700',
  secondary: 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100',
  danger: 'border border-red-300 bg-white text-red-700 hover:bg-red-50',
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
      className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${BUTTON_STYLES[variant]} ${className}`}
      {...props}
    />
  );
}

export const controlClass =
  'w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-slate-900 focus:outline-none';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: 입력 요소는 children으로 감싼다
    <label className="block space-y-1">
      <span className="text-sm text-slate-600">{label}</span>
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

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4">
      {title && <h2 className="mb-3 font-semibold">{title}</h2>}
      {children}
    </section>
  );
}

const BADGE_STYLES = {
  green: 'bg-emerald-100 text-emerald-800',
  gray: 'bg-slate-100 text-slate-600',
  red: 'bg-red-100 text-red-800',
  amber: 'bg-amber-100 text-amber-800',
  blue: 'bg-sky-100 text-sky-800',
};

export function Badge({
  tone = 'gray',
  children,
}: {
  tone?: keyof typeof BADGE_STYLES;
  children: ReactNode;
}) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${BADGE_STYLES[tone]}`}>
      {children}
    </span>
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
    <div role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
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
  empty: string;
  children: ReactNode;
}) {
  if (query.error) {
    return <ErrorMessage error={query.error} />;
  }

  if (query.isPending) {
    return <p className="text-sm text-slate-500">불러오는 중...</p>;
  }

  if (query.data?.data.length === 0) {
    return <p className="text-sm text-slate-500">{empty}</p>;
  }

  return children;
}
