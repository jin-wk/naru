import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CreateTemplateInput,
  createTemplateSchema,
  listTemplatesQuerySchema,
  type UpdateTemplateInput,
  updateTemplateSchema,
} from '@notifyhub/contracts';
import { CurrentTenant } from '../auth/auth.decorators.js';
import type { TenantContext } from '../auth/auth.types.js';
import { ClerkAuthGuard } from '../auth/clerk-auth.guard.js';
import { SECURITY } from '../swagger.js';
import { TemplateService } from './template.service.js';

@ApiTags('Templates')
@ApiBearerAuth(SECURITY.clerk)
@Controller('v1/templates')
@UseGuards(ClerkAuthGuard)
export class TemplateController {
  constructor(private readonly templates: TemplateService) {}

  @ApiOperation({ summary: '템플릿 생성' })
  @Post()
  @HttpCode(201)
  create(
    @CurrentTenant() tenant: TenantContext,
    @Body({ schema: createTemplateSchema }) body: CreateTemplateInput,
  ) {
    return this.templates.create(tenant.organizationId, body);
  }

  @ApiOperation({ summary: '프로젝트의 템플릿 목록' })
  @Get()
  list(
    @CurrentTenant() tenant: TenantContext,
    @Query({ schema: listTemplatesQuerySchema }) query: { projectId: string },
  ) {
    return this.templates.list(tenant.organizationId, query.projectId);
  }

  @ApiOperation({ summary: '템플릿 수정 (version 증가)' })
  @Patch(':templateId')
  update(
    @CurrentTenant() tenant: TenantContext,
    @Param('templateId') templateId: string,
    @Body({ schema: updateTemplateSchema }) body: UpdateTemplateInput,
  ) {
    return this.templates.update(tenant.organizationId, templateId, body);
  }

  @ApiOperation({ summary: '템플릿 삭제 (보낸 메시지의 내용은 남는다)' })
  @Delete(':templateId')
  @HttpCode(204)
  remove(@CurrentTenant() tenant: TenantContext, @Param('templateId') templateId: string) {
    return this.templates.remove(tenant.organizationId, templateId);
  }
}
