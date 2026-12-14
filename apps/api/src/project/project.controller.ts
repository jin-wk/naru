import {
  type CreateProjectInput,
  createProjectSchema,
  type UpdateProjectInput,
  updateProjectSchema,
} from '@naru/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { SECURITY } from '../swagger.js';
import { ProjectService } from './project.service.js';

@ApiTags('Projects')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/projects')
@UseGuards(ClerkAuthGuard, RolesGuard)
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

  @ApiOperation({ summary: '프로젝트 이름 변경 (관리자)' })
  @Patch(':projectId')
  rename(
    @CurrentTenant() tenant: TenantContext,
    @Param('projectId') projectId: string,
    @Body({ schema: updateProjectSchema }) body: UpdateProjectInput,
  ) {
    return this.projects.rename(tenant, projectId, body);
  }

  @ApiOperation({ summary: '프로젝트 삭제 (관리자). 발송 이력은 남는다' })
  @Delete(':projectId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentTenant() tenant: TenantContext, @Param('projectId') projectId: string) {
    return this.projects.remove(tenant, projectId);
  }
}
