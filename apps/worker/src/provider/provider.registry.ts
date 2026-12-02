import { Injectable } from '@nestjs/common';
import type { ChannelType } from '@notifyhub/contracts';
import {
  DiscordProvider,
  EmailProvider,
  type MessageProvider,
  SlackProvider,
  TelegramProvider,
} from '@notifyhub/provider-sdk';

/** Provider 추가는 어댑터 구현과 이 맵 등록만으로 끝난다. 발송 로직은 수정하지 않는다. */
@Injectable()
export class ProviderRegistry {
  private readonly providers: Record<ChannelType, MessageProvider> = {
    EMAIL: new EmailProvider({ baseUrl: process.env.RESEND_BASE_URL }),
    SLACK: new SlackProvider({ baseUrl: process.env.SLACK_API_BASE_URL }),
    DISCORD: new DiscordProvider({ baseUrl: process.env.DISCORD_API_BASE_URL }),
    TELEGRAM: new TelegramProvider({ baseUrl: process.env.TELEGRAM_API_BASE_URL }),
  };

  get(type: ChannelType): MessageProvider {
    return this.providers[type];
  }
}
