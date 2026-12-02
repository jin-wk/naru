import { loadRootEnv } from '@notifyhub/shared';

loadRootEnv();

import 'reflect-metadata';
import { createServer } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();

  const port = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
  const server = createServer((_, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"status":"ok"}');
  });
  server.listen(port);

  console.log(`Worker started (health :${port})`);
}

void bootstrap();
