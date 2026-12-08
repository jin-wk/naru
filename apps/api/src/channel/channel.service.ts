import {
  type CreateChannelInput,
  createChannelSchema,
  ERROR_CODES,
  type UpdateChannelInput,
} from '@naru/contracts';
import { type Channel, Prisma, PrismaService } from '@naru/database';
import {
  assertSmtpTarget,
  CURRENT_KEY_VERSION,
  decryptJson,
  encryptJson,
  WebhookTargetError,
} from '@naru/shared';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../common/app-exception.js';
import { assertProjectInOrganization } from '../common/project.js';
import type { ApiEnv } from '../config/env.js';

const ALLOWED_WEBHOOK_HOSTS: Partial<Record<CreateChannelInput['type'], string[]>> = {
  SLACK: ['hooks.slack.com'],
  DISCORD: ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com'],
};

const PUBLIC_FIELDS = {
  id: true,
  projectId: true,
  type: true,
  name: true,
  config: true,
  maxAttempts: true,
  enabled: true,
  createdAt: true,
} as const;

@Injectable()
export class ChannelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<ApiEnv, true>,
  ) {}

  async create(organizationId: string, input: CreateChannelInput) {
    await assertProjectInOrganization(this.prisma, organizationId, input.projectId);

    this.assertWebhookHost(input);
    await this.assertSmtpChannel(input);

    try {
      return await this.prisma.channel.create({
        data: {
          organizationId,
          projectId: input.projectId,
          type: input.type,
          name: input.name,
          config: input.config,
          credentialsEnc: new Uint8Array(encryptJson(input.credentials)),
          keyVersion: CURRENT_KEY_VERSION,
        },
        select: PUBLIC_FIELDS,
      });
    } catch (error) {
      throw toNameConflict(error);
    }
  }

  async update(organizationId: string, channelId: string, input: UpdateChannelInput) {
    const channel = await this.findActive(organizationId, channelId);
    const { name, enabled, maxAttempts } = input;
    const secrets =
      input.config || input.credentials ? await this.replaceSettings(channel, input) : {};

    try {
      return await this.prisma.channel.update({
        where: { id: channel.id },
        data: { name, enabled, maxAttempts, ...secrets },
        select: PUBLIC_FIELDS,
      });
    } catch (error) {
      throw toNameConflict(error);
    }
  }

  /**
   * 발송 이력이 채널을 참조하므로 표시만 한다. 같은 이름을 다시 쓸 수 있도록 이름을 바꿔 둔다.
   * 대기 중인 Delivery는 Worker가 보내지 않고 FAILED로 끝낸다.
   */
  async remove(organizationId: string, channelId: string): Promise<void> {
    const channel = await this.findActive(organizationId, channelId);

    await this.prisma.channel.update({
      where: { id: channel.id },
      data: {
        deletedAt: new Date(),
        enabled: false,
        name: `${channel.name} (deleted ${channel.id})`,
      },
    });
  }

  private async findActive(organizationId: string, channelId: string): Promise<Channel> {
    const channel = await this.prisma.channel.findFirst({
      where: { id: channelId, organizationId, deletedAt: null },
    });

    if (!channel) {
      throw AppException.notFound('Channel not found');
    }

    return channel;
  }

  /** 바꾼 뒤의 모습이 생성 규칙을 만족하는지 검사한다. 보내지 않은 쪽은 기존 값을 쓴다. */
  private async replaceSettings(channel: Channel, input: UpdateChannelInput) {
    const parsed = createChannelSchema.safeParse({
      projectId: channel.projectId,
      type: channel.type,
      name: input.name ?? channel.name,
      config: input.config ?? channel.config,
      credentials: input.credentials ?? decryptJson(channel.credentialsEnc, channel.keyVersion),
    });

    if (!parsed.success) {
      throw AppException.validation(
        'Invalid credentials or config for this channel type',
        parsed.error.issues.map(({ path, message }) => ({ path: path.map(String), message })),
      );
    }

    // 서버 주소는 config에 있으므로 자격 증명을 바꾸지 않아도 검사한다.
    await this.assertSmtpChannel(parsed.data);

    if (!input.credentials) {
      return { config: parsed.data.config };
    }

    this.assertWebhookHost(parsed.data);

    return {
      config: parsed.data.config,
      credentialsEnc: new Uint8Array(encryptJson(parsed.data.credentials)),
      keyVersion: CURRENT_KEY_VERSION,
    };
  }

  async list(organizationId: string, projectId: string) {
    await assertProjectInOrganization(this.prisma, organizationId, projectId);

    const data = await this.prisma.channel.findMany({
      where: { organizationId, projectId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: PUBLIC_FIELDS,
    });

    return { data };
  }

  /** 잘못된 서버를 일찍 알려준다. Worker가 접속할 때 다시 검사한다. */
  private async assertSmtpChannel({ type, config }: CreateChannelInput): Promise<void> {
    if (type !== 'EMAIL' || config.provider !== 'smtp') {
      return;
    }

    try {
      await assertSmtpTarget(config.host, config.port, {
        allowPrivate: this.config.get('ALLOW_PRIVATE_SMTP_HOSTS', { infer: true }),
      });
    } catch (error) {
      if (error instanceof WebhookTargetError) {
        throw AppException.validation(error.message, [
          { path: ['config', 'host'], message: error.message },
        ]);
      }

      throw error;
    }
  }

  /** 임의 URL로 서버가 요청을 보내지 않도록 웹훅 호스트를 제한한다(SSRF 완화). */
  private assertWebhookHost(input: CreateChannelInput): void {
    const allowedHosts = ALLOWED_WEBHOOK_HOSTS[input.type];

    if (!allowedHosts || !('webhookUrl' in input.credentials)) {
      return;
    }

    if (this.config.get('ALLOW_CUSTOM_WEBHOOK_HOSTS', { infer: true })) {
      return;
    }

    const url = new URL(input.credentials.webhookUrl);

    if (url.protocol !== 'https:' || !allowedHosts.includes(url.hostname)) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        `Webhook URL host must be one of: ${allowedHosts.join(', ')}`,
        HttpStatus.BAD_REQUEST,
      );
    }
  }
}

function toNameConflict(error: unknown): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return AppException.conflict('A channel with this name already exists in the project');
  }

  return error;
}
