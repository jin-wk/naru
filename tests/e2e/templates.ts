// 템플릿 시나리오. reliability.ts가 만든 실행 환경(h)을 받아 쓴다.
import assert from 'node:assert/strict';
import type { Body, Harness } from './harness.ts';

export async function templateScenarios(
  h: Pick<
    Harness,
    'call' | 'check' | 'request' | 'sink' | 'sinkRequests' | 'startWorker' | 'stop' | 'until'
  >,
) {
  const worker = await h.startWorker();
  const setup = async (name: string) => {
    const project = await h.call('/v1/projects', { body: { name } });
    const key = (await h.call(`/v1/projects/${project.id}/api-keys`, { body: { name } })).key;
    const channel = await h.call('/v1/channels', {
      body: {
        projectId: project.id,
        type: 'SLACK',
        name,
        credentials: { webhookUrl: `${h.sink}/slack/ok/${name}` },
      },
    });

    return { project, key, channelId: channel.id };
  };
  const main = await setup('tpl');
  const other = await setup('tpl-other');
  const create = (projectId: string, body: object) =>
    h.call('/v1/templates', { body: { projectId, name: 'order', ...body } });

  const template = await create(main.project.id, {
    subject: '{{ name }}님',
    body: '주문 {{order}} 접수, {{name}}님',
  });
  assert.deepEqual([template.variables, template.version], [['name', 'order'], 1]);
  const foreign = await create(other.project.id, { body: 'x' });

  const viaKey = (body: object, key?: string) =>
    h.request('/v1/messages', {
      token: main.key,
      body: { targets: [{ channelId: main.channelId }], ...body },
      headers: key ? { 'idempotency-key': key } : {},
    });
  const dashboard = `/v1/projects/${main.project.id}/messages`;
  const variables = { name: 'Kim {{order}}', order: 'A-1' };

  const missing = await viaKey({ templateId: template.id }, 'tpl-1');
  assert.equal(missing.status, 422);
  assert.equal(missing.body.error.code, 'TEMPLATE_VARIABLES_MISSING');
  assert.deepEqual(
    missing.body.error.details.map((detail: Body) => detail.path[1]),
    ['name', 'order'],
  );
  const sent = await viaKey({ templateId: template.id, variables }, 'tpl-1');
  assert.equal(sent.status, 202);
  assert.equal(sent.body.templateId, template.id);
  assert.equal(sent.body.subject, 'Kim {{order}}님');
  assert.equal(sent.body.body, '주문 A-1 접수, Kim {{order}}님');
  h.check('template render', 'missing names -> 422, key still usable, substituted once');

  await h.until('delivered', async () => {
    return (await h.sinkRequests('/slack/ok/tpl')).length === 1;
  });
  const [request] = await h.sinkRequests('/slack/ok/tpl');
  assert.ok(request.body.includes('주문 A-1 접수'));

  const updated = await h.call(`/v1/templates/${template.id}`, {
    method: 'PATCH',
    body: { body: '변경됨 {{code}}', subject: null },
  });
  assert.deepEqual([updated.variables, updated.version, updated.subject], [['code'], 2, null]);
  const stored = await h.call(`/v1/messages/${sent.body.id}`, { token: main.key });
  assert.equal(stored.body, '주문 A-1 접수, Kim {{order}}님');
  assert.equal(
    (await viaKey({ templateId: template.id, variables }, 'tpl-1')).body.id,
    sent.body.id,
  );
  h.check('template snapshot', 'editing the template keeps sent content; replay unchanged');

  const fromDashboard = await h.request(dashboard, {
    body: {
      templateId: template.id,
      variables: { code: 'Z9' },
      targets: [{ channelId: main.channelId }],
    },
  });
  assert.deepEqual([fromDashboard.status, fromDashboard.body.body], [202, '변경됨 Z9']);

  assert.equal(
    (await viaKey({ templateId: foreign.id })).body.error.code,
    'TEMPLATE_NOT_AVAILABLE',
  );
  assert.equal((await viaKey({ templateId: template.id, text: 'x' })).status, 400);
  assert.equal((await viaKey({})).status, 400);
  assert.equal((await viaKey({ text: 'x', variables: {} })).status, 400);
  const long = await create(main.project.id, { name: 'long', body: '{{a}}'.repeat(6) });
  const tooLong = await viaKey({ templateId: long.id, variables: { a: 'x'.repeat(2000) } });
  assert.deepEqual([tooLong.status, tooLong.body.error.code], [422, 'TEMPLATE_RENDER_INVALID']);
  const blank = await viaKey({ templateId: long.id, variables: { a: ' ' } });
  assert.equal(blank.status, 422);
  h.check('template validation', 'other project, both/neither content, rendered size and blank');

  assert.equal(
    (
      await h.request('/v1/templates', {
        body: { projectId: main.project.id, name: 'long', body: 'x' },
      })
    ).status,
    409,
  );
  const many = Array.from({ length: 51 }, (_, i) => `{{v${i}}}`).join(' ');
  const rejected = await h.request('/v1/templates', {
    body: { projectId: main.project.id, name: 'many', body: many },
  });
  assert.equal(rejected.status, 400);

  const headers = { 'x-test-user': 'e2e-intruder' };
  const intruder = await Promise.all([
    h.request(`/v1/templates?projectId=${main.project.id}`, { headers }),
    h.request('/v1/templates', {
      headers,
      body: { projectId: main.project.id, name: 'n', body: 'x' },
    }),
    h.request(`/v1/templates/${template.id}`, { headers, method: 'PATCH', body: { body: 'x' } }),
    h.request(`/v1/templates/${template.id}`, { headers, method: 'DELETE' }),
  ]);
  assert.deepEqual(
    intruder.map((response) => response.status),
    [404, 404, 404, 404],
  );
  assert.equal((await h.request(`/v1/templates/${template.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await viaKey({ templateId: template.id, variables })).status, 422);
  assert.equal(
    (await h.call(`/v1/messages/${sent.body.id}`, { token: main.key })).body,
    stored.body,
  );
  h.check(
    'template management',
    '409 duplicate, 404 other organization, history kept after delete',
  );

  for (const message of [sent.body, fromDashboard.body]) {
    await h.until('settled', async () => {
      return (
        (await h.call(`/v1/messages/${message.id}`, { token: main.key })).status === 'COMPLETED'
      );
    });
  }

  await h.stop(worker);
}
