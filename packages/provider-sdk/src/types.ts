import type { ChannelType } from '@naru/contracts';

export interface SendMessageInput {
  deliveryId: string;
  channelType: ChannelType;
  credentials: Record<string, string>;
  config: Record<string, unknown>;
  to: string[];
  content: { subject?: string; text: string; html?: string };
  signal: AbortSignal;
}

export type SendMessageResult =
  | { ok: true; providerMessageId?: string; raw?: unknown }
  | {
      ok: false;
      retryable: boolean;
      code: string;
      message: string;
      retryAfterMs?: number;
      /** Provider가 발송 한도 초과로 거절함. 상대 장애와 구분한다 */
      rateLimited?: boolean;
      raw?: unknown;
    };

export interface MessageProvider {
  send(input: SendMessageInput): Promise<SendMessageResult>;
}

export interface ProviderOptions {
  /** 테스트용 mock 서버 등으로 API 기본 주소를 바꿀 때 사용한다. */
  baseUrl?: string;
  /** 로컬 개발·테스트용: SMTP의 내부 주소, 임의 포트, 평문 접속을 허용한다. */
  allowPrivateSmtpHosts?: boolean;
}
