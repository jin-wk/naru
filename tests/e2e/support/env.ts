// E2E가 쓰는 주소와, API·Worker 프로세스에 넘기는 환경 변수.

export const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://naru:naru@localhost:5433/naru_e2e';
export const VALKEY_URL = process.env.E2E_VALKEY_URL ?? 'redis://localhost:6380/1';

export const API = 'http://localhost:3040';
export const STRICT_API = 'http://localhost:3043';
export const SINK = 'http://localhost:4020';

/** 대시보드 API를 호출하는 기본 사용자 */
export const USER = 'e2e-reliability';

// 개발용 .env의 Provider 주소 재정의가 섞이지 않게 비운다(빈 값은 .env보다 우선하고 미설정으로 검증된다).
export const sharedEnv = {
  ...process.env,
  DATABASE_URL,
  VALKEY_URL,
  RESEND_BASE_URL: '',
  SLACK_API_BASE_URL: '',
  DISCORD_API_BASE_URL: '',
  TELEGRAM_API_BASE_URL: '',
  // sink가 localhost의 http라서 허용한다. 차단 동작은 이 값을 끈 프로세스로 따로 확인한다.
  ALLOW_PRIVATE_WEBHOOK_ENDPOINTS: 'true',
  ALLOW_PRIVATE_SMTP_HOSTS: 'true',
  // 대부분의 시나리오는 한 조직에서 짧은 시간에 많이 보낸다.
  // 한도는 scenarios/api-rate-limit.ts에서 낮춘 API로 따로 확인한다.
  API_RATE_LIMIT_WRITE_PER_SEC: '10000',
  API_RATE_LIMIT_READ_PER_SEC: '10000',
  API_RATE_LIMIT_BATCH_PER_SEC: '10000',
  // 월 상한에 걸리지 않게 크게 둔다. 상한은 scenarios/usage.ts에서 조직별로 낮춰 확인한다.
  MONTHLY_DELIVERY_LIMIT: '100000000',
  API_RATE_LIMIT_BURST_SECONDS: '10',
};

// 재시도, 복구, 차단을 몇 초 안에 확인할 수 있도록 간격을 짧게 둔다.
export const workerEnv = {
  ...sharedEnv,
  WORKER_HEALTH_PORT: '3041',
  SEND_TIMEOUT_MS: '2000',
  RETRY_BASE_MS: '300',
  RETRY_MAX_MS: '1500',
  RECONCILE_INTERVAL_MS: '500',
  SENDING_STALE_MS: '4000',
  QUEUED_STALE_MS: '3000',
  OUTBOX_STALE_PROCESSING_MS: '2000',
  CAMPAIGN_POLL_INTERVAL_MS: '300',
  CAMPAIGN_GRACE_MS: '600000',
  WEBHOOK_TIMEOUT_MS: '2000',
  WEBHOOK_MAX_ATTEMPTS: '3',
  WEBHOOK_RETRY_BASE_MS: '300',
  WEBHOOK_RETRY_MAX_MS: '600',
  CIRCUIT_FAILURE_THRESHOLD: '5',
  CIRCUIT_OPEN_MS: '1000',
  CIRCUIT_MAX_DEFER_MS: '2000',
  RATE_LIMIT_SLACK_PER_SEC: '100',
  RATE_LIMIT_TELEGRAM_PER_SEC: '100',
  RATE_LIMIT_DISCORD_PER_SEC: '2',
  // 대량 발송 시나리오는 Telegram 채널을 sink로 보낸다(경로: /telegram/bot<토큰>/sendMessage).
  TELEGRAM_API_BASE_URL: `${SINK}/telegram`,
};
