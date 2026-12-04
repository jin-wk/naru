import type { INestApplication } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { ApiEnv } from './config/env.js';

/** 인증 방식 두 가지 모두 Authorization: Bearer 이지만 토큰 종류가 달라 이름을 나눠 문서화한다. */
export const SECURITY = { clerk: 'clerk', apiKey: 'apiKey' } as const;

export const SWAGGER_PATH = 'docs';

/** 운영 환경에서는 기본으로 끈다. SWAGGER_ENABLED=true|false 로 명시하면 그 값을 따른다. */
export function isSwaggerEnabled(config: ConfigService<ApiEnv, true>): boolean {
  const enabled = config.get('SWAGGER_ENABLED', { infer: true });

  return enabled ?? config.get('NODE_ENV', { infer: true }) !== 'production';
}

export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('NotifyHub API')
    .setDescription(
      [
        'Email, Slack, Discord, Telegram을 하나의 API로 발송하는 Notification Gateway.',
        '',
        '- 대시보드 API는 Clerk JWT, 메시지 API는 API Key(`nh_live_...`)를 사용합니다.',
        '- 에러 응답 형식: `{ "error": { "code", "message", "details", "requestId" } }`',
      ].join('\n'),
    )
    .setVersion('1')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Clerk 세션 토큰' },
      SECURITY.clerk,
    )
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', description: 'API Key (nh_live_...)' },
      SECURITY.apiKey,
    )
    .build();

  SwaggerModule.setup(SWAGGER_PATH, app, () => SwaggerModule.createDocument(app, config), {
    swaggerOptions: { persistAuthorization: false },
  });
}
