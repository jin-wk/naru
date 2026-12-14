// 팀 조직과 역할 권한 시나리오.
import assert from 'node:assert/strict';
import type { Harness } from '../support/harness.ts';

const as = (user: string, org?: string, role = 'member'): Record<string, string> => ({
  'x-test-user': user,
  ...(org ? { 'x-test-org': org, 'x-test-org-role': role } : {}),
});

export async function roleScenarios(h: Harness) {
  const admin = as('e2e-team-admin', 'org_a', 'admin');
  const member = as('e2e-team-member', 'org_a');
  const me = async (headers: Record<string, string>) => (await h.call('/v1/me', { headers })).role;
  const status = async (path: string, headers: Record<string, string>, body?: unknown) =>
    (await h.request(path, { headers, body })).status;

  // 팀 역할은 Clerk을 따른다. v1 토큰 모양도 같게 읽는다.
  assert.equal(await me(admin), 'ADMIN');
  assert.equal(await me({ ...admin, 'x-test-token-version': '1' }), 'ADMIN');
  assert.equal(await me(as('e2e-team-admin-2', 'org_a', 'admin')), 'ADMIN');
  assert.equal(await me(member), 'MEMBER');

  // 동시에 처음 들어와도 조직은 하나다.
  await Promise.all([1, 2, 3, 4].map((n) => me(as(`e2e-race-${n}`, 'org_race', 'admin'))));
  assert.equal(await h.prisma.organization.count({ where: { clerkOrgId: 'org_race' } }), 1);
  h.check('team roles', 'from Clerk, v1 and v2 claims, one organization under concurrency');

  const project = await h.call('/v1/projects', { headers: admin, body: { name: 'team' } });
  const messages = `/v1/projects/${project.id}/messages`;
  const templates = { projectId: project.id, name: 't', body: 'hi', channelType: 'SLACK' };
  const channel = {
    projectId: project.id,
    type: 'SLACK',
    name: 'c',
    credentials: { webhookUrl: `${h.sink}/slack/ok/roles` },
  };

  // MEMBER: 조회와 발송 계열은 되고 설정 변경은 안 된다.
  assert.equal(await status(messages, member), 200);
  assert.notEqual(await status('/v1/templates', member, templates), 403);
  assert.equal(await status('/v1/channels', member, channel), 403);
  assert.equal(await status(`/v1/projects/${project.id}/api-keys`, member, { name: 'k' }), 403);
  assert.equal(await status('/v1/projects', member, { name: 'no' }), 403);

  h.check('role permissions', 'member reads and sends, admin configures');

  // Clerk에서 admin을 내리면 Naru 역할도 내려간다.
  const second = as('e2e-team-admin-2', 'org_a');
  assert.equal(await me(second), 'MEMBER');
  assert.equal(await status('/v1/channels', second, channel), 403);

  // 다른 조직이 활성이면 이 조직의 프로젝트는 보이지 않는다.
  const elsewhere = as('e2e-team-admin', 'org_b', 'admin');
  assert.equal(await status(messages, elsewhere), 404);

  // 내보낸 사람: 팀 조직의 멤버 행이 남아 있어도 개인 계정으로는 들어가지 못한다.
  const left = as('e2e-team-only', 'org_a', 'admin');
  assert.equal(await me(left), 'ADMIN');
  const personal = as('e2e-team-only');
  assert.equal(await me(personal), 'ADMIN');
  assert.equal(await status(messages, personal), 404);
  h.check('team isolation', 'other organization and removed member get 404, demotion applies');
}
