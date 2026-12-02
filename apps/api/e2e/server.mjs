// E2E 검증용 서버: Clerk 가드만 헤더 기반 가짜 가드로 교체한다.
// (Clerk 토큰은 브라우저 로그인이 필요해서 자동화할 수 없다.)
// 나머지(ApiKeyGuard, 검증 파이프, 예외 필터, 서비스, DB)는 실제 코드를 그대로 사용한다.
// 사용: node e2e/server.mjs   (PORT 환경 변수로 포트 지정, 기본 3020)

import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@notifyhub/database';
import { loadRootEnv } from '@notifyhub/shared';
import { AppModule } from '../dist/app.module.js';
import { ClerkAuthGuard } from '../dist/auth/clerk-auth.guard.js';
import { resolveTenant } from '../dist/auth/tenant.js';

// main.ts와 같은 순서: import가 모두 평가된 뒤에 .env를 로드한다.
loadRootEnv();

const prisma = new PrismaService();
const fakeClerkGuard = {
  async canActivate(context) {
    const request = context.switchToHttp().getRequest();
    const userId = request.headers['x-test-user'];

    if (!userId) {
      const { AppException } = await import('../dist/common/app-exception.js');
      throw AppException.unauthorized('Missing x-test-user (e2e fake auth)');
    }

    request.tenant = await resolveTenant(prisma, String(userId));

    return true;
  },
};

const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
  .overrideGuard(ClerkAuthGuard)
  .useValue(fakeClerkGuard)
  .compile();

const app = moduleRef.createNestApplication(new NodeAdapter());
const port = Number(process.env.PORT ?? 3020);

await app.listen(port);
console.log(`e2e API listening on :${port}`);
