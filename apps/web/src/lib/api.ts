import { useAuth } from '@clerk/clerk-react';
import type { ApiErrorBody } from '@notifyhub/contracts';
import { useCallback } from 'react';

export const API_URL =
  (import.meta.env.PUBLIC_API_URL as string | undefined) ?? 'http://localhost:3000';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
}

/** Clerk 세션 토큰을 실어 호출한다. 실패하면 API의 오류 형식을 ApiError로 바꿔 던진다. */
export function useApi() {
  const { getToken } = useAuth();

  return useCallback(
    async <T>(path: string, { method = 'GET', body, headers }: RequestOptions = {}): Promise<T> => {
      const token = await getToken();
      const response = await fetch(API_URL + path, {
        method,
        headers: {
          ...headers,
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as ApiErrorBody | null;

        throw new ApiError(
          response.status,
          payload?.error.code ?? 'UNKNOWN',
          payload?.error.message ?? `HTTP ${response.status}`,
          payload?.error.details,
        );
      }

      return (response.status === 204 ? undefined : await response.json()) as T;
    },
    [getToken],
  );
}
