import { resolve } from 'node:path';

/** 모노레포 루트의 .env 경로. 앱은 cwd가 apps/* 이므로 ConfigModule에 절대 경로로 넘겨야 한다. */
export const ROOT_ENV_FILE = resolve(import.meta.dirname, '../../../.env');
