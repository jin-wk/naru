import { StandardSchemaValidationPipe } from '@nestjs/common';
import { AppException } from './app-exception.js';

/** Nest 12 내장 Standard Schema 파이프에 에러 형식만 연결한다. zod 스키마는 @Body({ schema })로 지정한다. */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    exceptionFactory: (issues) =>
      AppException.validation(
        'Request validation failed',
        issues.map((issue) => ({
          path: issue.path?.map((segment) =>
            typeof segment === 'object' ? String(segment.key) : String(segment),
          ),
          message: issue.message,
        })),
      ),
  });
}
