/** success: 상대가 응답함, failure: 상대가 불안정함, neutral: 판단 근거가 아님(429, 발송 안 함) */
export type CircuitOutcome = 'success' | 'failure' | 'neutral';

export type CircuitTransition = 'opened' | 'closed';

export type CircuitPermit =
  | { allowed: true; report: (outcome: CircuitOutcome) => CircuitTransition | null }
  | { allowed: false; retryAfterMs: number };

export interface CircuitBreakerOptions {
  /** 연속 실패가 이 횟수에 이르면 연다 */
  failureThreshold: number;
  /** 연 뒤 시험 발송(half-open)까지의 시간 */
  openMs: number;
  now?: () => number;
}

interface Circuit {
  failures: number;
  /** 값이 있으면 열린 상태. 시각이 지나면 half-open이다 */
  openUntil?: number;
  probing: boolean;
}

/** 시험 발송 결과를 기다리는 동안 다른 작업이 다시 확인하러 오는 간격의 상한 */
const PROBE_WAIT_MS = 5_000;

/**
 * 키(채널)별 Circuit Breaker. 상태는 프로세스 메모리에만 있어 Worker끼리 공유하지 않는다.
 * 실패 기록이 있는 키만 보관하고, 성공하면 지운다.
 */
export class CircuitBreaker {
  private readonly circuits = new Map<string, Circuit>();

  constructor(private readonly options: CircuitBreakerOptions) {}

  tryAcquire(key: string): CircuitPermit {
    const circuit = this.circuits.get(key);

    if (circuit?.openUntil === undefined) {
      return this.permit(key, false);
    }

    const remaining = circuit.openUntil - this.now();

    if (remaining > 0) {
      return { allowed: false, retryAfterMs: remaining };
    }

    // half-open: 한 번에 하나만 시험 발송한다.
    if (circuit.probing) {
      return { allowed: false, retryAfterMs: Math.min(this.options.openMs, PROBE_WAIT_MS) };
    }

    circuit.probing = true;

    return this.permit(key, true);
  }

  /** report는 처음 한 번만 반영한다. */
  private permit(key: string, probe: boolean): CircuitPermit {
    let reported = false;

    return {
      allowed: true,
      report: (outcome) => {
        if (reported) {
          return null;
        }

        reported = true;

        return this.record(key, outcome, probe);
      },
    };
  }

  private record(key: string, outcome: CircuitOutcome, probe: boolean): CircuitTransition | null {
    const circuit = this.circuits.get(key) ?? { failures: 0, probing: false };
    const open = circuit.openUntil !== undefined;

    if (probe) {
      circuit.probing = false;
    }

    if (outcome === 'neutral') {
      return null;
    }

    if (outcome === 'success') {
      this.circuits.delete(key);

      return open ? 'closed' : null;
    }

    // 열리기 전에 출발한 발송의 뒤늦은 실패는 열린 시간을 늘리지 않는다.
    if (open && !probe) {
      return null;
    }

    circuit.failures += 1;
    this.circuits.set(key, circuit);

    if (!probe && circuit.failures < this.options.failureThreshold) {
      return null;
    }

    circuit.openUntil = this.now() + this.options.openMs;

    return 'opened';
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

export interface DeferDelayInput {
  /** 이 작업이 지금까지 미뤄진 횟수 */
  deferrals: number;
  /** Circuit Breaker가 알려준 최소 대기 시간 */
  retryAfterMs: number;
  openMs: number;
  maxMs: number;
}

/**
 * 차단된 작업을 얼마나 미룰지 정한다. 미룬 작업도 다시 꺼낼 때 큐의 발송 한도를 소비하므로,
 * 반복해서 막히는 작업은 간격을 두 배씩 늘려 다른 채널의 몫을 덜 쓰게 한다.
 */
export function computeDeferDelayMs({
  deferrals,
  retryAfterMs,
  openMs,
  maxMs,
}: DeferDelayInput): number {
  const backoff = deferrals === 0 ? 0 : Math.min(openMs * 2 ** (deferrals - 1), maxMs);

  return Math.max(retryAfterMs, backoff);
}
