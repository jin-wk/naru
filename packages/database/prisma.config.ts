import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// 마이그레이션은 direct URL 사용 (Neon pooler 우회). 런타임은 DATABASE_URL + pg adapter.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? '' },
});
