// 발송 안정성 시나리오(재시도, 복구, 멱등성, Circuit Breaker, 속도 제한)가 함께 쓰는 프로젝트와 도우미.
import type { MessageDetail } from '@naru/sdk';
import type { Harness } from './harness.ts';

export type Messaging = Awaited<ReturnType<typeof createMessaging>>;

export async function createMessaging({ call, until, sink }: Harness) {
  const project = await call('/v1/projects', { body: { name: 'reliability' } });
  const apiKey: string = (
    await call(`/v1/projects/${project.id}/api-keys`, { body: { name: 'e2e' } })
  ).key;
  let sequence = 0;

  /** sink 경로로 향하는 웹훅 채널을 만든다. mode에 따라 sink가 성공하거나 실패한다. */
  async function createChannel(mode: string, type = 'SLACK') {
    sequence += 1;
    const path = `/${type.toLowerCase()}/${mode}/${sequence}`;
    const channel = await call('/v1/channels', {
      body: {
        projectId: project.id,
        type,
        name: `channel-${sequence}`,
        credentials: { webhookUrl: sink + path },
      },
    });

    return { path, channelId: channel.id };
  }

  async function sendTo({ path, channelId }: { path: string; channelId: string }, text = path) {
    const message = await call('/v1/messages', {
      token: apiKey,
      body: { text, targets: [{ channelId }] },
    });

    return { path, id: message.id, deliveryId: message.deliveries[0].id };
  }

  /** 새 채널을 만들어 한 건 보낸다. */
  async function send(mode: string) {
    return sendTo(await createChannel(mode), mode);
  }

  function read(id: string): Promise<MessageDetail> {
    return call(`/v1/messages/${id}`, { token: apiKey });
  }

  /** 메시지가 최종 상태가 될 때까지 기다린다. */
  function settled(id: string, timeoutMs?: number) {
    return until(
      `message ${id} to settle`,
      async () => {
        const message = await read(id);

        return ['COMPLETED', 'FAILED', 'PARTIALLY_FAILED'].includes(message.status) && message;
      },
      timeoutMs,
    );
  }

  function deliveryIs(id: string, status: string) {
    return until(`delivery of ${id} to be ${status}`, async () => {
      const message = await read(id);

      return message.deliveries[0].status === status && message;
    });
  }

  return { apiKey, createChannel, sendTo, send, read, settled, deliveryIs };
}

/** 첫 번째 Delivery의 시도 결과를 순서대로 이어 붙인다. 예: "WORKER_LOST, SUCCEEDED" */
export function attemptSummary(message: MessageDetail) {
  return message.deliveries[0].attempts
    .map((attempt) => attempt.errorCode ?? attempt.status)
    .join(', ');
}
