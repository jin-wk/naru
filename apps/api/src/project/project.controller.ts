import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type CreateProjectInput, createProjectSchema } from '@notifyhub/contracts';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { SECURITY } from '../swagger.js';
import { ProjectService } from './project.service.js';

@ApiTags('Projects')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/projects')
@UseGuards(ClerkAuthGuard)
export class ProjectController {
  constructor(private readonly projects: ProjectService) {}

  @ApiOperation({ summary: '프로젝트 생성' })
  @Post()
  create(
    @CurrentTenant() tenant: TenantContext,
    @Body({ schema: createProjectSchema }) body: CreateProjectInput,
  ) {
    return this.projects.create(tenant.organizationId, body);
  }

  @ApiOperation({ summary: '프로젝트 목록' })
  @Get()
  list(@CurrentTenant() tenant: TenantContext) {
    return this.projects.list(tenant.organizationId);
  }
}
