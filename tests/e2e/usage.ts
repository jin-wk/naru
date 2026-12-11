// 월 발송 상한 시나리오. 다른 시나리오의 조직과 섞이지 않도록 별도 사용자(= 별도 조직)로 진행한다.
import assert from 'node:assert/strict';
import type { Harness } from './harness.ts';

const LATER = () => new Date(Date.now() + 3_600_000).toISOString();

export async function usageScenarios(
  h: Pick<
    Harness,
    'call' | 'check' | 'prisma' | 'request' | 'sink' | 'startWorker' | 'stop' | 'until'
  >,
) {
  const worker = await h.startWorker();
  const as = { 'x-test-user': 'usage-user' };
  const project = await h.call('/v1/projects', { body: { name: 'usage' }, headers: as });
  const key = (
    await h.call(`/v1/projects/${project.id}/api-keys`, { body: { name: 'u' }, headers: as })
  ).key;
  const channelId = (
    await h.call('/v1/channels', {
      headers: as,
      body: {
        projectId: project.id,
        type: 'SLACK',
        name: 'usage',
        credentials: { webhookUrl: `${h.sink}/slack/ok/usage` },
      },
    })
  ).id;
  // 대량 발송은 Slack을 받지 않는다. 같은 sink로 가는 Telegram 채널을 따로 쓴다.
  const batchChannelId = (
    await h.call('/v1/channels', {
      headers: as,
      body: {
        projectId: project.id,
        type: 'TELEGRAM',
        name: 'usage-batch',
        credentials: { botToken: 'usage' },
        config: { chatId: 'c' },
      },
    })
  ).id;
  const { organizationId } = await h.prisma.project.findUniqueOrThrow({
    where: { id: project.id },
  });
  const setLimit = (monthlyDeliveryLimit: number | null) =>
    h.prisma.organization.update({ where: { id: organizationId }, data: { monthlyDeliveryLimit } });
  const used = async () => (await h.call('/v1/usage', { token: key })).used;
  const send = (
    extra: object = {},
    idempotencyKey?: string,
    targets: { channelId: string; to?: string }[] = [{ channelId }],
  ) =>
    h.request('/v1/messages', {
      token: key,
      body: { text: 'u', targets, ...extra },
      headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
    });
  const batch = (count: number, extra: object = {}, idempotencyKey?: string) =>
    h.request('/v1/batches', {
      token: key,
      body: {
        channelId: batchChannelId,
        text: 'u',
        recipients: Array.from({ length: count }, (_, index) => ({ to: `r${index}` })),
        ...extra,
      },
      headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
    });
  const messages = () => h.prisma.message.count({ where: { projectId: project.id } });

  // 1. 상한 5: Delivery 수로 센다. 5번째까지 받고 6번째는 거절한다.
  await setLimit(5);
  const singles = [await send(), await send(), await send()];
  const double = await send({}, undefined, [
    { channelId, to: 'a' },
    { channelId, to: 'b' },
  ]);

  assert.deepEqual(
    [...singles, double].map((r) => r.status),
    [202, 202, 202, 202],
  );
  assert.equal(await used(), 5);

  const before = await messages();
  const over = await send({}, 'u-1');

  assert.equal(over.status, 403);
  assert.equal(over.body.error.code, 'USAGE_LIMIT_EXCEEDED');
  const { resetsAt, ...counts } = over.body.error.details;

  assert.deepEqual(counts, { limit: 5, used: 5, requested: 1 });
  assert.ok(new Date(resetsAt) > new Date());
  assert.equal(await messages(), before);
  h.check(
    'usage limit',
    'counted deliveries (3 + 2), the 6th was rejected with 403 and created nothing',
  );

  // 2. 거절은 Idempotency-Key도 남기지 않는다. 상한이 풀리면 같은 키로 보낼 수 있다.
  await setLimit(10);
  const retried = await send({}, 'u-1');

  assert.equal(retried.status, 202);
  assert.equal(await used(), 6);
  h.check(
    'usage idempotency',
    'a rejected request left no key; the same key succeeded after the limit was raised',
  );

  // 3. Batch는 받는 사람 수만큼 한꺼번에 센다. 넘으면 하나도 받지 않는다.
  const tooBig = await batch(5);
  const fits = await batch(4);

  assert.equal(tooBig.status, 403);
  assert.deepEqual([tooBig.body.error.details.requested, tooBig.body.error.details.used], [5, 6]);
  assert.equal(fits.status, 202);
  assert.equal(await used(), 10);
  h.check('usage batch', '5 recipients over the remaining 4 -> 403, 4 recipients accepted');

  // 4. 동시 요청이 상한을 넘기지 못한다.
  await setLimit(20);
  const results = await Promise.all(Array.from({ length: 15 }, () => send()));
  const accepted = results.filter((result) => result.status === 202).length;

  assert.equal(accepted, 10);
  assert.equal(results.filter((result) => result.status === 403).length, 5);
  assert.equal(await used(), 20);
  h.check(
    'usage concurrency',
    '15 concurrent sends with 10 left -> exactly 10 accepted, counter at 20',
  );

  // 5. 예약을 취소하면 사용량을 돌려준다(메시지, Batch 모두).
  await setLimit(100);
  const scheduled = await send({ scheduledAt: LATER() });

  assert.equal(await used(), 21);
  await h.call(`/v1/messages/${scheduled.body.id}/cancel`, { token: key, body: {} });
  assert.equal(await used(), 20);

  const scheduledBatch = await batch(7, { scheduledAt: LATER() });

  assert.equal(await used(), 27);
  await h.call(`/v1/batches/${scheduledBatch.body.id}/cancel`, { token: key, body: {} });
  assert.equal(await used(), 20);
  h.check('usage refund', 'canceling a scheduled message and batch returned 1 and 7');

  // 6. 조회, 그리고 다른 조직은 영향받지 않는다.
  const usage = await h.call('/v1/usage', { token: key });

  assert.deepEqual(
    { used: usage.used, limit: usage.limit, period: usage.period },
    { used: 20, limit: 100, period: new Date().toISOString().slice(0, 7) },
  );
  assert.equal(await h.prisma.usageCounter.count({ where: { organizationId } }), 1);
  h.check('usage report', 'GET /v1/usage returns period, used, limit and the reset time');

  await h.until(
    'usage deliveries to settle',
    async () =>
      (await h.prisma.delivery.count({
        where: {
          message: { projectId: project.id },
          status: { notIn: ['SENT', 'FAILED', 'CANCELED'] },
        },
      })) === 0,
  );
  await h.stop(worker);
}
