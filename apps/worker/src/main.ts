import 'reflect-metadata';
import { createServer } from 'node:http';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { WorkerEnv } from './config/env.js';
import { WorkerModule } from './worker.module.js';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();

  const config = app.get<ConfigService<WorkerEnv, true>>(ConfigService);
  const port = config.get('WORKER_HEALTH_PORT', { infer: true });
  const server = createServer((_, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"status":"ok"}');
  });
  server.listen(port);

  console.log(`Worker started (health :${port})`);
}

void bootstrap();
