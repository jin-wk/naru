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
