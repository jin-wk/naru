// Webhook 시나리오. reliability.ts가 만든 실행 환경(h)을 받아 쓴다.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Body, Harness, RequestOptions, SinkRequest } from './harness.ts';

const EVENTS = ['delivery.sent', 'delivery.failed'];

interface Endpoint {
  id: string;
  secret: string;
  path: string;
}

export async function webhookScenarios(
  h: Pick<
    Harness,
    | 'call'
    | 'check'
    | 'prisma'
    | 'redis'
    | 'request'
    | 'sink'
    | 'sinkRequests'
    | 'startStrictApi'
    | 'startWorker'
    | 'stop'
    | 'until'
    | 'webhookQueue'
  >,
) {
  let worker = await h.startWorker();
  let sequence = 0;

  /** 다른 시나리오의 이벤트와 섞이지 않도록 시나리오마다 프로젝트를 따로 만든다. */
  async function setup() {
    sequence += 1;
    const project = await h.call('/v1/projects', { body: { name: `webhook-${sequence}` } });
    const key = (await h.call(`/v1/projects/${project.id}/api-keys`, { body: { name: 'w' } })).key;

    const endpoint = async (mode: string, events = EVENTS, url?: string) => {
      sequence += 1;
      const path = `/webhook/${mode}/${sequence}`;
      const created = await h.call('/v1/webhooks', {
        body: { projectId: project.id, url: url ?? h.sink + path, events },
      });

      return { ...created, path };
    };

    const channel = async (mode: string, maxAttempts?: number) => {
      sequence += 1;
      const created = await h.call('/v1/channels', {
        body: {
          projectId: project.id,
          type: 'SLACK',
          name: `channel-${sequence}`,
          credentials: { webhookUrl: `${h.sink}/slack/${mode}/w${sequence}` },
        },
      });

      if (maxAttempts) {
        await h.prisma.channel.update({ where: { id: created.id }, data: { maxAttempts } });
      }

      return created.id;
    };

    const send = (...channelIds: string[]) =>
      h.call('/v1/messages', {
        token: key,
        body: { text: 'secret body', targets: channelIds.map((channelId) => ({ channelId })) },
      });

    const read = (id: string) => h.call(`/v1/messages/${id}`, { token: key });

    return { project, endpoint, channel, send, read };
  }

  const events = async (endpoint: Endpoint): Promise<Body[]> =>
    (await h.call(`/v1/webhooks/${endpoint.id}/events?limit=100`)).data;

  const eventIs = (endpoint: Endpoint, status: string, timeoutMs?: number) =>
    h.until(
      `webhook event of ${endpoint.path} to be ${status}`,
      async () => (await events(endpoint)).find((event) => event.status === status),
      timeoutMs,
    );

  const requests = (endpoint: Endpoint) => h.sinkRequests(endpoint.path);

  const verify = (endpoint: Endpoint, request: SinkRequest) => {
    const timestamp = request.headers['x-naru-timestamp'];
    const expected = createHmac('sha256', endpoint.secret)
      .update(`${timestamp}.${request.body}`)
      .digest('hex');

    assert.equal(request.headers['x-naru-signature'], expected);
    assert.ok(Math.abs(Date.now() / 1000 - Number(timestamp)) < 300);
  };

  const redeliver = (id: string, options: RequestOptions = {}) =>
    h.request(`/v1/webhooks/events/${id}/redeliver`, { method: 'POST', ...options });

  // 성공과 최종 실패 알림, 서명, 구독 필터
  {
    const s = await setup();
    const all = await s.endpoint('ok');
    const failedOnly = await s.endpoint('ok', ['delivery.failed']);
    const message = await s.send(await s.channel('ok'), await s.channel('400'));

    await h.until('webhooks', async () => {
      return (await requests(all)).length === 2 && (await requests(failedOnly)).length === 1;
    });
    await sleep(1000);
    const received = await requests(all);
    assert.equal(received.length, 2);

    for (const request of received) {
      verify(all, request);
      const body = JSON.parse(request.body);
      assert.equal(body.data.messageId, message.id);
      assert.ok(!request.body.includes('secret body'));
      assert.ok(!('recipient' in body.data));
    }

    const types = received.map((request) => JSON.parse(request.body).type).sort();
    assert.deepEqual(types, ['delivery.failed', 'delivery.sent']);
    const [only] = await requests(failedOnly);
    verify(failedOnly, only);
    assert.equal(JSON.parse(only.body).data.errorCode, 'SLACK_HTTP_400');
    assert.equal((await events(failedOnly)).length, 1);
    h.check('webhook sent/failed', 'signed, filtered by subscription, no message body');

    const listed = await h.call(`/v1/webhooks?projectId=${s.project.id}`);
    assert.ok(listed.data.every((item: Body) => !('secret' in item) && !('secretEnc' in item)));
    assert.match(all.secret, /^whsec_/);
    h.check('webhook secret', 'returned only on creation');

    // 다른 조직에는 보이지 않는다
    const [event] = await events(all);
    const headers = { 'x-test-user': 'e2e-intruder' };
    const intruder = await Promise.all([
      h.request(`/v1/webhooks?projectId=${s.project.id}`, { headers }),
      h.request(`/v1/webhooks/${all.id}/events`, { headers }),
      h.request(`/v1/webhooks/${all.id}`, { headers, method: 'DELETE' }),
      redeliver(event.id, { headers }),
      h.request('/v1/webhooks', {
        headers,
        body: { projectId: s.project.id, url: `${h.sink}/webhook/ok/x`, events: EVENTS },
      }),
    ]);
    assert.deepEqual(
      intruder.map((response) => response.status),
      [404, 404, 404, 404, 404],
    );
    h.check('webhook other organization', '404');
  }

  // 자동 재시도 중에는 알리지 않고, 결과가 정해지면 한 번만 알린다
  {
    const s = await setup();
    const endpoint = await s.endpoint('ok');
    await s.send(await s.channel('flaky/2'));
    await eventIs(endpoint, 'DELIVERED');
    await sleep(1000);
    const all = await events(endpoint);
    assert.equal(all.length, 1);
    assert.equal(all[0].eventType, 'delivery.sent');
    assert.equal(all[0].payload.attemptCount, 3);
    h.check('webhook after retries', 'a single delivery.sent after 3 send attempts');
  }

  // 수신 서버의 일시 장애 -> 재시도, 소진 -> FAILED -> 수동 재전송
  {
    const s = await setup();
    const flaky = await s.endpoint('flaky/2');
    const exhausted = await s.endpoint('flaky/3');
    const broken = await s.endpoint('500');
    const redirect = await s.endpoint('redirect');
    await s.send(await s.channel('ok'));

    const recovered = await eventIs(flaky, 'DELIVERED');
    assert.equal(recovered.attemptCount, 3);
    const attempts = await requests(flaky);
    assert.equal(new Set(attempts.map((request) => request.body)).size, 1);

    for (const request of attempts) {
      verify(flaky, request);
    }

    h.check('webhook retry', 'DELIVERED on attempt 3 with the same body');

    const failed = await eventIs(exhausted, 'FAILED');
    assert.deepEqual([failed.attemptCount, failed.lastStatusCode], [3, 500]);
    const both = await Promise.all([redeliver(failed.id), redeliver(failed.id)]);
    assert.deepEqual(both.map((response) => response.status).sort(), [202, 409]);
    assert.equal((await eventIs(exhausted, 'DELIVERED')).attemptCount, 4);
    assert.equal((await redeliver(failed.id)).status, 409);
    h.check('webhook redeliver', 'FAILED after 3, one of two redeliveries applied, then DELIVERED');

    const dead = await eventIs(broken, 'FAILED');
    assert.equal((await redeliver(dead.id)).status, 202);
    await h.until('second round', async () => {
      const [event] = await events(broken);

      return event.status === 'FAILED' && event.attemptCount === 6;
    });
    await sleep(1500);
    assert.equal((await requests(broken)).length, 6);
    h.check('webhook redeliver budget', '3 -> 6 attempts');

    const redirected = await eventIs(redirect, 'FAILED');
    assert.equal(redirected.lastError, 'HTTP_302');
    assert.equal((await h.sinkRequests('/webhook/ok/redirected')).length, 0);
    h.check('webhook redirect', 'not followed');
  }

  // 전달 중 Worker 강제 종료
  {
    const s = await setup();
    const endpoint = await s.endpoint('hang/1');
    await s.send(await s.channel('ok'));
    await h.until('the webhook to reach the sink', async () => (await requests(endpoint))[0]);
    await h.stop(worker, 'SIGKILL');
    assert.equal((await events(endpoint))[0].status, 'SENDING');
    worker = await h.startWorker();
    assert.equal((await eventIs(endpoint, 'DELIVERED')).attemptCount, 2);
    const [first, second] = await requests(endpoint);
    verify(endpoint, second);
    assert.notEqual(first.headers['x-naru-timestamp'], second.headers['x-naru-timestamp']);
    h.check('webhook worker SIGKILL', 'recovered and re-signed, DELIVERED on attempt 2');
  }

  // Reconciler가 최종 실패로 만든 Delivery도 알린다
  {
    const s = await setup();
    const endpoint = await s.endpoint('ok');
    const message = await s.send(await s.channel('hang/1', 1));
    await h.until('delivery to start', async () => {
      return (await s.read(message.id)).deliveries[0].status === 'SENDING';
    });
    await sleep(500);
    await h.stop(worker, 'SIGKILL');
    worker = await h.startWorker();
    const event = await eventIs(endpoint, 'DELIVERED');
    assert.deepEqual(
      [event.eventType, event.payload.errorCode],
      ['delivery.failed', 'WORKER_LOST'],
    );
    h.check('webhook after WORKER_LOST', 'delivery.failed emitted by the Reconciler path');
  }

  // 큐에 밀린 작업은 그대로 두고, Valkey가 비워지면 다시 등록한다. 삭제한 엔드포인트에는 보내지 않는다
  {
    const s = await setup();
    const kept = await s.endpoint('ok');
    const removed = await s.endpoint('ok');
    await h.webhookQueue.pause();
    await s.send(await s.channel('ok'));
    const [waiting] = await h.until('pending events', async () => {
      const found = await events(kept);

      return found.length === 1 && found;
    });
    await sleep(5000);
    assert.equal(await h.prisma.outboxEvent.count({ where: { aggregateId: waiting.id } }), 1);
    await h.stop(worker);
    await h.redis.flushdb();
    await h.webhookQueue.pause();
    assert.equal((await h.request(`/v1/webhooks/${removed.id}`, { method: 'DELETE' })).status, 204);
    worker = await h.startWorker();
    await sleep(5000);
    await h.webhookQueue.resume();
    assert.equal((await eventIs(kept, 'DELIVERED')).attemptCount, 1);
    assert.equal((await requests(kept)).length, 1);
    h.check('webhook valkey flush', 'backlog not duplicated, republished after flush, sent once');

    const dropped = await eventIs(removed, 'FAILED');
    assert.deepEqual([dropped.lastError, dropped.attemptCount], ['ENDPOINT_DISABLED', 0]);
    assert.equal((await requests(removed)).length, 0);
    assert.equal((await redeliver(dropped.id)).status, 409);
    await s.send(await s.channel('ok'));
    await h.until('second event', async () => (await requests(kept)).length === 2);
    assert.equal((await events(removed)).length, 1);
    h.check('webhook deleted endpoint', 'pending event dropped, no new events, history kept');
  }

  // 주소와 구독 결과를 바꾸면 다음 이벤트부터 적용되고, 서명 secret은 그대로다
  {
    const s = await setup();
    const endpoint = await s.endpoint('ok', ['delivery.failed']);
    const moved = { ...endpoint, path: `${endpoint.path}-moved` };
    const patch = (body: unknown, headers?: Record<string, string>) =>
      h.request(`/v1/webhooks/${endpoint.id}`, { method: 'PATCH', body, headers });

    const updated = await patch({ url: h.sink + moved.path, events: ['delivery.sent'] });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.body.events, ['delivery.sent']);
    assert.ok(!('secret' in updated.body) && !('secretEnc' in updated.body));
    await s.send(await s.channel('ok'));
    await h.until('moved webhook', async () => (await requests(moved)).length === 1);
    verify(moved, (await requests(moved))[0]);
    assert.equal((await requests(endpoint)).length, 0);

    assert.equal((await patch({})).status, 400);
    assert.equal((await patch({ events: [] })).status, 400);
    assert.equal((await patch({ enabled: false })).status, 400);
    assert.equal((await patch({ url: 'not a url' })).status, 400);
    const intruder = { 'x-test-user': 'e2e-intruder' };
    assert.equal((await patch({ events: ['delivery.sent'] }, intruder)).status, 404);
    await h.request(`/v1/webhooks/${endpoint.id}`, { method: 'DELETE' });
    assert.equal((await patch({ events: ['delivery.sent'] })).status, 404);
    h.check('webhook update', 'new URL and events applied, same secret, 400/404 guards');
  }

  // SSRF: 허용 설정이 없는 Worker는 내부 주소로 연결하지 않고, API는 등록을 거절한다
  {
    const s = await setup();
    const internal = await s.endpoint('ok', EVENTS, 'https://localhost:4020/webhook/ok/ssrf');
    await h.stop(worker);
    worker = await h.startWorker({ ALLOW_PRIVATE_WEBHOOK_ENDPOINTS: 'false' });
    await s.send(await s.channel('ok'));
    const blocked = await eventIs(internal, 'FAILED');
    assert.equal(blocked.lastError, 'BLOCKED_ADDRESS');
    h.check('webhook SSRF at send', 'localhost blocked by the worker');

    const strict = await h.startStrictApi();
    const register = (url: string) =>
      h.request('/v1/webhooks', {
        base: strict.url,
        body: { projectId: s.project.id, url, events: EVENTS },
      });

    for (const url of [
      'http://example.com/hook',
      'https://127.0.0.1/hook',
      'https://localhost/hook',
      'https://[::1]/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/hook',
      'ftp://example.com/hook',
    ]) {
      assert.equal((await register(url)).status, 400, url);
    }

    const registered = await register('https://8.8.8.8/hook');
    assert.equal(registered.status, 201);
    const repoint = await h.request(`/v1/webhooks/${registered.body.id}`, {
      base: strict.url,
      method: 'PATCH',
      body: { url: 'https://127.0.0.1/hook' },
    });
    assert.equal(repoint.status, 400);
    h.check('webhook SSRF at registration', 'internal and non-https URLs rejected');
    await h.stop(strict.child);
  }

  await h.stop(worker);
}
