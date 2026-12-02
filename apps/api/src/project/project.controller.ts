import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { type CreateProjectInput, createProjectSchema } from '@notifyhub/contracts';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { ProjectService } from './project.service.js';

@Controller('v1/projects')
@UseGuards(ClerkAuthGuard)
export class ProjectController {
  constructor(private readonly projects: ProjectService) {}

  @Post()
  create(
    @CurrentTenant() tenant: TenantContext,
    @Body({ schema: createProjectSchema }) body: CreateProjectInput,
  ) {
    return this.projects.create(tenant.organizationId, body);
  }

  @Get()
  list(@CurrentTenant() tenant: TenantContext) {
    return this.projects.list(tenant.organizationId);
  }
}
