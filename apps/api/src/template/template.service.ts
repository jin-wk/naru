import { Injectable } from '@nestjs/common';
import {
  type CreateTemplateInput,
  MAX_VARIABLES,
  type UpdateTemplateInput,
} from '@notifyhub/contracts';
import { Prisma, PrismaService } from '@notifyhub/database';
import { extractVariables } from '@notifyhub/shared';
import { AppException } from '../common/app-exception.js';
import { assertProjectInOrganization } from '../common/project.js';

const PUBLIC_FIELDS = {
  id: true,
  projectId: true,
  name: true,
  subject: true,
  body: true,
  variables: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.TemplateSelect;

@Injectable()
export class TemplateService {
  constructor(private readonly prisma: PrismaService) {}

  async create(organizationId: string, input: CreateTemplateInput) {
    await assertProjectInOrganization(this.prisma, organizationId, input.projectId);

    try {
      return await this.prisma.template.create({
        data: {
          organizationId,
          projectId: input.projectId,
          name: input.name,
          subject: input.subject || null,
          body: input.body,
          variables: toVariables(input.subject, input.body),
        },
        select: PUBLIC_FIELDS,
      });
    } catch (error) {
      throw toNameConflict(error);
    }
  }

  async list(organizationId: string, projectId: string) {
    await assertProjectInOrganization(this.prisma, organizationId, projectId);

    const data = await this.prisma.template.findMany({
      where: { organizationId, projectId },
      orderBy: { createdAt: 'desc' },
      select: PUBLIC_FIELDS,
    });

    return { data };
  }

  async update(organizationId: string, templateId: string, input: UpdateTemplateInput) {
    const current = await this.prisma.template.findFirst({
      where: { id: templateId, organizationId, project: { deletedAt: null } },
    });

    if (!current) {
      throw AppException.notFound('Template not found');
    }

    const subject = input.subject === undefined ? current.subject : input.subject || null;
    const body = input.body ?? current.body;

    try {
      // 변수 목록은 읽은 값으로 계산하므로, 그 사이에 바뀌었으면 덮어쓰지 않는다.
      const [updated] = await this.prisma.template.updateManyAndReturn({
        where: { id: templateId, version: current.version },
        data: {
          name: input.name,
          subject,
          body,
          variables: toVariables(subject, body),
          version: { increment: 1 },
        },
        select: PUBLIC_FIELDS,
      });

      if (!updated) {
        throw AppException.conflict('The template was changed at the same time; try again');
      }

      return updated;
    } catch (error) {
      throw toNameConflict(error);
    }
  }

  /** 보낸 메시지는 치환된 본문을 따로 저장하므로 템플릿은 완전히 지운다. */
  async remove(organizationId: string, templateId: string): Promise<void> {
    const { count } = await this.prisma.template.deleteMany({
      where: { id: templateId, organizationId, project: { deletedAt: null } },
    });

    if (count === 0) {
      throw AppException.notFound('Template not found');
    }
  }
}

/** 발송 때 받을 수 있는 개수보다 변수가 많은 템플릿은 보낼 방법이 없으므로 저장하지 않는다. */
function toVariables(subject: string | null | undefined, body: string): string[] {
  const variables = extractVariables(subject, body);

  if (variables.length > MAX_VARIABLES) {
    throw AppException.validation(`A template can use at most ${MAX_VARIABLES} variables`);
  }

  return variables;
}

function toNameConflict(error: unknown): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return AppException.conflict('A template with this name already exists in the project');
  }

  return error;
}
