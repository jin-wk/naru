// 고객 Webhook의 서명과, 고객이 지정한 URL로 안전하게 요청을 보내는 코드.
import { createHmac } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export const WEBHOOK_TIMESTAMP_HEADER = 'x-notifyhub-timestamp';
export const WEBHOOK_SIGNATURE_HEADER = 'x-notifyhub-signature';

/** HMAC-SHA256(secret, "timestamp.body") 의 hex */
export function signWebhook(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

const blockedV4 = new BlockList();

for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  blockedV4.addSubnet(network, prefix, 'ipv4');
}

// IPv6는 공인 유니캐스트(2000::/3)만 허용한다. 루프백, 사설, 링크 로컬, IPv4 매핑 주소는 모두 밖에 있다.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

// 2000::/3 안에서 IPv4를 품거나 문서용인 대역
const blockedV6 = new BlockList();
blockedV6.addSubnet('2001::', 32, 'ipv6');
blockedV6.addSubnet('2001:db8::', 32, 'ipv6');
blockedV6.addSubnet('2002::', 16, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);

  if (family === 4) {
    return !blockedV4.check(address, 'ipv4');
  }

  if (family === 6 && !address.includes('%')) {
    return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
  }

  return false;
}

export type WebhookTargetErrorCode =
  | 'INVALID_URL'
  | 'HTTPS_REQUIRED'
  | 'BLOCKED_ADDRESS'
  | 'DNS_FAILED';

export class WebhookTargetError extends Error {
  constructor(
    readonly code: WebhookTargetErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WebhookTargetError';
  }
}

type Resolve = (
  hostname: string,
  callback: (error: Error | null, addresses: LookupAddress[]) => void,
) => void;

const resolveAll: Resolve = (hostname, callback) => dnsLookup(hostname, { all: true }, callback);

/**
 * 연결에 실제로 쓰이는 DNS 조회를 대신한다. 확인한 주소로만 접속하게 되어
 * 검사 직후 DNS 응답을 바꾸는 공격(rebinding)이 통하지 않는다. IP 리터럴 URL은 조회를 거치지 않는다.
 */
export function createGuardedLookup(resolve: Resolve = resolveAll): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, (error, addresses) => {
      const [first] = addresses ?? [];

      if (error || !first) {
        callback(new WebhookTargetError('DNS_FAILED', 'Host could not be resolved'), '');

        return;
      }

      if (!addresses.every((entry) => isPublicAddress(entry.address))) {
        callback(
          new WebhookTargetError('BLOCKED_ADDRESS', 'Host resolves to a private address'),
          '',
        );

        return;
      }

      if (options.all) {
        callback(null, addresses);

        return;
      }

      callback(null, first.address, first.family);
    });
  };
}

export interface WebhookTargetOptions {
  /** 로컬 개발용: http와 내부 주소를 허용한다 */
  allowPrivate: boolean;
}

function parseTarget(target: string, { allowPrivate }: WebhookTargetOptions): URL {
  const url = URL.parse(target);

  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new WebhookTargetError('INVALID_URL', 'URL must be http(s) without credentials');
  }

  if (allowPrivate) {
    return url;
  }

  if (url.protocol !== 'https:') {
    throw new WebhookTargetError('HTTPS_REQUIRED', 'URL must use https');
  }

  const host = hostOf(url);

  if (isIP(host) && !isPublicAddress(host)) {
    throw new WebhookTargetError('BLOCKED_ADDRESS', 'URL points to a private address');
  }

  return url;
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');

/** 등록 시점 검사. 보낼 때도 다시 검사하므로 여기서는 잘못된 입력을 일찍 알려주는 역할이다. */
export async function assertWebhookTarget(
  target: string,
  options: WebhookTargetOptions,
): Promise<void> {
  const url = parseTarget(target, options);
  const host = hostOf(url);

  if (options.allowPrivate || isIP(host)) {
    return;
  }

  await new Promise<void>((done, fail) => {
    createGuardedLookup()(host, { all: true }, (error) => (error ? fail(error) : done()));
  });
}

export interface PostWebhookInput extends WebhookTargetOptions {
  url: string;
  body: string;
  headers: Record<string, string>;
  timeoutMs: number;
}

export type WebhookResponse =
  | { ok: true; status: number }
  | { ok: false; status?: number; code: string; message: string };

/**
 * 2xx만 성공이다. 리다이렉트는 따라가지 않으며, 응답 본문은 읽지 않고 연결을 끊는다.
 * 예외를 던지지 않고 결과로 알린다.
 */
export function postWebhook(input: PostWebhookInput): Promise<WebhookResponse> {
  return new Promise((done) => {
    const fail = (error: unknown) => done(toFailure(error));

    try {
      const url = parseTarget(input.url, input);
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const request = send(
        url,
        {
          method: 'POST',
          // 연결을 재사용하면 주소 검사를 건너뛰므로 매번 새로 연결한다.
          agent: false,
          headers: {
            ...input.headers,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(input.body),
          },
          signal: AbortSignal.timeout(input.timeoutMs),
          lookup: input.allowPrivate ? undefined : createGuardedLookup(),
        },
        (response) => {
          const status = response.statusCode ?? 0;
          response.destroy();

          done(
            status >= 200 && status < 300
              ? { ok: true, status }
              : { ok: false, status, code: `HTTP_${status}`, message: `Responded with ${status}` },
          );
        },
      );

      request.on('error', fail);
      request.end(input.body);
    } catch (error) {
      fail(error);
    }
  });
}

function toFailure(error: unknown): WebhookResponse {
  if (error instanceof WebhookTargetError) {
    return { ok: false, code: error.code, message: error.message };
  }

  const isTimeout = error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name);

  return {
    ok: false,
    code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
    message: error instanceof Error ? error.message : 'Request failed',
  };
}
