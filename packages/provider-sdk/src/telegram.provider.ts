import { httpFailure, isRecord, permanentFailure, postJson } from './http.js';
import type {
  MessageProvider,
  ProviderOptions,
  SendMessageInput,
  SendMessageResult,
} from './types.js';

const DEFAULT_BASE_URL = 'https://api.telegram.org';

export class TelegramProvider implements MessageProvider {
  private readonly baseUrl: string;

  constructor(options: ProviderOptions = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  }

  async send(input: SendMessageInput): Promise<SendMessageResult> {
    const botToken = input.credentials.botToken;
    const chatId = input.to[0] ?? input.config.chatId;

    if (!botToken) {
      return permanentFailure('INVALID_CHANNEL_CONFIG', 'Telegram channel requires a bot token');
    }

    if (typeof chatId !== 'string' || !chatId) {
      return permanentFailure('MISSING_RECIPIENT', 'Telegram delivery requires a chat id');
    }

    const text = input.content.subject
      ? `${input.content.subject}\n\n${input.content.text}`
      : input.content.text;

    const outcome = await postJson(
      `${this.baseUrl}/bot${botToken}/sendMessage`,
      { chat_id: chatId, text },
      {},
      input.signal,
    );

    if (outcome.kind === 'error') {
      return outcome.result;
    }

    if (outcome.status >= 200 && outcome.status < 300) {
      const messageId =
        isRecord(outcome.body) && isRecord(outcome.body.result)
          ? outcome.body.result.message_id
          : undefined;

      return {
        ok: true,
        providerMessageId: messageId === undefined ? undefined : String(messageId),
      };
    }

    return httpFailure('TELEGRAM', outcome.status, outcome.headers, outcome.body);
  }
}
