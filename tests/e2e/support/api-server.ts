// E2E 검증용 서버: Clerk 가드만 헤더 기반 가짜 가드로 교체한다.
// (Clerk 토큰은 브라우저 로그인이 필요해서 자동화할 수 없다.)
// 나머지(ApiKeyGuard, 검증 파이프, 예외 필터, 서비스, DB)는 실제 코드를 그대로 사용한다.
// 사용(tests/ 에서, api 빌드 후): node e2e/support/api-server.ts   (PORT 환경 변수로 포트 지정, 기본 3020)

import { PrismaService } from '@naru/database';
import type { ExecutionContext } from '@nestjs/common';
import { type NestNodeApplication, NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../../apps/api/dist/app.module.js';
import { ClerkAuthGuard } from '../../../apps/api/dist/auth/clerk-auth.guard.js';
import { clerkOrgFrom, resolveTenant } from '../../../apps/api/dist/auth/tenant.js';

let prisma: PrismaService;
const fakeClerkGuard = {
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    const userId = request.headers['x-test-user'];

    if (!userId) {
      const { AppException } = await import('../../../apps/api/dist/common/app-exception.js');
      throw AppException.unauthorized('Missing x-test-user (e2e fake auth)');
    }

    // 실제 토큰의 조직 claim 모양을 만들어 진짜 파서를 거친다. x-test-token-version: 1 이면 v1 모양이다.
    const orgId = request.headers['x-test-org'];
    const role = request.headers['x-test-org-role'] ?? 'member';
    const claims =
      request.headers['x-test-token-version'] === '1'
        ? { org_id: orgId, org_role: `org:${role}` }
        : { o: orgId ? { id: orgId, rol: role } : undefined };

    request.tenant = await resolveTenant(prisma, String(userId), clerkOrgFrom(claims));

    return true;
  },
};

const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
  .overrideGuard(ClerkAuthGuard)
  .useValue(fakeClerkGuard)
  .compile();

// .env는 ConfigModule이 검증한 뒤 채우므로, Prisma 클라이언트는 DI에서 가져온다.
prisma = moduleRef.get(PrismaService);

const app = moduleRef.createNestApplication<NestNodeApplication>(new NodeAdapter());
// main.ts와 같은 본문 제한
app.useBodyParser('json', { limit: '2mb' });

const port = Number(process.env.PORT ?? 3020);

await app.listen(port);
console.log(`e2e API listening on :${port}`);
