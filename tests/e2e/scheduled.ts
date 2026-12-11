// 예약 발송 시나리오. reliability.ts가 만든 실행 환경(h)을 받아 쓴다.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildDeliveryJobId, SEND_JOB_NAME } from '@naru/contracts';
import type { Body, Harness } from './harness.ts';

const later = (ms: number) => new Date(Date.now() + ms).toISOString();

export async function scheduledScenarios(
  h: Pick<
    Harness,
    | 'call'
    | 'check'
    | 'prisma'
    | 'redis'
    | 'request'
    | 'sink'
    | 'sinkRequests'
    | 'slackQueue'
    | 'startWorker'
    | 'stop'
    | 'until'
  >,
) {
  let worker = await h.startWorker();
  const project = await h.call('/v1/projects', { body: { name: 'scheduled' } });
  const key = (await h.call(`/v1/projects/${project.id}/api-keys`, { body: { name: 's' } })).key;
  const channel = async (name: string) =>
    (
      await h.call('/v1/channels', {
        body: {
          projectId: project.id,
          type: 'SLACK',
          name,
          credentials: { webhookUrl: `${h.sink}/slack/ok/${name}` },
        },
      })
    ).id;
  const post = (body: unknown, idempotencyKey?: string) =>
    h.request('/v1/messages', {
      token: key,
      body,
      headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
    });
  const read = (id: string) => h.call(`/v1/messages/${id}`, { token: key });
  const dashboard = `/v1/projects/${project.id}/messages`;

  // 1. 범위 검사
  const main = await channel('sched-main');
  const target = { targets: [{ channelId: main }] };
  const past = await post({ text: 'x', scheduledAt: later(-1000), ...target });
  const far = await post({ text: 'x', scheduledAt: later(31 * 86_400_000), ...target });
  const malformed = await post({ text: 'x', scheduledAt: 'tomorrow', ...target });
  assert.deepEqual([past.status, far.status, malformed.status], [400, 400, 400]);
  assert.deepEqual(past.body.error.details[0].path, ['scheduledAt']);
  h.check('schedule validation', 'past, over 30 days and malformed -> 400');

  // 2. 예약 시각 전에는 보내지 않고, Valkey를 비워도 시각이 되면 보낸다.
  const body = { text: 'scheduled', scheduledAt: later(4000), ...target };
  const accepted = await post(body, 'sched-1');
  assert.equal(accepted.status, 202);
  const message = accepted.body;
  const scheduledAt = new Date(message.scheduledAt).getTime();
  assert.equal(message.scheduledAt, new Date(body.scheduledAt).toISOString());
  const [delivery] = message.deliveries;
  const [event] = await h.prisma.outboxEvent.findMany({ where: { aggregateId: delivery.id } });
  assert.equal(event.availableAt.getTime(), scheduledAt);

  const listed = async (state: string) =>
    (await h.call(`${dashboard}?state=${state}`)).data.map((item: Body) => item.id);
  assert.ok((await listed('scheduled')).includes(message.id));
  assert.ok(!(await listed('in_progress')).includes(message.id));

  await sleep(1500);
  await h.redis.flushdb();
  assert.equal((await h.sinkRequests('/slack/ok/sched-main')).length, 0);
  assert.equal((await read(message.id)).deliveries[0].status, 'PENDING');

  const [received] = await h.until('scheduled send', async () => {
    const requests = await h.sinkRequests('/slack/ok/sched-main');

    return requests.length > 0 && requests;
  });
  assert.ok(new Date(received.at).getTime() >= scheduledAt, 'sent before the scheduled time');
  await h.until('completed', async () => (await read(message.id)).status === 'COMPLETED');
  assert.equal((await h.sinkRequests('/slack/ok/sched-main')).length, 1);

  const replay = await post(body, 'sched-1');
  assert.deepEqual([replay.status, replay.body.id], [202, message.id]);
  h.check(
    'scheduled send',
    'held until the time across a Valkey flush, sent once, replay after the time -> 202',
  );

  // 3. 예약 시각 전에 같은 jobId의 작업이 큐에 들어와도 보내지 않는다(Valkey는 그대로 둔다).
  const earlyChannel = await channel('sched-early');
  const early = (
    await post({ text: 'early', scheduledAt: later(3000), targets: [{ channelId: earlyChannel }] })
  ).body;
  const earlyAt = new Date(early.scheduledAt).getTime();
  await h.slackQueue.add(
    SEND_JOB_NAME,
    { deliveryId: early.deliveries[0].id, organizationId: event.organizationId },
    { jobId: buildDeliveryJobId(early.deliveries[0].id, 0, 0) },
  );
  await sleep(1000);
  assert.equal((await h.sinkRequests('/slack/ok/sched-early')).length, 0);
  assert.equal((await read(early.id)).deliveries[0].status, 'PENDING');
  await h.until(
    'early job sent after the time',
    async () => (await read(early.id)).status === 'COMPLETED',
  );
  const earlyRequests = await h.sinkRequests('/slack/ok/sched-early');
  assert.equal(earlyRequests.length, 1);
  assert.ok(new Date(earlyRequests[0].at).getTime() >= earlyAt, 'sent before the scheduled time');
  h.check('early job', 'skipped before the time, sent once after it');

  // 4. 취소
  const cancelTarget = await channel('sched-cancel');
  const pending = (
    await post({
      text: 'cancel me',
      scheduledAt: later(60_000),
      targets: [{ channelId: cancelTarget }],
    })
  ).body;
  const canceled = await h.call(`/v1/messages/${pending.id}/cancel`, {
    token: key,
    method: 'POST',
  });
  assert.equal(canceled.status, 'CANCELED');
  assert.equal(canceled.deliveries[0].status, 'CANCELED');
  assert.equal(
    await h.prisma.outboxEvent.count({ where: { aggregateId: pending.deliveries[0].id } }),
    0,
  );
  const again = await h.request(`/v1/messages/${pending.id}/cancel`, {
    token: key,
    method: 'POST',
  });
  const immediate = await h.request(`/v1/messages/${message.id}/cancel`, {
    token: key,
    method: 'POST',
  });
  assert.deepEqual([again.status, immediate.status], [409, 409]);

  const viaDashboard = (
    await h.call(dashboard, { body: { text: 'd', scheduledAt: later(60_000), ...target } })
  ).id;
  assert.equal(
    (await h.call(`${dashboard}/${viaDashboard}/cancel`, { method: 'POST' })).status,
    'CANCELED',
  );
  h.check('cancel', 'API Key and dashboard, outbox removed, repeat and sent message -> 409');

  // 5. 먼 예약이 많아도 Reconciler가 유실된 발송을 찾는다
  const bulk = await channel('sched-bulk');
  const waiting = [];

  for (let i = 0; i < 3; i += 1) {
    const created = await post({
      text: `bulk ${i}`,
      scheduledAt: later(20 * 86_400_000),
      targets: Array.from({ length: 50 }, () => ({ channelId: bulk })),
    });
    waiting.push(created.body.id);
  }

  const usage = await h.call(`/v1/analytics/usage?projectId=${project.id}&range=24h`);
  assert.equal(usage.totals.scheduled, 150);
  assert.equal(usage.totals.inProgress, 0);

  await h.stop(worker);
  const lost = (await post({ text: 'lost', targets: [{ channelId: main }] })).body;
  assert.ok((await listed('in_progress')).includes(lost.id), 'an unscheduled PENDING message');
  await h.prisma.outboxEvent.deleteMany({ where: { aggregateId: lost.deliveries[0].id } });
  await h.prisma.delivery.updateMany({
    where: { messageId: { in: waiting } },
    data: { updatedAt: new Date(Date.now() - 3_600_000) },
  });
  await h.prisma.delivery.updateMany({
    where: { messageId: lost.id },
    data: { updatedAt: new Date(Date.now() - 600_000) },
  });
  worker = await h.startWorker();
  await h.until(
    'lost delivery republished',
    async () => (await read(lost.id)).status === 'COMPLETED',
  );
  h.check('reconciler', '150 far-future deliveries do not block a lost one; counted as scheduled');

  for (const id of waiting) {
    await h.call(`/v1/messages/${id}/cancel`, { token: key, method: 'POST' });
  }

  await h.stop(worker);
}
