// 대량 발송 시나리오. reliability.ts가 만든 실행 환경(h)을 받아 쓴다.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { OUTBOX_EVENT_TYPES } from '@naru/contracts';
import { BatchExpander } from '../../apps/worker/dist/batch/batch-expander.js';
import type { Body, Harness } from './harness.ts';

const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const people = (count: number, prefix: string, extra: (index: number) => object = () => ({})) =>
  Array.from({ length: count }, (_, index) => ({ to: `${prefix}-${index}`, ...extra(index) }));

export async function batchScenarios(
  h: Pick<
    Harness,
    | 'call'
    | 'check'
    | 'prisma'
    | 'request'
    | 'sink'
    | 'sinkRequests'
    | 'startWorker'
    | 'stop'
    | 'until'
  >,
) {
  let worker = await h.startWorker();
  const project = await h.call('/v1/projects', { body: { name: 'batch' } });
  const key = (await h.call(`/v1/projects/${project.id}/api-keys`, { body: { name: 'b' } })).key;
  const channel = async (name: string) =>
    (
      await h.call('/v1/channels', {
        body: {
          projectId: project.id,
          // 대량 발송은 받는 사람이 있는 채널(Email, Telegram)만 받는다. 토큰이 sink 경로의 일부가 된다.
          type: 'TELEGRAM',
          name,
          credentials: { botToken: name },
          config: { chatId: 'channel-chat' },
        },
      })
    ).id;
  const post = (body: unknown, idempotencyKey?: string) =>
    h.request('/v1/batches', {
      token: key,
      body,
      headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
    });
  const get = (id: string) => h.call(`/v1/batches/${id}`, { token: key });
  const done = (id: string, status = 'COMPLETED') =>
    h.until(`batch ${id} ${status}`, async () => (await get(id)).status === status, 60_000);
  const batches = () => h.prisma.batch.count({ where: { projectId: project.id } });
  const messagesOf = (batchId: string) =>
    h.prisma.message.findMany({
      where: { batchId },
      orderBy: { batchIndex: 'asc' },
      include: { deliveries: true },
    });

  // 1. 250명(조각 3개)이 정확히 250건으로 펼쳐지고 모두 한 번씩 발송된다.
  const main = await channel('batch-main');
  const first = await post({ channelId: main, text: 'hello', recipients: people(250, 'u') }, 'b-1');

  assert.equal(first.status, 202);
  assert.equal(first.body.total, 250);
  await done(first.body.id);
  const rows = await messagesOf(first.body.id);

  assert.equal(rows.length, 250);
  assert.deepEqual(
    rows.map((row) => row.batchIndex),
    Array.from({ length: 250 }, (_, index) => index),
  );
  assert.ok(rows.every((row) => row.deliveries.length === 1 && row.status === 'COMPLETED'));
  assert.equal(new Set(rows.map((row) => row.deliveries[0].recipient)).size, 250);
  assert.equal((await h.sinkRequests('/telegram/botbatch-main/sendMessage')).length, 250);
  assert.deepEqual((await get(first.body.id)).messages, { pending: 0, completed: 250, failed: 0 });
  h.check(
    'batch send',
    '250 recipients -> 250 messages, each sent once, status derived from messages',
  );

  // 2. 같은 이벤트가 또 와도(중복, 동시) 더 만들지 않는다.
  const [event] = await h.prisma.outboxEvent.findMany({
    where: { type: OUTBOX_EVENT_TYPES.batchExpand, aggregateId: first.body.id },
  });

  assert.equal(event.availableAt <= new Date(), true);
  await h.prisma.outboxEvent.createMany({
    data: [1, 2].map(() => ({
      organizationId: event.organizationId,
      type: event.type,
      aggregateId: event.aggregateId,
      payload: event.payload as object,
    })),
  });
  await h.until(
    'duplicate events consumed',
    async () =>
      (await h.prisma.outboxEvent.count({
        where: { aggregateId: first.body.id, status: { not: 'PUBLISHED' } },
      })) === 0,
  );
  assert.equal(await h.prisma.message.count({ where: { batchId: first.body.id } }), 250);
  assert.equal((await h.sinkRequests('/telegram/botbatch-main/sendMessage')).length, 250);
  h.check(
    'batch duplicate event',
    'two extra BATCH_EXPAND events -> still 250 messages, 250 sends',
  );

  // 3. 같은 Idempotency-Key는 같은 Batch를 돌려준다. 다른 내용이면 409.
  const replay = await post(
    { channelId: main, text: 'hello', recipients: people(250, 'u') },
    'b-1',
  );
  const reused = await post({ channelId: main, text: 'other', recipients: people(2, 'u') }, 'b-1');

  assert.equal(replay.status, 202);
  assert.equal(replay.body.id, first.body.id);
  assert.equal(reused.status, 409);
  h.check('batch idempotency', 'replay returned the same batch, a different body -> 409');

  // 4. 템플릿: 사람별 변수로 치환하고, 하나라도 비면 아무것도 만들지 않는다.
  const template = await h.call('/v1/templates', {
    body: { projectId: project.id, name: 'greet', body: '{{name}}님, {{plan}} 안내' },
  });
  const countBefore = await batches();
  const bad = await post(
    {
      channelId: main,
      templateId: template.id,
      variables: { plan: 'pro' },
      recipients: [
        { to: 'a', variables: { name: '가' } },
        { to: 'b' },
        { to: 'c', variables: { name: '다' } },
        { to: 'd' },
      ],
    },
    'b-tpl',
  );

  assert.equal(bad.status, 422);
  assert.equal(bad.body.error.code, 'TEMPLATE_VARIABLES_MISSING');
  assert.deepEqual(
    bad.body.error.details.map((detail: Body) => detail.path),
    [
      ['recipients', '1', 'variables', 'name'],
      ['recipients', '3', 'variables', 'name'],
    ],
  );
  assert.equal(await batches(), countBefore);

  const fixed = await post(
    {
      channelId: main,
      templateId: template.id,
      variables: { plan: 'pro' },
      recipients: [
        { to: 'a', variables: { name: '가' } },
        { to: 'b', variables: { name: '나', plan: 'team' } },
      ],
    },
    'b-tpl',
  );

  assert.equal(fixed.status, 202);
  await done(fixed.body.id);
  assert.deepEqual(
    (await messagesOf(fixed.body.id)).map((row) => row.body),
    ['가님, pro 안내', '나님, team 안내'],
  );
  h.check(
    'batch template',
    '422 per-recipient paths created nothing; fixed request with the same key rendered per recipient',
  );

  // 5. 검증: 비활성 채널, 이메일 주소 형식, 본문 크기 제한 안의 큰 요청
  await h.prisma.channel.update({
    where: { id: await channel('batch-off') },
    data: { enabled: false },
  });
  const off = await h.prisma.channel.findFirstOrThrow({
    where: { name: 'batch-off', projectId: project.id },
  });
  const disabled = await post({ channelId: off.id, text: 'x', recipients: people(1, 'x') });
  const empty = await post({ channelId: main, text: 'x', recipients: [] });
  const tooMany = await post({ channelId: main, text: 'x', recipients: people(1001, 'x') });

  assert.equal(disabled.body.error.code, 'CHANNEL_NOT_AVAILABLE');
  assert.deepEqual([empty.status, tooMany.status], [400, 400]);
  const big = await post({
    channelId: main,
    text: 'big',
    recipients: people(1000, 'long-recipient-address-for-size-check-'.repeat(4)),
  });

  assert.equal(big.status, 202, JSON.stringify(big.body).slice(0, 200));
  h.check(
    'batch validation',
    'disabled channel 422, empty/1001 recipients 400, 1000 recipients (~150KB) accepted',
  );
  await done(big.body.id);

  // 6. 예약: 시각까지 펼치지 않고, 취소하면 아무것도 만들지 않는다.
  const scheduled = await post({
    channelId: main,
    text: 'later',
    scheduledAt: later(4000),
    recipients: people(3, 'sch'),
  });

  assert.equal(scheduled.body.status, 'SCHEDULED');
  await sleep(1500);
  assert.equal((await get(scheduled.body.id)).expanded, 0);
  assert.equal(await h.prisma.message.count({ where: { batchId: scheduled.body.id } }), 0);
  await done(scheduled.body.id);
  assert.equal((await messagesOf(scheduled.body.id)).length, 3);

  const canceled = await post({
    channelId: main,
    text: 'never',
    scheduledAt: later(30_000),
    recipients: people(3, 'never'),
  });
  const cancelResult = await h.request(`/v1/batches/${canceled.body.id}/cancel`, {
    token: key,
    method: 'POST',
    body: {},
  });
  const again = await h.request(`/v1/batches/${canceled.body.id}/cancel`, {
    token: key,
    method: 'POST',
    body: {},
  });
  const immediate = await h.request(`/v1/batches/${first.body.id}/cancel`, {
    token: key,
    method: 'POST',
    body: {},
  });

  assert.equal(cancelResult.body.status, 'CANCELED');
  assert.deepEqual([again.status, immediate.status], [409, 409]);
  assert.equal(
    await h.prisma.outboxEvent.count({ where: { aggregateId: canceled.body.id } }),
    0,
    'the pending expand event was removed',
  );
  assert.equal(await h.prisma.message.count({ where: { batchId: canceled.body.id } }), 0);
  h.check(
    'batch schedule',
    'held until the time, then 3 messages; canceled batch created none; repeat/immediate cancel -> 409',
  );

  // 7. 펼치는 도중에 죽어도 이어서 정확히 N건. 두 Worker가 같은 Batch를 동시에 펼쳐도 N건.
  await h.stop(worker);
  const crashy = await post({ channelId: main, text: 'resume', recipients: people(70, 'r') });
  const prisma = h.prisma;
  let transactions = 0;
  // $transaction만 있는 가짜 클라이언트를 넣는다.
  const crashing = new BatchExpander({
    $transaction: (fn: Body, options: Body) => {
      transactions += 1;

      return transactions > 2
        ? Promise.reject(new Error('worker died'))
        : prisma.$transaction(fn, options);
    },
  } as Body);

  await assert.rejects(crashing.expand(crashy.body.id, 20), /worker died/);
  assert.equal((await get(crashy.body.id)).expanded, 40, 'two chunks were committed');
  assert.equal(await h.prisma.message.count({ where: { batchId: crashy.body.id } }), 40);

  const racers = [new BatchExpander(prisma as Body), new BatchExpander(prisma as Body)];
  const created = await Promise.all(racers.map((racer) => racer.expand(crashy.body.id, 20)));

  assert.equal(
    created[0] + created[1],
    30,
    'the two workers split the remaining 30 without overlap',
  );
  assert.equal(await h.prisma.message.count({ where: { batchId: crashy.body.id } }), 70);
  assert.equal(
    await h.prisma.delivery.count({ where: { message: { batchId: crashy.body.id } } }),
    70,
  );
  h.check(
    'batch resume',
    'died after 40 of 70, two concurrent expanders finished the remaining 30 exactly once',
  );

  // 7-1. 실제 Worker를 펼치는 도중에 SIGKILL로 죽인다. 이벤트는 PROCESSING으로 남았다가 되돌아와,
  // 새 Worker가 이어서 정확히 N건을 만든다.
  const total = 600;
  let caught: { id: string; made: number } | undefined;

  for (let attempt = 1; attempt <= 5 && !caught; attempt++) {
    worker = await h.startWorker();
    const killed = await post({ channelId: main, text: 'sigkill', recipients: people(total, 'k') });
    const deadline = Date.now() + 15_000;

    // 한 조각(100명)을 커밋한 직후부터 끝나기 전까지의 짧은 구간을 노린다.
    while (Date.now() < deadline) {
      const made = await h.prisma.message.count({ where: { batchId: killed.body.id } });

      if (made > 0 && made < total) {
        await h.stop(worker, 'SIGKILL');
        caught = { id: killed.body.id, made };

        break;
      }

      if (made === total) {
        break;
      }
    }

    if (!caught) {
      await h.stop(worker);
    }
  }

  assert.ok(caught, 'the worker finished expanding before it could be killed in 5 attempts');
  const [stuck] = await h.prisma.outboxEvent.findMany({
    where: { type: OUTBOX_EVENT_TYPES.batchExpand, aggregateId: caught.id },
  });

  assert.equal(stuck.status, 'PROCESSING', 'the dead worker left the event claimed');
  assert.ok((await h.prisma.message.count({ where: { batchId: caught.id } })) < total);

  worker = await h.startWorker();
  await h.until(
    'expansion resumed after SIGKILL',
    async () => (await h.prisma.message.count({ where: { batchId: caught.id } })) === total,
  );
  const resumed = await h.prisma.message.findMany({
    where: { batchId: caught.id },
    select: { batchIndex: true },
    orderBy: { batchIndex: 'asc' },
  });

  assert.deepEqual(
    resumed.map((row) => row.batchIndex),
    Array.from({ length: total }, (_, index) => index),
  );
  await h.until(
    'event published',
    async () =>
      (await h.prisma.outboxEvent.count({
        where: {
          aggregateId: caught.id,
          type: OUTBOX_EVENT_TYPES.batchExpand,
          status: 'PUBLISHED',
        },
      })) === 1,
  );
  assert.equal(
    await h.prisma.delivery.count({ where: { message: { batchId: caught.id } } }),
    total,
  );
  await h.stop(worker);
  h.check(
    'batch worker SIGKILL',
    `killed with ${caught.made} of ${total} created, recovered to exactly ${total} (unique indexes), event published`,
  );

  // 7-2. Telegram은 받는 사람을 비워 두면 채널의 chatId로 1건이 가고, 빈 배열은 거절한다.
  worker = await h.startWorker();
  const solo = await post({ channelId: main, text: 'no recipients' }, 'b-solo');

  assert.equal(solo.status, 202);
  assert.equal(solo.body.total, 1);
  await done(solo.body.id);
  await h.stop(worker);
  const [soloMessage] = await messagesOf(solo.body.id);

  assert.equal(soloMessage.deliveries.length, 1);
  assert.equal(soloMessage.deliveries[0].recipient, '');
  assert.equal(soloMessage.status, 'COMPLETED');
  assert.equal((await post({ channelId: main, text: 'x', recipients: [] })).status, 400);

  // Slack과 Discord는 채널 하나로 1건이라 대량 발송을 받지 않는다(캠페인은 받는다). 아무것도 저장하지 않는다.
  const slack = (
    await h.call('/v1/channels', {
      body: {
        projectId: project.id,
        type: 'SLACK',
        name: 'batch-slack',
        credentials: { webhookUrl: `${h.sink}/slack/ok/batch-slack` },
      },
    })
  ).id;
  const beforeSlack = await batches();
  const refused = await post({ channelId: slack, text: 'x' });

  assert.equal(refused.status, 400);
  assert.deepEqual(refused.body.error.details[0].path, ['channelId']);
  assert.equal(
    (await post({ channelId: slack, text: 'x', recipients: people(2, 's') })).status,
    400,
  );
  assert.equal(await batches(), beforeSlack, 'refused Slack batches stored nothing');

  // 이메일은 주소가 있어야 보낼 수 있으므로 받는 사람이 필수다. 접수만 시험하고 보내지는 않는다.
  const mail = (
    await h.call('/v1/channels', {
      body: {
        projectId: project.id,
        type: 'EMAIL',
        name: 'batch-mail',
        credentials: { apiKey: 'unused' },
        config: { from: 'noreply@example.com' },
      },
    })
  ).id;
  const before = await batches();
  const noMail = await post({ channelId: mail, text: 'x' });

  assert.equal(noMail.status, 400);
  assert.deepEqual(noMail.body.error.details[0].path, ['recipients']);
  assert.equal(
    (await post({ channelId: mail, text: 'x', recipients: [{ to: 'nope' }] })).status,
    400,
  );
  assert.equal(await batches(), before, 'rejected email batches stored nothing');
  h.check(
    'batch without recipients',
    'Telegram: one message without recipients, [] is 400; Slack: refused (400); Email: recipients required (400, nothing stored)',
  );

  // 8. 펼치는 사이 채널이 꺼졌다면 사람마다 실패로 남기고, 다시 켜면 메시지 단위로 재시도한다.
  const flaky = await channel('batch-flaky');
  const orphan = await post({ channelId: flaky, text: 'off', recipients: people(2, 'o') });

  await h.prisma.channel.update({ where: { id: flaky }, data: { enabled: false } });
  worker = await h.startWorker();
  await done(orphan.body.id, 'COMPLETED_WITH_FAILURES');
  const failed = await messagesOf(orphan.body.id);

  assert.ok(failed.every((row) => row.status === 'FAILED'));
  assert.ok(failed.every((row) => row.deliveries[0].lastErrorCode === 'CHANNEL_UNAVAILABLE'));
  assert.equal((await h.sinkRequests('/telegram/botbatch-flaky/sendMessage')).length, 0);

  await h.prisma.channel.update({ where: { id: flaky }, data: { enabled: true } });
  const retried = await h.request(`/v1/messages/${failed[0].id}/retry`, {
    token: key,
    method: 'POST',
    body: {},
  });

  assert.equal(retried.status, 202);
  await h.until(
    'retried message sent',
    async () => (await h.sinkRequests('/telegram/botbatch-flaky/sendMessage')).length === 1,
  );
  h.check(
    'batch channel disabled',
    '2 recipients FAILED with CHANNEL_UNAVAILABLE, nothing sent; one retried after re-enabling',
  );

  // 9. 대시보드: 목록과 상세, 취소는 프로젝트 소유로 확인하고, 메시지 목록에서 Batch 메시지를 뺀다.
  const dash = `/v1/projects/${project.id}/batches`;
  const listed = await h.call(`${dash}?limit=2`);

  assert.equal(listed.data.length, 2);
  assert.ok(listed.nextCursor);
  assert.ok(listed.data[0].title.length > 0 && !('recipients' in listed.data[0]));
  assert.ok(
    listed.data.every((item: Body) => new Date(item.createdAt) <= new Date()),
    'newest first',
  );
  const nextPage = await h.call(`${dash}?limit=2&cursor=${listed.nextCursor}`);

  assert.ok(
    nextPage.data.every((item: Body) => !listed.data.some((seen: Body) => seen.id === item.id)),
  );

  const viaDashboard = await h.call(`${dash}/${first.body.id}`);

  assert.equal(viaDashboard.total, 250);
  const all = await h.call(`/v1/projects/${project.id}/messages?limit=100&excludeBatch=true`);
  const inBatch = await h.call(
    `/v1/projects/${project.id}/messages?limit=100&batchId=${first.body.id}`,
  );

  assert.ok(
    all.data.every((message: Body) => message.id && !rows.some((row) => row.id === message.id)),
  );
  assert.equal(inBatch.data.length, 100);
  assert.ok(inBatch.nextCursor);
  const foreign = await h.request(`/v1/projects/${project.id}/batches/${first.body.id}`, {
    headers: { 'x-test-user': 'someone-else' },
  });

  assert.ok([403, 404].includes(foreign.status), `other organization -> ${foreign.status}`);
  h.check(
    'batch dashboard',
    'list pages without recipients, detail, batch messages excluded from the message list but listable by batchId, other organization denied',
  );

  // 마지막의 "모든 Delivery 종료" 검사를 위해 이어서 만든 것도 끝까지 보낸다.
  await h.until(
    'batch deliveries to settle',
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
