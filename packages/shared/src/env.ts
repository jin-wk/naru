import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** 모노레포 루트의 .env를 로드한다. 이미 설정된 환경 변수(실제 env)가 우선한다. */
export function loadRootEnv(): void {
  const file = resolve(import.meta.dirname, '../../../.env');

  if (existsSync(file)) {
    process.loadEnvFile(file);
  }
}

export function requireEnv(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }

  return value;
}
