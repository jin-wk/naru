import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client.js';

export * from './batch.js';
export * from './generated/client.js';
export * from './messaging.js';
export * from './usage.js';

function createAdapter(connectionString: string | undefined): PrismaPg {
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set');
  }

  return new PrismaPg({ connectionString });
}

/**
 * Nest 앱(API, Worker)이 DI 토큰으로 쓰는 클라이언트.
 * 연결 문자열은 인스턴스 생성 시점에 읽는다. ESM에서는 import가 먼저 평가되므로
 * 모듈 최상단에서 process.env를 읽으면 .env 로딩 전에 비어 있을 수 있다.
 */
export class PrismaService extends PrismaClient {
  constructor(connectionString = process.env.DATABASE_URL) {
    super({ adapter: createAdapter(connectionString) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

export function createPrismaClient(connectionString = process.env.DATABASE_URL): PrismaClient {
  return new PrismaClient({ adapter: createAdapter(connectionString) });
}
export * from './webhook-events.js';
