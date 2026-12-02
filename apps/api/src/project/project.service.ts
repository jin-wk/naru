import { Injectable } from '@nestjs/common';
import type { CreateProjectInput } from '@notifyhub/contracts';
import { Prisma, PrismaService } from '@notifyhub/database';
import { AppException } from '../common/app-exception.js';

@Injectable()
export class ProjectService {
  constructor(private readonly prisma: PrismaService) {}

  async create(organizationId: string, input: CreateProjectInput) {
    try {
      return await this.prisma.project.create({
        data: { organizationId, name: input.name },
        select: { id: true, name: true, createdAt: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw AppException.conflict('A project with this name already exists');
      }

      throw error;
    }
  }

  async list(organizationId: string) {
    const data = await this.prisma.project.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, createdAt: true },
    });

    return { data };
  }
}
