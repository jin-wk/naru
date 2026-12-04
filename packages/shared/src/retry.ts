export interface RetryDelayInput {
  /** 방금 실패한 시도 번호(1부터) */
  attempt: number;
  baseMs: number;
  maxMs: number;
  /** Provider가 알려준 최소 대기 시간 */
  retryAfterMs?: number;
  /** 테스트에서 결과를 고정하기 위한 난수 공급자 [0, 1) */
  random?: () => number;
}

/**
 * 지수 백오프 + jitter. 같은 시각에 실패한 작업들이 한꺼번에 다시 몰리지 않도록 50~100% 범위에서 흩뿌린다.
 * Retry-After가 있으면 그보다 일찍 재시도하지 않는다.
 */
export function computeRetryDelayMs({
  attempt,
  baseMs,
  maxMs,
  retryAfterMs = 0,
  random = Math.random,
}: RetryDelayInput): number {
  const exponential = Math.min(baseMs * 2 ** Math.max(attempt - 1, 0), maxMs);
  const jittered = Math.round(exponential * (0.5 + random() * 0.5));

  return Math.max(jittered, retryAfterMs);
}
