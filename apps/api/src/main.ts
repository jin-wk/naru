import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { AppModule } from './app.module.js';
import type { ApiEnv } from './config/env.js';
import { isSwaggerEnabled, SWAGGER_PATH, setupSwagger } from './swagger.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, new NodeAdapter());

  const config = app.get<ConfigService<ApiEnv, true>>(ConfigService);
  const swaggerEnabled = isSwaggerEnabled(config);

  // SIGTERM/SIGINT 때 onModuleDestroy가 호출되어 DB 연결을 정리한다.
  app.enableShutdownHooks();

  // 대량 발송(받는 사람 1000명) 본문이 기본 100KB를 넘을 수 있다. 라우트별로 줄 수 없어 전체에 적용한다.
  app.useBodyParser('json', { limit: '2mb' });

  app.enableCors({ origin: config.get('WEB_ORIGIN', { infer: true }) });

  if (swaggerEnabled) {
    setupSwagger(app);
  }

  const port = config.get('API_PORT', { infer: true });
  await app.listen(port);

  console.log(`API listening on :${port}`);

  if (swaggerEnabled) {
    console.log(`Swagger UI on http://localhost:${port}/${SWAGGER_PATH}`);
  }
}

void bootstrap();
