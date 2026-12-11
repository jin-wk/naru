// 발송 통계와 목록 필터 시나리오. reliability.ts가 만든 실행 환경(h)을 받아 쓴다.
import assert from 'node:assert/strict';
import type { Body, Harness, RequestOptions } from './harness.ts';

export async function analyticsScenarios(
  h: Pick<
    Harness,
    'call' | 'check' | 'prisma' | 'request' | 'sink' | 'startWorker' | 'stop' | 'until'
  >,
) {
  const worker = await h.startWorker();
  const project = await h.call('/v1/projects', { body: { name: 'analytics' } });
  const channel = async (name: string, path: string) => {
    const created = await h.call('/v1/channels', {
      body: {
        projectId: project.id,
        type: 'SLACK',
        name,
        credentials: { webhookUrl: h.sink + path },
      },
    });
    await h.prisma.channel.update({ where: { id: created.id }, data: { maxAttempts: 1 } });

    return created.id;
  };
  const good = await channel('good', '/slack/ok/an-good');
  const broken = await channel('broken', '/slack/400/an-bad');
  const base = `/v1/projects/${project.id}/messages`;
  const send = (text: string, ...ids: string[]) =>
    h.call(base, { body: { text, targets: ids.map((channelId) => ({ channelId })) } });

  const first = await send('alpha 100%', good);
  const second = await send('beta', good, broken);
  const third = await send('gamma', broken);
  // 29시간 전 메시지는 24시간 통계에서 빠지고 7일에는 들어간다
  const old = await send('old', good);
  await h.until('all settled', async () => {
    const list = await h.call(base);

    return list.data.every((message: Body) => !['PENDING', 'PROCESSING'].includes(message.status));
  });
  await h.prisma.message.update({
    where: { id: old.id },
    data: { createdAt: new Date(Date.now() - 29 * 3_600_000) },
  });

  const usage = (query: string, options?: RequestOptions) =>
    h.call(`/v1/analytics/usage?projectId=${project.id}&${query}`, options);
  const day = await usage('range=24h');
  assert.equal(day.messages, 3);
  assert.deepEqual(day.totals, {
    succeeded: 2,
    failed: 2,
    inProgress: 0,
    scheduled: 0,
    canceled: 0,
  });
  assert.equal(day.series.length, 24);
  assert.deepEqual(
    [day.series.at(-1), day.series.at(-2)].reduce((sum, b) => sum + b.succeeded + b.failed, 0),
    4,
  );
  assert.ok(Date.parse(day.from) <= Date.now() && Date.parse(day.to) > Date.now());
  assert.deepEqual(
    day.channels.map((item: Body) => [item.name, item.succeeded, item.failed]),
    [
      ['good', 2, 0],
      ['broken', 0, 2],
    ],
  );
  assert.equal(day.recentFailures.length, 2);
  assert.equal(day.recentFailures[0].errorCode, 'SLACK_HTTP_400');
  assert.equal(typeof day.p95AttemptMs, 'number');
  const week = await usage('range=7d&utcOffsetMinutes=540');
  assert.deepEqual([week.messages, week.totals.succeeded, week.series.length], [4, 3, 7]);
  // 한국 시간의 자정에서 구간이 나뉜다
  assert.equal(new Date(week.series[0].start).getUTCHours(), 15);
  assert.equal(
    week.series.reduce((sum: number, bucket: Body) => sum + bucket.succeeded + bucket.failed, 0),
    5,
  );
  h.check('usage analytics', 'counts by range, channel and local-day buckets');

  const ids = async (query: string) =>
    (await h.call(`${base}?${query}`)).data.map((message: Body) => message.id);
  assert.deepEqual(await ids('state=failed'), [third.id, second.id]);
  assert.deepEqual(await ids('state=succeeded'), [first.id, old.id]);
  assert.deepEqual(await ids('state=in_progress'), []);
  assert.deepEqual(await ids(`channelId=${broken}`), [third.id, second.id]);
  assert.deepEqual(await ids(`channelId=${good}&state=failed`), [second.id]);
  assert.deepEqual(await ids('q=ALPHA'), [first.id]);
  assert.deepEqual(await ids(`q=${second.id}`), [second.id]);
  assert.deepEqual(await ids(`q=${encodeURIComponent('100%')}`), [first.id]);
  const page = await h.call(`${base}?limit=1&state=succeeded`);
  // 커서 메시지가 필터에서 빠져도 다음 항목을 건너뛰지 않는다
  await h.prisma.message.update({ where: { id: first.id }, data: { status: 'FAILED' } });
  assert.deepEqual(await ids(`limit=1&state=succeeded&cursor=${page.nextCursor}`), [old.id]);
  assert.deepEqual(await ids('cursor=nope'), []);
  h.check('message filters', 'state, channel, search and stable cursor');

  // 한 메시지의 실패 두 건은 한 줄로, 중지한 채널의 실패는 목록에서 뺀다
  const spare = await channel('spare', '/slack/400/an-spare');
  const twice = await send('delta', broken, spare);
  await h.until(
    'both failed',
    async () => (await h.call(`${base}/${twice.id}`)).status === 'FAILED',
  );
  const failing = async () =>
    (await usage('range=24h')).recentFailures.map((f: Body) => f.messageId);
  // second와 third는 거의 동시에 실패해 둘의 순서는 Worker 처리 순서에 달려 있다.
  const [latest, ...earlier] = await failing();
  assert.equal(latest, twice.id);
  assert.deepEqual(earlier.sort(), [second.id, third.id].sort());
  await h.call(`/v1/channels/${broken}`, { method: 'PATCH', body: { enabled: false } });
  assert.deepEqual(await failing(), [twice.id]);
  h.check('recent failures', 'one row per message, only retryable channels');

  const intruder = { headers: { 'x-test-user': 'e2e-intruder' } };
  const url = `/v1/analytics/usage?projectId=${project.id}`;
  assert.equal((await h.request(url, intruder)).status, 404);
  assert.equal((await h.request(url, { headers: { 'x-test-user': '' } })).status, 401);
  assert.equal((await h.request(`${url}&range=1y`)).status, 400);
  h.check('analytics isolation', 'other organization 404, no session 401, bad range 400');

  await h.stop(worker);
}
