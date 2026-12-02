import { loadRootEnv } from '@notifyhub/shared';

loadRootEnv();

import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, new NodeAdapter());

  app.enableCors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173' });

  const port = Number(process.env.API_PORT ?? 3000);
  await app.listen(port);

  console.log(`API listening on :${port}`);
}

void bootstrap();
