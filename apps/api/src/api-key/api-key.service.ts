import { Injectable } from '@nestjs/common';
import type { CreateApiKeyInput } from '@notifyhub/contracts';
import { PrismaService } from '@notifyhub/database';
import { AppException } from '../common/app-exception.js';
import { assertProjectInOrganization } from '../common/project.js';
import { generateApiKey } from './api-key.util.js';

const PUBLIC_FIELDS = {
  id: true,
  name: true,
  prefix: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
} as const;

@Injectable()
export class ApiKeyService {
  constructor(private readonly prisma: PrismaService) {}

  async create(organizationId: string, projectId: string, input: CreateApiKeyInput) {
    await assertProjectInOrganization(this.prisma, organizationId, projectId);

    const generated = generateApiKey();

    const apiKey = await this.prisma.apiKey.create({
      data: {
        organizationId,
        projectId,
        name: input.name,
        prefix: generated.prefix,
        secretHash: generated.secretHash,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      },
      select: PUBLIC_FIELDS,
    });

    // 원문 키는 이 응답에서만 확인할 수 있다.
    return { ...apiKey, key: generated.key };
  }

  async list(organizationId: string, projectId: string) {
    await assertProjectInOrganization(this.prisma, organizationId, projectId);

    const data = await this.prisma.apiKey.findMany({
      where: { organizationId, projectId },
      orderBy: { createdAt: 'desc' },
      select: PUBLIC_FIELDS,
    });

    return { data };
  }

  async revoke(organizationId: string, projectId: string, apiKeyId: string) {
    const { count } = await this.prisma.apiKey.updateMany({
      where: { id: apiKeyId, organizationId, projectId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    if (count === 0) {
      throw AppException.notFound('API key not found');
    }
  }
}
