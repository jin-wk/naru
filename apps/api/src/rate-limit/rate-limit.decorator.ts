import { SetMetadata } from '@nestjs/common';

export type RateLimitClass = 'batch';

export const RATE_LIMIT_CLASS = 'rate-limit-class';

/** 읽기/쓰기 구분 대신 이 요청만의 한도 종류를 쓴다. */
export const RateLimited = (kind: RateLimitClass) => SetMetadata(RATE_LIMIT_CLASS, kind);
