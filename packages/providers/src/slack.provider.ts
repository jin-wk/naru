import { httpFailure, isRecord, permanentFailure, postJson } from './http.js';
import type {
  MessageProvider,
  ProviderOptions,
  SendMessageInput,
  SendMessageResult,
} from './types.js';

const DEFAULT_BASE_URL = 'https://slack.com/api';

export class SlackProvider implements MessageProvider {
  private readonly baseUrl: string;

  constructor(options: ProviderOptions = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  }

  async send(input: SendMessageInput): Promise<SendMessageResult> {
    const text = input.content.subject
      ? `*${input.content.subject}*\n${input.content.text}`
      : input.content.text;

    const { webhookUrl, botToken } = input.credentials;

    if (webhookUrl) {
      return this.sendWebhook(webhookUrl, text, input.signal);
    }

    const channel = input.config.channel;

    if (!botToken || typeof channel !== 'string' || !channel) {
      return permanentFailure('INVALID_CHANNEL_CONFIG', 'Slack channel requires a webhook or bot');
    }

    return this.sendBot(botToken, channel, text, input.signal);
  }

  private async sendWebhook(
    webhookUrl: string,
    text: string,
    signal: AbortSignal,
  ): Promise<SendMessageResult> {
    const outcome = await postJson(webhookUrl, { text }, {}, signal);

    if (outcome.kind === 'error') {
      return outcome.result;
    }

    if (outcome.status >= 200 && outcome.status < 300) {
      return { ok: true };
    }

    return httpFailure('SLACK', outcome.status, outcome.headers, outcome.body);
  }

  private async sendBot(
    botToken: string,
    channel: string,
    text: string,
    signal: AbortSignal,
  ): Promise<SendMessageResult> {
    const outcome = await postJson(
      `${this.baseUrl}/chat.postMessage`,
      { channel, text },
      { authorization: `Bearer ${botToken}` },
      signal,
    );

    if (outcome.kind === 'error') {
      return outcome.result;
    }

    if (outcome.status < 200 || outcome.status >= 300) {
      return httpFailure('SLACK', outcome.status, outcome.headers, outcome.body);
    }

    // Slack Web API는 실패해도 HTTP 200으로 응답하고 본문의 ok 필드로 알린다.
    if (isRecord(outcome.body) && outcome.body.ok === true) {
      return {
        ok: true,
        providerMessageId: typeof outcome.body.ts === 'string' ? outcome.body.ts : undefined,
      };
    }

    const error = isRecord(outcome.body)
      ? String(outcome.body.error ?? 'unknown_error')
      : 'unknown';

    return {
      ok: false,
      retryable: error === 'ratelimited' || error === 'service_unavailable',
      code: `SLACK_${error.toUpperCase()}`,
      message: `Slack API error: ${error}`,
      rateLimited: error === 'ratelimited',
      raw: outcome.body,
    };
  }
}
