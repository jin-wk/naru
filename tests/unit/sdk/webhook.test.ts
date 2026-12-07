import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseWebhookEvent,
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  WebhookSignatureError,
} from '@notifyhub/sdk/webhook';
import {
  WEBHOOK_SIGNATURE_HEADER as SERVER_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER as SERVER_TIMESTAMP_HEADER,
  signWebhook,
} from '@notifyhub/shared';

const secret = 'whsec_test';
const now = new Date('2026-12-07T00:00:00Z');
const timestamp = Math.floor(now.getTime() / 1000);
const body = JSON.stringify({
  id: 'evt_1',
  type: 'delivery.sent',
  createdAt: now.toISOString(),
  data: { messageId: 'msg_1', channelType: 'SLACK' },
});

// 서버가 실제로 쓰는 signWebhook으로 서명해서, SDK와 서버의 계산이 어긋나면 여기서 잡힌다.
const signed = (overrides: Record<string, string> = {}) => ({
  [SERVER_TIMESTAMP_HEADER]: String(timestamp),
  [SERVER_SIGNATURE_HEADER]: signWebhook(secret, timestamp, body),
  ...overrides,
});

describe('verifyWebhookSignature', () => {
  it('uses the same header names and signature as the server', () => {
    assert.equal(WEBHOOK_TIMESTAMP_HEADER, SERVER_TIMESTAMP_HEADER);
    assert.equal(WEBHOOK_SIGNATURE_HEADER, SERVER_SIGNATURE_HEADER);
    assert.ok(verifyWebhookSignature({ secret, headers: signed(), body, now }));
  });

  it('rejects a changed body, a wrong secret and a malformed signature', () => {
    assert.equal(
      verifyWebhookSignature({ secret, headers: signed(), body: `${body} `, now }),
      false,
    );
    assert.equal(verifyWebhookSignature({ secret: 'other', headers: signed(), body, now }), false);
    assert.equal(
      verifyWebhookSignature({
        secret,
        headers: signed({ [SERVER_SIGNATURE_HEADER]: 'abc' }),
        body,
        now,
      }),
      false,
    );
  });

  it('rejects requests outside the tolerance, in both directions', () => {
    const later = new Date(now.getTime() + 301_000);
    const earlier = new Date(now.getTime() - 301_000);

    assert.equal(verifyWebhookSignature({ secret, headers: signed(), body, now: later }), false);
    assert.equal(verifyWebhookSignature({ secret, headers: signed(), body, now: earlier }), false);
    assert.ok(
      verifyWebhookSignature({
        secret,
        headers: signed(),
        body,
        now: later,
        toleranceSeconds: 600,
      }),
    );
  });

  it('rejects missing or non-numeric headers', () => {
    assert.equal(verifyWebhookSignature({ secret, headers: {}, body, now }), false);
    assert.equal(
      verifyWebhookSignature({
        secret,
        headers: signed({ [SERVER_TIMESTAMP_HEADER]: 'soon' }),
        body,
        now,
      }),
      false,
    );
  });

  it('reads Node-style headers (any case, arrays) and Fetch Headers', () => {
    const upper = {
      'X-NotifyHub-Timestamp': String(timestamp),
      'X-NotifyHub-Signature': [signWebhook(secret, timestamp, body)],
    };

    assert.ok(verifyWebhookSignature({ secret, headers: upper, body, now }));
    assert.ok(verifyWebhookSignature({ secret, headers: new Headers(signed()), body, now }));
  });
});

describe('parseWebhookEvent', () => {
  it('returns the event once the signature is valid', () => {
    const event = parseWebhookEvent({ secret, headers: signed(), body, now });

    assert.equal(event.id, 'evt_1');
    assert.equal(event.type, 'delivery.sent');
  });

  it('throws instead of parsing an unverified body', () => {
    assert.throws(
      () => parseWebhookEvent({ secret: 'other', headers: signed(), body, now }),
      WebhookSignatureError,
    );
  });
});
