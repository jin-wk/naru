import { httpFailure, isRecord, permanentFailure, postJson } from './http.js';
import { SmtpProvider } from './smtp.provider.js';
import type {
  MessageProvider,
  ProviderOptions,
  SendMessageInput,
  SendMessageResult,
} from './types.js';

const DEFAULT_BASE_URL = 'https://api.resend.com';

export class EmailProvider implements MessageProvider {
  private readonly baseUrl: string;
  private readonly smtp: SmtpProvider;

  constructor(options: ProviderOptions = {}) {
    this.smtp = new SmtpProvider(options);
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  }

  async send(input: SendMessageInput): Promise<SendMessageResult> {
    // 방식이 없는 설정은 Resend다.
    if (input.config.provider === 'smtp') {
      return this.smtp.send(input);
    }

    const apiKey = input.credentials.apiKey;
    const from = input.config.from;

    if (!apiKey || typeof from !== 'string' || !from) {
      return permanentFailure('INVALID_CHANNEL_CONFIG', 'Email channel requires apiKey and from');
    }

    if (input.to.length === 0) {
      return permanentFailure('MISSING_RECIPIENT', 'Email delivery requires a recipient');
    }

    const outcome = await postJson(
      `${this.baseUrl}/emails`,
      {
        from,
        to: input.to,
        subject: input.content.subject ?? '(no subject)',
        text: input.content.text,
        ...(input.content.html ? { html: input.content.html } : {}),
      },
      {
        authorization: `Bearer ${apiKey}`,
        // 재시도·중복 요청에서도 Provider가 같은 발송으로 처리하도록 deliveryId를 사용한다.
        'idempotency-key': input.deliveryId,
      },
      input.signal,
    );

    if (outcome.kind === 'error') {
      return outcome.result;
    }

    if (outcome.status >= 200 && outcome.status < 300) {
      return {
        ok: true,
        providerMessageId:
          isRecord(outcome.body) && typeof outcome.body.id === 'string'
            ? outcome.body.id
            : undefined,
      };
    }

    return httpFailure('RESEND', outcome.status, outcome.headers, outcome.body);
  }
}
