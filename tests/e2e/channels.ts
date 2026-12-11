// 채널 수정·삭제 시나리오. reliability.ts가 만든 실행 환경(h)을 받아 쓴다.
import assert from 'node:assert/strict';
import type { Body, Harness } from './harness.ts';

export async function channelScenarios(
  h: Pick<
    Harness,
    | 'call'
    | 'check'
    | 'request'
    | 'sink'
    | 'sinkRequests'
    | 'slackQueue'
    | 'startWorker'
    | 'stop'
    | 'until'
  >,
) {
  const worker = await h.startWorker();
  const project = await h.call('/v1/projects', { body: { name: 'channels' } });
  const key = (await h.call(`/v1/projects/${project.id}/api-keys`, { body: { name: 'c' } })).key;
  const hook = (path: string) => ({ webhookUrl: h.sink + path });

  const create = (name: string, path: string) =>
    h.call('/v1/channels', {
      body: { projectId: project.id, type: 'SLACK', name, credentials: hook(path) },
    });
  const patch = (id: string, body: unknown, headers?: Record<string, string>) =>
    h.request(`/v1/channels/${id}`, { method: 'PATCH', body, headers });
  const remove = (id: string, headers?: Record<string, string>) =>
    h.request(`/v1/channels/${id}`, { method: 'DELETE', headers });
  const send = (channelId: string) =>
    h.call('/v1/messages', { token: key, body: { text: 'c', targets: [{ channelId }] } });
  const read = (id: string) => h.call(`/v1/messages/${id}`, { token: key });
  const settled = (id: string) =>
    h.until(`message ${id}`, async () => {
      const message = await read(id);

      return ['COMPLETED', 'FAILED'].includes(message.status) && message;
    });

  const first = await create('main', '/slack/ok/c-old');
  await create('other', '/slack/ok/c-other');

  // 자격 증명 교체는 다음 발송부터 적용되고, 응답에는 노출되지 않는다
  const replaced = await patch(first.id, { credentials: hook('/slack/ok/c-new'), maxAttempts: 3 });
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.maxAttempts, 3);
  assert.ok(!('credentials' in replaced.body) && !('credentialsEnc' in replaced.body));
  assert.equal((await settled((await send(first.id)).id)).status, 'COMPLETED');
  assert.equal((await h.sinkRequests('/slack/ok/c-new')).length, 1);
  assert.equal((await h.sinkRequests('/slack/ok/c-old')).length, 0);
  h.check('channel update', 'new credentials used, never returned');

  assert.equal((await patch(first.id, {})).status, 400);
  assert.equal((await patch(first.id, { credentials: { apiKey: 'x' } })).status, 400);
  assert.equal((await patch(first.id, { type: 'EMAIL' })).status, 400);
  assert.equal((await patch(first.id, { name: 'other' })).status, 409);
  const intruder = { 'x-test-user': 'e2e-intruder' };
  assert.equal((await patch(first.id, { enabled: false }, intruder)).status, 404);
  assert.equal((await remove(first.id, intruder)).status, 404);
  h.check('channel update guards', '400 invalid, 409 duplicate name, 404 other organization');

  // 대기 중에 채널을 끄면 보내지 않는다. 다시 켜면 수동 재시도로 보낼 수 있다
  await h.slackQueue.pause();
  const waiting = await send(first.id);
  await h.until('queued', async () => (await read(waiting.id)).deliveries[0].status === 'QUEUED');
  assert.equal((await patch(first.id, { enabled: false })).status, 200);
  await h.slackQueue.resume();
  const failed = await settled(waiting.id);
  assert.deepEqual(
    [failed.status, failed.deliveries[0].lastErrorCode, failed.deliveries[0].attempts.length],
    ['FAILED', 'CHANNEL_DISABLED', 0],
  );
  assert.equal((await h.sinkRequests('/slack/ok/c-new')).length, 1);
  const retry = () => h.request(`/v1/messages/${waiting.id}/retry`, { token: key, method: 'POST' });
  assert.equal((await retry()).status, 409);
  await patch(first.id, { enabled: true });
  assert.equal((await retry()).status, 202);
  assert.equal((await settled(waiting.id)).status, 'COMPLETED');
  h.check('channel disabled', 'pending delivery not sent; retry works after re-enabling');

  assert.equal((await remove(first.id)).status, 204);
  assert.equal((await remove(first.id)).status, 404);
  const list = await h.call(`/v1/channels?projectId=${project.id}`);
  assert.deepEqual(
    list.data.map((channel: Body) => channel.name),
    ['other'],
  );
  const rejected = await h.request('/v1/messages', {
    token: key,
    body: { text: 'c', targets: [{ channelId: first.id }] },
  });
  assert.equal(rejected.status, 422);
  assert.equal((await read(waiting.id)).status, 'COMPLETED');
  await create('main', '/slack/ok/c-again');
  h.check('channel delete', 'hidden, unusable, history kept, name reusable');

  await h.stop(worker);
}
