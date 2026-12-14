// E2E 실행. 실제 API와 Worker를 띄우고, Provider 대신 로컬 sink로 보내며 시나리오를 차례로 확인한다.
// 개발 중인 데이터와 섞이지 않도록 전용 DB(*_e2e)와 Valkey DB 1을 쓰며, 시작할 때 둘 다 비운다.
//
// 준비:
//   docker compose exec -T postgres createdb -U naru naru_e2e
//   U=postgresql://naru:naru@localhost:5433/naru_e2e
//   DATABASE_URL=$U DIRECT_URL=$U pnpm --filter @naru/database exec prisma migrate deploy
// 실행(루트에서, 빌드 포함): pnpm e2e
//
// 구성:
//   scenarios/  확인하는 내용
//   support/    실행 환경, 테스트용 API 서버, Provider를 흉내 내는 sink
import assert from 'node:assert/strict';
import { analyticsScenarios } from './scenarios/analytics.ts';
import { apiRateLimitScenarios } from './scenarios/api-rate-limit.ts';
import { batchScenarios } from './scenarios/batch.ts';
import { campaignScenarios } from './scenarios/campaign.ts';
import { channelScenarios } from './scenarios/channels.ts';
import { circuitBreakerScenarios } from './scenarios/circuit-breaker.ts';
import { dashboardMessageScenarios } from './scenarios/dashboard-messages.ts';
import { deliveryRecoveryScenarios } from './scenarios/delivery-recovery.ts';
import { idempotencyScenarios } from './scenarios/idempotency.ts';
import { manualRetryScenarios } from './scenarios/manual-retry.ts';
import { projectScenarios } from './scenarios/projects.ts';
import { providerRateLimitScenario } from './scenarios/provider-rate-limit.ts';
import { roleScenarios } from './scenarios/roles.ts';
import { scheduledScenarios } from './scenarios/scheduled.ts';
import { smtpScenarios } from './scenarios/smtp.ts';
import { templateScenarios } from './scenarios/templates.ts';
import { usageScenarios } from './scenarios/usage.ts';
import { webhookScenarios } from './scenarios/webhooks.ts';
import { createHarness, type Harness } from './support/harness.ts';
import { createMessaging } from './support/messaging.ts';

const h = createHarness();

try {
  await h.boot();
  await reliabilityScenarios(h);
  await featureScenarios(h);
  await everythingFinished(h);
  console.log(`\nAll scenarios passed (logs: ${h.logDir})`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await h.close();
}

/** 발송 안정성. 한 프로젝트와 Worker를 이어서 쓰므로 순서를 바꾸지 않는다. */
async function reliabilityScenarios(h: Harness) {
  const messaging = await createMessaging(h);

  let worker = await deliveryRecoveryScenarios(h, messaging);
  await idempotencyScenarios(h, messaging);
  await manualRetryScenarios(h, messaging);
  await h.stop(worker);

  worker = await circuitBreakerScenarios(h, messaging);
  await providerRateLimitScenario(h, messaging);
  await h.stop(worker);
}

/** 기능별 시나리오. 각자 필요한 프로젝트와 Worker를 만든다. */
async function featureScenarios(h: Harness) {
  await webhookScenarios(h);
  await smtpScenarios(h);
  await dashboardMessageScenarios(h);
  await templateScenarios(h);
  await analyticsScenarios(h);
  await scheduledScenarios(h);
  await batchScenarios(h);
  await campaignScenarios(h);
  await usageScenarios(h);
  await apiRateLimitScenarios(h);
  await channelScenarios(h);
  await projectScenarios(h);
  await roleScenarios(h);
}

/** 모든 시나리오가 끝난 뒤 처리 중으로 남은 것이 없어야 한다. */
async function everythingFinished({ prisma, check }: Harness) {
  const unfinished = await prisma.delivery.count({
    where: { status: { notIn: ['SENT', 'FAILED', 'CANCELED'] } },
  });

  assert.equal(unfinished, 0);
  check('all deliveries', 'terminal');

  const openWebhooks = await prisma.webhookEvent.count({
    where: { status: { notIn: ['DELIVERED', 'FAILED'] } },
  });

  assert.equal(openWebhooks, 0);
  check('all webhook events', 'terminal');
}
