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
  // 종료 hook이 큐와 DB를 닫은 뒤에는 이 서버가 프로세스를 붙잡지 않게 한다. 컨테이너의 PID 1은 Nest가 다시 보내는 SIGTERM으로 죽지 않는다.
  server.unref();

  console.log(`Worker started (health :${port})`);
}

void bootstrap();
