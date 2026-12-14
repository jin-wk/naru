# Provider Adapter

## 인터페이스

```ts
export interface SendMessageInput {
  deliveryId: string; // 중복 방지 키로 사용
  channelType: ChannelType;
  credentials: Record<string, string>; // 복호화한 값. 로그에 남기지 않는다
  config: Record<string, unknown>; // 보내는 주소 같은 채널 설정
  to: string[]; // 이메일 주소, chat id. Webhook 채널은 비어 있다
  content: { subject?: string; text: string; html?: string };
  signal: AbortSignal; // 10초 Timeout
}

export type SendMessageResult =
  | { ok: true; providerMessageId?: string; raw?: unknown }
  | {
      ok: false;
      retryable: boolean;
      code: string;
      message: string;
      retryAfterMs?: number;
      rateLimited?: boolean;
      raw?: unknown;
    };

export interface MessageProvider {
  send(input: SendMessageInput): Promise<SendMessageResult>;
}
```

- 실패를 예외로 던지지 않고 결과로 돌려줍니다. Worker는 `retryable`만 보면 됩니다. 예상하지 못한 예외는 재시도 대상으로 처리합니다.
- 5xx, 429, 네트워크 오류, Timeout은 재시도하고, 그 밖의 4xx는 영구 실패입니다.
- 429는 `rateLimited`로 표시합니다. 상대의 장애가 아니므로 Circuit Breaker가 실패로 세지 않습니다.

## 새 Provider 추가

1. `packages/providers`에 어댑터를 만듭니다.
2. 채널 타입을 추가합니다. DB enum이라 마이그레이션이 필요합니다.
3. 요청 스키마(`contracts`)와 큐 이름을 추가합니다.
4. `apps/worker/src/provider/provider.registry.ts`에 등록합니다.
5. 발송 한도를 추가합니다. `apps/worker/src/config/env.ts`의 `RATE_LIMIT_<PROVIDER>_PER_SEC`와 `apps/worker/src/delivery/delivery.workers.ts`의 `RATE_LIMIT_KEY`입니다.
6. 대시보드에 입력 폼을 추가합니다.

발송 로직(`DeliveryProcessor`)은 바꾸지 않습니다.

## Provider별 차이

| Provider | 방식 | 중복 방지 | 비고 |
|---|---|---|---|
| Email (Resend) | REST API | `Idempotency-Key` 지원 | 도메인 인증은 고객이 함 |
| Email (SMTP) | nodemailer, 포트 465·587·2525 | 없음 | 내부 주소 접속 차단 |
| Slack | Webhook 또는 Bot API | 없음 | HTTP 200이어도 본문의 `ok: false`는 실패 |
| Discord | Webhook 또는 Bot API | 없음 | 429의 대기 시간을 따름 |
| Telegram | Bot API | 없음 | `retry_after` 값을 따름 |

### SMTP

Email 채널의 `config.provider`가 `smtp`면 SMTP로, 없거나 `resend`면 Resend로 보냅니다.

- 서버 주소는 사용자가 입력하므로, DNS 조회 결과가 모두 공인 주소일 때만 접속합니다. 접속에 쓰는 조회에서 바로 검사하기 때문에 검사 뒤에 주소를 바꾸는 공격(DNS rebinding)이 통하지 않습니다.
- 465는 처음부터 TLS로, 587과 2525는 STARTTLS로 접속합니다.
- 4xx 응답과 연결 문제는 재시도하고, 5xx, 인증 실패, 인증서 오류는 영구 실패입니다.
- 서버가 메일을 받은 뒤 응답이 끊기면 재시도 때문에 두 번 갈 수 있습니다.

## 테스트

`tests/unit/providers`에서 로컬 서버를 띄워 요청 형식과 실패 분류를 확인합니다.
