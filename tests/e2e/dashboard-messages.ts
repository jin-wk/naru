// 대시보드(Clerk) 메시지 API 시나리오. reliability.ts가 만든 실행 환경(h)을 받아 쓴다.
import assert from 'node:assert/strict';
import type { Body, Harness, RequestOptions } from './harness.ts';

export async function dashboardMessageScenarios(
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
  const project = await h.call('/v1/projects', { body: { name: 'dashboard' } });
  const sibling = await h.call('/v1/projects', { body: { name: 'dashboard-2' } });
  const base = `/v1/projects/${project.id}/messages`;
  const channel = async (name: string, path: string) =>
    (
      await h.call('/v1/channels', {
        body: {
          projectId: project.id,
          type: 'SLACK',
          name,
          credentials: { webhookUrl: h.sink + path },
        },
      })
    ).id;

  const ok = await channel('ok', '/slack/ok/d-ok');
  const flaky = await channel('flaky', '/slack/flaky/1/d-flaky');
  await h.prisma.channel.update({ where: { id: flaky }, data: { maxAttempts: 1 } });
  const body = { text: 'from dashboard', targets: [{ channelId: ok }, { channelId: flaky }] };
  const post = () => h.request(base, { body, headers: { 'idempotency-key': 'dash-1' } });
  const status = (id: string, expected: string) =>
    h.until(`message to be ${expected}`, async () => {
      const message = await h.call(`${base}/${id}`);

      return message.status === expected && message;
    });

  const first = await post();
  assert.equal(first.status, 202);
  assert.equal((await post()).body.id, first.body.id);
  const partial = await status(first.body.id, 'PARTIALLY_FAILED');
  const failed = partial.deliveries.find((delivery: Body) => delivery.channelId === flaky);
  assert.deepEqual(failed.channel, { name: 'flaky', type: 'SLACK' });
  assert.equal(failed.attempts.length, 1);
  assert.ok(!JSON.stringify(partial).includes(h.sink));
  const list = await h.call(base);
  assert.deepEqual(
    list.data.map((message: Body) => message.id),
    [first.body.id],
  );
  h.check('dashboard send', 'replayed by key; list and timeline without credentials');

  assert.equal((await h.request(`${base}/${first.body.id}/retry`, { method: 'POST' })).status, 202);
  await status(first.body.id, 'COMPLETED');
  assert.equal((await h.sinkRequests('/slack/ok/d-ok')).length, 1);
  h.check('dashboard retry', 'only the failed delivery resent');

  const paths = (projectId: string, id: string): [string, RequestOptions][] => [
    [`/v1/projects/${projectId}/messages`, {}],
    [`/v1/projects/${projectId}/messages`, { body }],
    [`/v1/projects/${projectId}/messages/${id}`, {}],
    [`/v1/projects/${projectId}/messages/${id}/retry`, { method: 'POST' }],
  ];
  const statuses = (projectId: string, headers?: Record<string, string>) =>
    Promise.all(
      paths(projectId, first.body.id).map(
        async ([path, options]) => (await h.request(path, { ...options, headers })).status,
      ),
    );

  assert.deepEqual(
    await statuses(project.id, { 'x-test-user': 'e2e-intruder' }),
    [404, 404, 404, 404],
  );
  assert.deepEqual(await statuses(project.id, { 'x-test-user': '' }), [401, 401, 401, 401]);
  // 같은 조직이라도 다른 프로젝트 경로로는 볼 수 없고, 그 프로젝트의 채널이 아니면 보낼 수 없다
  assert.deepEqual(await statuses(sibling.id), [200, 422, 404, 404]);
  h.check('dashboard isolation', 'other organization 404, no session 401, other project 404/422');

  await h.stop(worker);
}
