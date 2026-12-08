// 사용자가 지정한 SMTP 서버로 안전하게 접속하기 위한 검사.
import { isIP } from 'node:net';
import { SMTP_PORTS } from './smtp-ports.js';
import { createGuardedLookup, isPublicAddress, WebhookTargetError } from './webhook.js';

export interface SmtpTargetOptions {
  /** 로컬 개발용: 내부 주소, 임의 포트, 평문 접속을 허용한다 */
  allowPrivate: boolean;
}

/**
 * 등록과 발송 전에 하는 검사. 실제 접속은 createGuardedLookup으로 해야
 * 검사 직후 DNS 응답을 바꾸는 공격(rebinding)이 통하지 않는다. IP 리터럴은 조회를 거치지 않아 여기서 막는다.
 */
export async function assertSmtpTarget(
  host: string,
  port: number,
  { allowPrivate }: SmtpTargetOptions,
): Promise<void> {
  if (allowPrivate) {
    return;
  }

  if (!SMTP_PORTS.includes(port)) {
    throw new WebhookTargetError(
      'INVALID_URL',
      `SMTP port must be one of ${SMTP_PORTS.join(', ')}`,
    );
  }

  if (isIP(host)) {
    if (!isPublicAddress(host)) {
      throw new WebhookTargetError('BLOCKED_ADDRESS', 'SMTP host is a private address');
    }

    return;
  }

  await new Promise<void>((done, fail) => {
    createGuardedLookup()(host, { all: true }, (error) => (error ? fail(error) : done()));
  });
}
