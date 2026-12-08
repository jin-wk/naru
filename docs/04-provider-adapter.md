# Provider Adapter 설계

## 인터페이스 (`packages/provider-sdk`)

CLAUDE.md의 `send` 단일 메서드를 유지하고, 입출력 타입만 구체화한다.

```ts
export type ChannelType = 'EMAIL' | 'SLACK' | 'DISCORD' | 'TELEGRAM';

export interface SendMessageInput {
  deliveryId: string; // provider idempotency key로 사용
  channelType: ChannelType;
  credentials: Record<string, string>; // 복호화된 값. 로그 금지
  config: Record<string, unknown>; // 채널 설정(from, chatId, webhook 등)
  to: string[]; // 이메일 주소 / chat id 등 (webhook 채널은 비어 있을 수 있음)
  content: { subject?: string; text: string; html?: string };
  signal: AbortSignal; // timeout/취소
}

export type SendMessageResult =
  | { ok: true; providerMessageId?: string; raw?: unknown }
  | {
      ok: false;
      retryable: boolean;
      code: string;
      message: string;
      retryAfterMs?: number;
      raw?: unknown;
    };

export interface MessageProvider {
  send(input: SendMessageInput): Promise<SendMessageResult>;
}
```

### 설계 결정

- **예외 대신 결과 타입**: 어댑터는 네트워크/HTTP 오류를 `{ ok:false, retryable }`로 변환해 반환한다. Worker는 분기만 한다. 예상치 못한 throw는 Worker가 retryable로 간주.
- **분류 규칙(공통)**: 5xx/네트워크/타임아웃/429 → retryable (`Retry-After` 존중), 4xx(인증/검증) → non-retryable.
- Provider별 타입 차이는 `config`/`credentials` 안에 가두고, 각 어댑터가 zod로 자체 검증한다 (Channel 생성 시에도 같은 스키마 재사용).
- `credentials`는 Worker가 호출 직전 복호화하여 전달하고 어댑터는 저장/로깅하지 않는다.

## 등록 (확장성)

```ts
// apps/worker/src/providers/provider.registry.ts
const providers: Record<ChannelType, MessageProvider> = {
  EMAIL: new EmailProvider(),
  SLACK: new SlackProvider(),
  DISCORD: new DiscordProvider(),
  TELEGRAM: new TelegramProvider(),
};
```

- NestJS 토큰 `PROVIDERS`로 주입한 맵 하나만 사용한다. Provider 추가 = 어댑터 파일 + ChannelType 추가 + 맵 등록. 발송 로직(`DeliveryProcessor`)은 수정하지 않는다.
- ChannelType 추가는 Prisma enum 마이그레이션이 필요하다는 비용이 있다 (문자열 컬럼 + 앱 검증은 유연하지만 무결성이 약해 enum을 선택).

## Provider별 메모

| Provider       | 방식                         | Idempotency                                | 비고                    |
| -------------- | ---------------------------- | ------------------------------------------ | ----------------------- |
| Email (Resend) | REST `POST /emails`          | `Idempotency-Key` 헤더 지원 → `deliveryId` | 도메인 인증은 고객 책임 |
| Email (SMTP)   | `nodemailer`, 465/587/2525   | 미지원 → `deliveryId`로 만든 Message-ID만  | 내부 주소 접속 차단     |
| Slack          | Webhook / `chat.postMessage` | 미지원 → 중복 가능성 수용                  | 429 + `Retry-After`     |
| Discord        | Webhook / Bot API            | 미지원                                     | rate limit 헤더 존중    |
| Telegram       | Bot API `sendMessage`        | 미지원                                     | `retry_after` 필드      |

## 테스트

- 어댑터는 `fetch` 주입(또는 `undici` MockAgent)으로 단위 테스트. 공통 계약 테스트(`runProviderContractTests(provider)`)로 retryable 분류를 검증.
- Worker 테스트는 `FakeProvider`(성공/일시실패/영구실패 시나리오)로 수행.

### Email의 SMTP 방식

Email 채널의 `config.provider`가 `smtp`면 SMTP로, 없거나 `resend`면 Resend로 보낸다.

- 서버 주소는 사용자 입력이므로 모든 해석 결과가 공인 주소일 때만 접속한다. **접속에 쓰는 DNS 조회가 검사를 겸해서** rebinding이 통하지 않는다.
- 465는 접속부터 TLS, 587·2525는 STARTTLS를 요구한다.
- 발송 Timeout이 되면 연결을 끊는다.
- 4xx와 연결 문제는 재시도, 5xx, 인증 실패, 인증서 오류는 영구 실패다.
- 서버가 메일을 받은 뒤 응답이 끊기면 재시도로 **중복 발송될 수 있다**.
