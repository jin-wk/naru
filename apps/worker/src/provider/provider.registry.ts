import type { ChannelType } from '@naru/contracts';
import {
  DiscordProvider,
  EmailProvider,
  type MessageProvider,
  SlackProvider,
  TelegramProvider,
} from '@naru/provider-sdk';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { WorkerEnv } from '../config/env.js';

/** Provider 추가는 어댑터 구현과 이 맵 등록만으로 끝난다. 발송 로직은 수정하지 않는다. */
@Injectable()
export class ProviderRegistry {
  private readonly providers: Record<ChannelType, MessageProvider>;

  constructor(config: ConfigService<WorkerEnv, true>) {
    this.providers = {
      EMAIL: new EmailProvider({
        baseUrl: config.get('RESEND_BASE_URL', { infer: true }),
        allowPrivateSmtpHosts: config.get('ALLOW_PRIVATE_SMTP_HOSTS', { infer: true }),
      }),
      SLACK: new SlackProvider({ baseUrl: config.get('SLACK_API_BASE_URL', { infer: true }) }),
      DISCORD: new DiscordProvider({
        baseUrl: config.get('DISCORD_API_BASE_URL', { infer: true }),
      }),
      TELEGRAM: new TelegramProvider({
        baseUrl: config.get('TELEGRAM_API_BASE_URL', { infer: true }),
      }),
    };
  }

  get(type: ChannelType): MessageProvider {
    return this.providers[type];
  }
}
