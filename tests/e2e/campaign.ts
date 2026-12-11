// 반복 발송(캠페인) 시나리오. 실제 9시를 기다리지 않고, 예정 시각(nextRunAt)을 DB에서 지금 기준으로 맞춰 둔다.
// 일정이 UTC 하루 한 번이라 "방금 지난 예정 시각"을 일정의 시각(HH:MM)을 지금 직전으로 두어 만든다.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { nextOccurrence, occurrencesBetween, type Schedule } from '@naru/shared';
import type { Body, Harness } from './harness.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const hhmm = (offsetMs: number) => {
  const date = new Date(Date.now() + offsetMs);

  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
};
const schedule = (time: string): Schedule => ({ frequency: 'DAILY', time, timezone: 'UTC' });
/** 가장 최근에 지난 예정 시각 */
const latestOccurrence = (time: string) =>
  nextOccurrence(schedule(time), new Date(Date.now() - DAY));
const people = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ to: `c-${index}` }));

export async function campaignScenarios(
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
  const worker = await h.startWorker();
  const as = { 'x-test-user': 'campaign-user' };
  const project = await h.call('/v1/projects', { body: { name: 'campaign' }, headers: as });
  const base = `/v1/projects/${project.id}/campaigns`;
  const channelOf = async (name: string) =>
    (
      await h.call('/v1/channels', {
        headers: as,
        body: {
          projectId: project.id,
          type: 'SLACK',
          name,
          credentials: { webhookUrl: `${h.sink}/slack/ok/${name}` },
        },
      })
    ).id;
  const channelId = await channelOf('camp-main');
  const { organizationId } = await h.prisma.project.findUniqueOrThrow({
    where: { id: project.id },
  });
  const create = (extra = {}) =>
    h.request(base, {
      headers: as,
      body: {
        name: 'weekly digest',
        channelId,
        text: 'v1',
        recipients: people(3),
        frequency: 'DAILY',
        time: hhmm(-MINUTE),
        timezone: 'UTC',
        ...extra,
      },
    });
  const patch = (id: string, body: unknown) =>
    h.request(`${base}/${id}`, { headers: as, method: 'PATCH', body });
  const runsOf = (id: string) =>
    h.prisma.campaignRun.findMany({ where: { campaignId: id }, orderBy: { occurrenceAt: 'asc' } });
  const makeDue = (id: string, occurrence: Date) =>
    h.prisma.campaign.update({ where: { id }, data: { nextRunAt: occurrence } });
  const row = (id: string) => h.prisma.campaign.findUniqueOrThrow({ where: { id } });

  // 1. 만들 때의 검사. 시간대는 필수이고 IANA여야 하며, 일정과 내용이 맞아야 한다.
  assert.equal((await create({ timezone: undefined })).status, 400);
  assert.equal((await create({ timezone: 'Mars/Base' })).status, 400);
  assert.equal((await create({ time: '9:00' })).status, 400);
  assert.equal((await create({ frequency: 'WEEKLY' })).status, 400, 'weekly needs weekdays');
  assert.equal((await create({ frequency: 'MONTHLY' })).status, 400, 'monthly needs dayOfMonth');
  assert.equal((await create({ templateId: 'x' })).status, 400, 'text and templateId together');
  assert.equal((await create({ channelId: 'missing' })).status, 422);
  assert.equal(await h.prisma.campaign.count({ where: { projectId: project.id } }), 0);

  const made = await create({ time: hhmm(-MINUTE) });

  assert.equal(made.status, 201);
  assert.equal(made.body.recipientCount, 3);
  assert.equal(
    new Date(made.body.nextRunAt).toISOString(),
    nextOccurrence(schedule(made.body.time), new Date(made.body.createdAt)).toISOString(),
    'nextRunAt is the next local occurrence, in the future',
  );
  assert.ok(new Date(made.body.nextRunAt) > new Date());
  h.check(
    'campaign create',
    'zone/schedule/content validated; nextRunAt computed in the campaign zone',
  );

  // 2. 예정 시각이 되면 실행이 정확히 한 번 만들어지고, Worker 두 개가 동시에 돌아도 늘지 않는다.
  const second = await h.startWorker({}, '3052');
  const id = made.body.id;
  const occurrence = latestOccurrence(made.body.time);

  await makeDue(id, occurrence);
  await h.until('run created', async () => (await runsOf(id)).length === 1);
  await h.until('batch completed', async () => {
    const [run] = await runsOf(id);

    return (
      run.batchId &&
      (await h.prisma.message.count({ where: { batchId: run.batchId, status: 'COMPLETED' } })) === 3
    );
  });
  await sleep(1500);

  const [run] = await runsOf(id);
  const advanced = await row(id);

  assert.equal(await h.prisma.campaignRun.count({ where: { campaignId: id } }), 1);
  assert.equal(run.status, 'CREATED');
  assert.equal(run.occurrenceAt.toISOString(), occurrence.toISOString());
  assert.equal(await h.prisma.batch.count({ where: { id: run.batchId! } }), 1);
  assert.ok(advanced.nextRunAt! > new Date(), 'the schedule moved to the next future time');
  assert.equal(
    advanced.nextRunAt!.toISOString(),
    nextOccurrence(schedule(made.body.time), new Date()).toISOString(),
  );
  assert.equal((await h.sinkRequests('/slack/ok/camp-main')).length, 3);
  const firstBatch = run.batchId;

  // 같은 예정 시각을 다시 due로 만들어도(중복 처리) 새 실행이나 Batch가 생기지 않는다.
  await makeDue(id, occurrence);
  await sleep(1500);
  assert.equal(await h.prisma.campaignRun.count({ where: { campaignId: id } }), 1);
  assert.equal(await h.prisma.batch.count({ where: { projectId: project.id } }), 1);
  await h.stop(second);
  h.check(
    'campaign due',
    'one run, one batch of 3 messages sent once; two workers and a repeated tick created nothing more',
  );

  // 3. 수정은 다음 실행부터 반영된다. 진행했던 Batch는 그대로이고, 일정을 바꾸면 다음 시각이 지금 기준으로 다시 계산된다.
  const newTime = hhmm(-3 * MINUTE);
  const edited = await patch(id, { text: 'v2', time: newTime });

  assert.equal(edited.status, 200);
  assert.equal(edited.body.text, 'v2');
  assert.equal(
    new Date(edited.body.nextRunAt).toISOString(),
    nextOccurrence(schedule(newTime), new Date(edited.body.updatedAt)).toISOString(),
  );
  assert.equal((await h.prisma.batch.findUniqueOrThrow({ where: { id: firstBatch! } })).body, 'v1');
  // 내용은 통째로 바뀐다: 제목이 딸린 본문으로 바꾸고, 다시 본문만 보내면 이전 제목이 남지 않는다.
  assert.equal((await patch(id, { subject: 's', text: 'v2' })).body.subject, 's');
  assert.equal((await patch(id, { text: 'v2' })).body.subject, null);
  assert.equal((await patch(id, { templateId: 'nope' })).status, 422);
  assert.equal((await patch(id, { timezone: 'Mars/Base' })).status, 400);
  assert.equal((await row(id)).text, 'v2', 'a rejected edit changed nothing');

  await makeDue(id, latestOccurrence(newTime));
  await h.until('second run', async () => (await runsOf(id)).length === 2);
  // 일정 시각을 앞으로 당겼으니 새 실행의 예정 시각이 더 이르다. 순서가 아니라 Batch로 찾는다.
  const next = (await runsOf(id)).find((r) => r.batchId !== firstBatch);
  const secondBatch = await h.prisma.batch.findUniqueOrThrow({ where: { id: next!.batchId! } });

  assert.equal(next!.status, 'CREATED');
  assert.equal(secondBatch.body, 'v2');
  assert.equal((await h.prisma.batch.findUniqueOrThrow({ where: { id: firstBatch! } })).body, 'v1');
  h.check(
    'campaign edit',
    'the next run used the edited content; the earlier batch kept its snapshot',
  );

  // 4. 놓친 실행: 유예 시간을 넘긴 예정 시각은 보내지 않고 FAILED/MISSED로 모두 기록하고, 스케줄은 미래로 넘어간다.
  const missedTime = hhmm(-12 * 60 * MINUTE);
  const missed = (await create({ name: 'missed', time: missedTime })).body;
  const start = new Date(nextOccurrence(schedule(missedTime), new Date(Date.now() - 3 * DAY)));
  const expected = occurrencesBetween(
    schedule(missedTime),
    new Date(start.getTime() - 1),
    new Date(),
  );

  await makeDue(missed.id, start);
  await h.until(
    'missed recorded',
    async () => (await runsOf(missed.id)).length === expected.length,
  );
  await sleep(800);

  const missedRuns = await runsOf(missed.id);

  assert.ok(expected.length >= 3, `expected at least 3 missed occurrences, got ${expected.length}`);
  assert.deepEqual(
    missedRuns.map((r) => r.occurrenceAt.toISOString()),
    expected.map((date) => date.toISOString()),
  );
  assert.ok(missedRuns.every((r) => r.status === 'FAILED' && r.reason === 'MISSED' && !r.batchId));
  assert.equal(
    await h.prisma.batch.count({ where: { id: { in: missedRuns.map((r) => r.batchId ?? '') } } }),
    0,
  );
  assert.ok((await row(missed.id)).nextRunAt! > new Date());
  h.check(
    'campaign missed',
    `${expected.length} missed occurrences recorded as FAILED/MISSED, nothing sent`,
  );

  // 5. 상한이 모자라면 그 실행만 건너뛰고(SKIPPED) 스케줄은 이어진다. 건너뛴 것은 나중에 다시 보내지 않는다.
  const limited = (await create({ name: 'limited', recipients: people(4) })).body;
  const limitedOccurrence = latestOccurrence(limited.time);

  await h.prisma.organization.update({
    where: { id: organizationId },
    data: { monthlyDeliveryLimit: 5 },
  });

  await h.prisma.usageCounter.updateMany({
    where: { organizationId },
    data: { deliveryCount: 3 },
  });
  await makeDue(limited.id, limitedOccurrence);
  await h.until('skipped', async () => (await runsOf(limited.id)).length === 1);

  const [skipped] = await runsOf(limited.id);

  assert.equal(skipped.status, 'SKIPPED');
  assert.equal(skipped.reason, 'USAGE_LIMIT_EXCEEDED');
  assert.equal(skipped.batchId, null);
  const detail = skipped.detail as Body;

  assert.deepEqual(
    { limit: detail.limit, used: detail.used, requested: detail.requested },
    { limit: 5, used: 3, requested: 4 },
  );
  assert.ok((await row(limited.id)).nextRunAt! > new Date(), 'the schedule kept going');
  assert.equal(
    (await h.prisma.usageCounter.findFirstOrThrow({ where: { organizationId } })).deliveryCount,
    3,
    'a skipped run reserved nothing',
  );

  // 상한이 다시 채워져도 같은 예정 시각은 다시 보내지 않는다. 다음 예정 시각부터 동작한다.
  await h.prisma.organization.update({
    where: { id: organizationId },
    data: { monthlyDeliveryLimit: 1000 },
  });
  await makeDue(limited.id, limitedOccurrence);
  await sleep(1500);
  assert.equal((await runsOf(limited.id)).length, 1);
  assert.equal(await h.prisma.batch.count({ where: { projectId: project.id } }), 2);

  const nextTime = hhmm(-4 * MINUTE);

  await patch(limited.id, { time: nextTime });
  await makeDue(limited.id, latestOccurrence(nextTime));
  await h.until('next occurrence ran', async () => (await runsOf(limited.id)).length === 2);

  const again = (await runsOf(limited.id)).find((r) => r.status === 'CREATED');

  assert.equal(again!.status, 'CREATED');
  assert.ok(again!.batchId);
  h.check(
    'campaign usage',
    'over the limit -> SKIPPED, nothing reserved, schedule continued; after the refill the same occurrence stayed skipped and the next one ran',
  );

  // 6. 채널이 꺼졌으면 그 실행만 실패하고 스케줄은 이어진다.
  const doomedChannel = await channelOf('camp-doomed');
  const doomed = (await create({ name: 'doomed', channelId: doomedChannel })).body;

  const subscribe = async (path: string, events: string[]) => {
    await h.call('/v1/webhooks', {
      headers: as,
      body: { projectId: project.id, url: h.sink + path, events },
    });

    return () => h.sinkRequests(path);
  };
  const alerts = await subscribe('/webhook/ok/campaign-alert', ['campaign.failed']);
  const deliveryOnly = await subscribe('/webhook/ok/campaign-delivery', ['delivery.failed']);

  await h.prisma.channel.update({ where: { id: doomedChannel }, data: { enabled: false } });
  await makeDue(doomed.id, latestOccurrence(doomed.time));
  await h.until('failed run', async () => (await runsOf(doomed.id)).length === 1);

  const [failed] = await runsOf(doomed.id);

  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.reason, 'CHANNEL_NOT_AVAILABLE');
  assert.equal(failed.batchId, null);
  assert.ok((await row(doomed.id)).nextRunAt! > new Date());
  h.check('campaign channel', 'a disabled channel failed only that run with CHANNEL_NOT_AVAILABLE');

  await h.until('campaign alert', async () => (await alerts()).length === 1);
  await sleep(800);
  assert.equal((await alerts()).length, 1);
  assert.equal((await deliveryOnly()).length, 0);
  const alert = JSON.parse((await alerts())[0].body);
  assert.equal(alert.type, 'campaign.failed');
  assert.deepEqual(alert.data, {
    campaignId: doomed.id,
    campaignName: 'doomed',
    runId: failed.id,
    occurrenceAt: failed.occurrenceAt.toISOString(),
    status: 'FAILED',
    reason: 'CHANNEL_NOT_AVAILABLE',
  });
  h.check('campaign alert', 'one event for the failed run, only to campaign.failed subscribers');

  // 7. 중지하면 실행하지 않고, 재개하면 다음 시각이 다시 계산된다. 목록과 기록 조회, 다른 조직 격리.
  const pausedTime = hhmm(-5 * MINUTE);
  const stopped = await patch(id, { enabled: false, time: pausedTime });

  assert.equal(stopped.body.enabled, false);
  assert.equal(stopped.body.nextRunAt, null);

  // 예정 시각이 지났어도 꺼져 있으면 실행하지 않는다.
  await makeDue(id, latestOccurrence(pausedTime));
  await sleep(1500);
  assert.equal((await runsOf(id)).length, 2, 'a paused campaign did not run');

  const resumed = await patch(id, { enabled: true });

  assert.ok(new Date(resumed.body.nextRunAt) > new Date());

  const list = await h.call(`${base}?limit=2`, { headers: as });

  assert.equal(list.data.length, 2);
  assert.ok(list.nextCursor);
  assert.ok(list.data.every((campaign: Body) => campaign.recipients === undefined));

  const runs = await h.call(`${base}/${id}/runs`, { headers: as });

  assert.deepEqual(
    runs.data.map((r: Body) => r.status),
    ['CREATED', 'CREATED'],
  );
  assert.ok(runs.data[0].occurrenceAt > runs.data[1].occurrenceAt, 'newest first');

  const foreign = await h.request(`/v1/projects/${project.id}/campaigns/${id}`, {
    headers: { 'x-test-user': 'someone-else' },
  });

  assert.ok(foreign.status === 403 || foreign.status === 404);
  assert.equal((await h.request(`${base}/${id}`, { headers: as, method: 'DELETE' })).status, 204);
  assert.equal((await h.request(`${base}/${id}`, { headers: as })).status, 404);
  assert.equal(
    await h.prisma.batch.count({ where: { id: firstBatch! } }),
    1,
    'deleting a campaign keeps the batches it created',
  );
  h.check(
    'campaign manage',
    'pause/resume, list pages, run history newest first, other org denied, delete',
  );

  // 7-2. Slack 캠페인은 받는 사람 없이 채널로 1건을 보낸다. 화면에는 받는 사람 0명으로 보이고, 수정해도 유지된다.
  const solo = await create({ name: 'solo', recipients: undefined });

  assert.equal(solo.status, 201);
  assert.equal(solo.body.recipientCount, 0);
  assert.deepEqual(solo.body.recipients, []);

  const soloEdit = await patch(solo.body.id, { name: 'solo 2' });

  assert.equal(soloEdit.status, 200);
  assert.equal(soloEdit.body.recipientCount, 0);

  await makeDue(solo.body.id, latestOccurrence(solo.body.time));
  await h.until('solo ran', async () => (await runsOf(solo.body.id)).length === 1);

  const [soloRun] = await runsOf(solo.body.id);
  const soloBatch = await h.prisma.batch.findUniqueOrThrow({ where: { id: soloRun.batchId! } });

  assert.equal(soloRun.status, 'CREATED');
  assert.equal(soloBatch.total, 1);
  // 이메일 캠페인은 받는 사람이 필수다. 수정으로 받는 사람을 지워 이메일로 바꾸려 해도 거절한다.
  const mailChannel = (
    await h.call('/v1/channels', {
      headers: as,
      body: {
        projectId: project.id,
        type: 'EMAIL',
        name: 'camp-mail',
        credentials: { apiKey: 'unused' },
        config: { from: 'noreply@example.com' },
      },
    })
  ).id;

  assert.equal((await create({ channelId: mailChannel, recipients: undefined })).status, 400);
  assert.equal((await patch(solo.body.id, { channelId: mailChannel })).status, 400);
  assert.equal((await row(solo.body.id)).channelId, channelId, 'a rejected edit changed nothing');

  // 받는 사람이 있던 캠페인도 빈 목록을 보내면 모두 지워 채널로 1건을 보내게 된다. 만들 때는 빈 목록을 받지 않는다.
  assert.equal((await create({ recipients: [] })).status, 400);
  const withList = await create({ name: 'with list', enabled: false });

  assert.equal(withList.status, 201);
  assert.equal(withList.body.recipientCount, 3);
  assert.equal((await patch(withList.body.id, { recipients: [] })).body.recipientCount, 0);
  assert.equal(
    (await patch(withList.body.id, { recipients: [{ to: 'x' }] })).body.recipientCount,
    1,
  );
  h.check(
    'campaign without recipients',
    'a Slack campaign with no recipients ran as one batch of 1; 0 recipients in the view, kept after an edit',
  );

  // 8. 같은 시각에 몰린 캠페인(한 번에 읽는 20개보다 많다)이 한 틱에 모두 실행된다. 놓친 것으로 기록되면 안 된다.
  const crowd: string[] = [];
  const crowdTime = hhmm(-MINUTE);

  for (let index = 0; index < 25; index++) {
    crowd.push(
      (await create({ name: `crowd-${index}`, recipients: people(1), time: crowdTime })).body.id,
    );
  }

  await h.prisma.campaign.updateMany({
    where: { id: { in: crowd } },
    data: { nextRunAt: latestOccurrence(crowdTime) },
  });
  await h.until(
    'crowd ran',
    async () =>
      (await h.prisma.campaignRun.count({
        where: { campaignId: { in: crowd }, status: 'CREATED' },
      })) === 25,
  );
  assert.equal(
    await h.prisma.campaignRun.count({ where: { campaignId: { in: crowd }, reason: 'MISSED' } }),
    0,
  );
  h.check(
    'campaign crowd',
    '25 campaigns due at once all ran (more than one page of 20), none marked missed',
  );

  await h.until(
    'campaign deliveries to settle',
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
