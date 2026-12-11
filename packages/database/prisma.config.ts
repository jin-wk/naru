import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { defineConfig } from 'prisma/config';

// Prisma는 이 패키지 폴더에서 실행되므로 루트 .env 경로를 직접 지정한다. 이미 설정된 환경 변수가 우선한다.
config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

// 마이그레이션은 DIRECT_URL(풀러를 거치지 않는 연결) 사용. 런타임은 DATABASE_URL + pg adapter.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? '' },
});
