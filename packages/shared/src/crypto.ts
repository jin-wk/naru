import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export const CURRENT_KEY_VERSION = 1;

/**
 * 키는 호출 시점에 읽는다. ESM에서는 import가 먼저 평가되므로
 * 모듈 최상단에서 process.env를 읽으면 .env 로딩 전에 값이 비어 있을 수 있다.
 * 버전 1은 ENCRYPTION_KEY, 버전 N(N>1)은 ENCRYPTION_KEY_V{N}을 사용한다.
 */
function getKey(version: number): Buffer {
  const name = version === 1 ? 'ENCRYPTION_KEY' : `ENCRYPTION_KEY_V${version}`;
  const hex = process.env[name];

  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(`${name} must be a 32-byte hex string`);
  }

  return Buffer.from(hex, 'hex');
}

/** 결과 형식: iv(12) | authTag(16) | ciphertext */
export function encryptJson(value: unknown, keyVersion = CURRENT_KEY_VERSION): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, getKey(keyVersion), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);

  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function decryptJson<T>(payload: Uint8Array, keyVersion: number): T {
  const buffer = Buffer.from(payload);
  const iv = buffer.subarray(0, IV_LENGTH);
  const tag = buffer.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = buffer.subarray(IV_LENGTH + TAG_LENGTH);

  const decipher = createDecipheriv(ALGORITHM, getKey(keyVersion), iv);
  decipher.setAuthTag(tag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  return JSON.parse(plaintext.toString('utf8')) as T;
}
