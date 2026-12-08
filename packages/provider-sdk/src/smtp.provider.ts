import { isIP, connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { assertSmtpTarget, createGuardedLookup } from '@naru/shared';
import { createTransport } from 'nodemailer';
import { permanentFailure } from './http.js';
import type {
  MessageProvider,
  ProviderOptions,
  SendMessageInput,
  SendMessageResult,
} from './types.js';

type Failure = Extract<SendMessageResult, { ok: false }>;

/** 서버가 "잠시 뒤에 다시"라고 답한 코드. 상대 장애와 구분해 속도를 늦춘다. */
const THROTTLED = [421, 450, 451, 452];

/**
 * SMTP에는 Idempotency Key가 없다. deliveryId로 만든 Message-ID를 쓰지만,
 * 서버가 메일을 받은 뒤 응답이 끊기면 재시도로 같은 메일이 두 번 갈 수 있다.
 */
export class SmtpProvider implements MessageProvider {
  private readonly allowPrivate: boolean;

  constructor(options: ProviderOptions = {}) {
    this.allowPrivate = options.allowPrivateSmtpHosts ?? false;
  }

  async send(input: SendMessageInput): Promise<SendMessageResult> {
    const { username, password } = input.credentials;
    const { from, host, port } = input.config;

    if (
      !username ||
      !password ||
      typeof from !== 'string' ||
      typeof host !== 'string' ||
      typeof port !== 'number'
    ) {
      return permanentFailure(
        'INVALID_CHANNEL_CONFIG',
        'SMTP channel requires host, port, username, password and from',
      );
    }

    if (input.to.length === 0) {
      return permanentFailure('MISSING_RECIPIENT', 'Email delivery requires a recipient');
    }

    let socket: Socket | undefined;
    // 시간이 넘으면 연결을 끊는다. 결과만 포기하고 연결을 두면 뒤늦게 메일이 나갈 수 있다.
    const abort = () => socket?.destroy(abortError());

    try {
      await assertSmtpTarget(host, port, { allowPrivate: this.allowPrivate });
      input.signal.throwIfAborted();

      const secure = port === 465;
      const servername = isIP(host) ? undefined : host;
      // 접속에 쓰는 DNS 조회 자체가 주소를 검사하므로, 검사 뒤에 DNS를 바꿔도 통하지 않는다.
      // 주소가 여러 개면(IPv6/IPv4) 연결되는 것을 쓴다.
      const target = {
        host,
        port,
        lookup: this.allowPrivate ? undefined : createGuardedLookup(),
        autoSelectFamily: true,
      };
      socket = secure ? tlsConnect({ ...target, servername }) : netConnect(target);
      input.signal.addEventListener('abort', abort, { once: true });
      await connected(socket, secure);

      const connection = socket;
      const transport = createTransport({
        host,
        port,
        secure,
        requireTLS: !secure && !this.allowPrivate,
        tls: { servername },
        auth: { user: username, pass: password },
        disableFileAccess: true,
        disableUrlAccess: true,
        getSocket: (_options: unknown, done: (error: null, socket: object) => void) =>
          done(null, { connection, secured: secure }),
      });

      const domain = from.split('@').pop()?.replace(/[>\s]/g, '') || 'naru.local';
      const info = await transport.sendMail({
        from,
        // 문자열로 주면 쉼표로 여러 명이 될 수 있어 주소 하나로 고정한다.
        to: input.to.map((recipient) => ({ name: '', address: recipient })),
        subject: input.content.subject ?? '(no subject)',
        text: input.content.text,
        html: input.content.html,
        messageId: `<${input.deliveryId}@${domain}>`,
      });

      return { ok: true, providerMessageId: info.messageId };
    } catch (error) {
      return smtpFailure(input.signal.aborted ? abortError() : error);
    } finally {
      input.signal.removeEventListener('abort', abort);
      socket?.destroy();
    }
  }
}

function connected(socket: Socket, secure: boolean): Promise<void> {
  return new Promise((done, fail) => {
    socket.once('error', fail);
    socket.once(secure ? 'secureConnect' : 'connect', () => done());
  });
}

function abortError(): Error {
  const error = new Error('SMTP send timed out');
  error.name = 'TimeoutError';

  return error;
}

/** 4xx와 연결 문제는 재시도, 5xx와 인증 실패, 막힌 주소는 영구 실패다. */
function smtpFailure(error: unknown): Failure {
  const { name, message, code, responseCode } = error as {
    name?: string;
    message?: string;
    code?: string;
    responseCode?: number;
  };
  const text = message ?? 'SMTP send failed';

  if (name === 'WebhookTargetError') {
    return code === 'DNS_FAILED'
      ? { ok: false, retryable: true, code: 'SMTP_DNS_FAILED', message: text }
      : permanentFailure('SMTP_BLOCKED_TARGET', text);
  }

  if (name === 'TimeoutError') {
    return { ok: false, retryable: true, code: 'TIMEOUT', message: text };
  }

  // 인증서 문제는 다시 시도해도 같으므로 바로 실패시킨다.
  if (/CERT|ERR_TLS/.test(code ?? '') || /certificate|altnames/i.test(text)) {
    return permanentFailure('SMTP_TLS_FAILED', text);
  }

  if (code === 'EAUTH') {
    // 4xx 인증 응답은 서버의 일시적인 문제다.
    return responseCode && responseCode < 500
      ? { ok: false, retryable: true, code: `SMTP_${responseCode}`, message: text }
      : permanentFailure('SMTP_AUTH_FAILED', text);
  }

  if (responseCode) {
    return {
      ok: false,
      retryable: responseCode < 500,
      rateLimited: THROTTLED.includes(responseCode),
      code: `SMTP_${responseCode}`,
      message: text,
    };
  }

  return { ok: false, retryable: true, code: 'NETWORK_ERROR', message: text };
}
