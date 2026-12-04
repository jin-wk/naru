import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type CreateChannelInput, ERROR_CODES } from '@notifyhub/contracts';
import { Prisma, PrismaService } from '@notifyhub/database';
import { CURRENT_KEY_VERSION, encryptJson } from '@notifyhub/shared';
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
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw AppException.conflict('A channel with this name already exists in the project');
      }

      throw error;
    }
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
