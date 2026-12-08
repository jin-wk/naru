import { httpFailure, isRecord, permanentFailure, postJson } from './http.js';
import type {
  MessageProvider,
  ProviderOptions,
  SendMessageInput,
  SendMessageResult,
} from './types.js';

const DEFAULT_BASE_URL = 'https://discord.com/api/v10';

export class DiscordProvider implements MessageProvider {
  private readonly baseUrl: string;

  constructor(options: ProviderOptions = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  }

  async send(input: SendMessageInput): Promise<SendMessageResult> {
    const content = input.content.subject
      ? `**${input.content.subject}**\n${input.content.text}`
      : input.content.text;

    const { webhookUrl, botToken } = input.credentials;
    const channelId = input.config.channelId;

    if (webhookUrl) {
      return this.post(webhookUrl, content, {}, input.signal);
    }

    if (!botToken || typeof channelId !== 'string' || !channelId) {
      return permanentFailure(
        'INVALID_CHANNEL_CONFIG',
        'Discord channel requires a webhook or bot',
      );
    }

    return this.post(
      `${this.baseUrl}/channels/${encodeURIComponent(channelId)}/messages`,
      content,
      { authorization: `Bot ${botToken}` },
      input.signal,
    );
  }

  private async post(
    url: string,
    content: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<SendMessageResult> {
    const outcome = await postJson(url, { content }, headers, signal);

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

    return httpFailure('DISCORD', outcome.status, outcome.headers, outcome.body);
  }
}
