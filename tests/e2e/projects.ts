// 프로젝트 이름 변경·삭제 시나리오. reliability.ts가 만든 실행 환경(h)을 받아 쓴다.
import assert from 'node:assert/strict';
import type { Body, Harness } from './harness.ts';

export async function projectScenarios(
  h: Pick<
    Harness,
    | 'call'
    | 'check'
    | 'prisma'
    | 'request'
    | 'sink'
    | 'sinkRequests'
    | 'slackQueue'
    | 'startWorker'
    | 'until'
  >,
) {
  await h.startWorker();
  const create = (name: string) => h.call('/v1/projects', { body: { name } });
  const rename = (id: string, name: string, headers?: Record<string, string>) =>
    h.request(`/v1/projects/${id}`, { method: 'PATCH', body: { name }, headers });
  const remove = (id: string, headers?: Record<string, string>) =>
    h.request(`/v1/projects/${id}`, { method: 'DELETE', headers });
  const listed = async () => (await h.call('/v1/projects')).data.map((project: Body) => project.id);

  const project = await create('removable');
  await create('taken');

  const renamed = await rename(project.id, 'renamed');
  assert.deepEqual([renamed.status, renamed.body.name], [200, 'renamed']);
  assert.equal((await rename(project.id, 'taken')).status, 409);
  assert.equal((await rename(project.id, '  ')).status, 400);

  // 다른 조직은 404, 같은 조직의 일반 멤버는 403
  const intruder = { 'x-test-user': 'e2e-intruder' };
  assert.equal((await rename(project.id, 'x', intruder)).status, 404);
  assert.equal((await remove(project.id, intruder)).status, 404);
  const { organizationId } = await h.prisma.project.findUniqueOrThrow({
    where: { id: project.id },
  });
  await h.prisma.organizationMember.create({
    data: { organizationId, clerkUserId: 'e2e-plain-member', role: 'MEMBER' },
  });
  const member = { 'x-test-user': 'e2e-plain-member' };
  assert.equal((await rename(project.id, 'x', member)).status, 403);
  assert.equal((await remove(project.id, member)).status, 403);
  h.check('project rename guards', '400 blank, 409 duplicate, 404 other organization, 403 member');

  const key = (await h.call(`/v1/projects/${project.id}/api-keys`, { body: { name: 'p' } })).key;
  const channel = await h.call('/v1/channels', {
    body: {
      projectId: project.id,
      type: 'SLACK',
      name: 'p',
      credentials: { webhookUrl: `${h.sink}/slack/ok/p-removed` },
    },
  });
  const campaign = await h.call(`/v1/projects/${project.id}/campaigns`, {
    body: {
      name: 'p',
      channelId: channel.id,
      text: 'p',
      frequency: 'DAILY',
      time: '09:00',
      timezone: 'Asia/Seoul',
    },
  });

  // 큐에서 기다리는 동안 프로젝트를 지우면 보내지 않는다
  await h.slackQueue.pause();
  const waiting = await h.call('/v1/messages', {
    token: key,
    body: { text: 'p', targets: [{ channelId: channel.id }] },
  });
  const delivery = () => h.prisma.delivery.findFirstOrThrow({ where: { messageId: waiting.id } });
  await h.until('queued', async () => (await delivery()).status === 'QUEUED');
  assert.equal((await remove(project.id)).status, 204);
  await h.slackQueue.resume();
  await h.until('failed', async () => (await delivery()).status === 'FAILED');
  assert.equal((await h.sinkRequests('/slack/ok/p-removed')).length, 0);
  h.check('project delete', `pending delivery not sent (${(await delivery()).lastErrorCode})`);

  assert.ok(!(await listed()).includes(project.id));
  assert.equal((await h.request(`/v1/channels?projectId=${project.id}`)).status, 404);
  assert.equal((await h.request(`/v1/projects/${project.id}/messages`)).status, 404);
  assert.equal((await h.request(`/v1/messages/${waiting.id}`, { token: key })).status, 401);
  assert.equal((await rename(project.id, 'again')).status, 404);
  assert.equal((await remove(project.id)).status, 404);
  const stopped = await h.prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
  assert.deepEqual([stopped.enabled, stopped.nextRunAt], [false, null]);
  assert.equal(await h.prisma.message.count({ where: { projectId: project.id } }), 1);
  assert.notEqual((await create('renamed')).id, project.id);
  h.check(
    'project delete guards',
    'hidden, key revoked, campaign off, history kept, name reusable',
  );
}
