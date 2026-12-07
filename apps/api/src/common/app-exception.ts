import { HttpException, HttpStatus } from '@nestjs/common';
import { ERROR_CODES, type ErrorCode } from '@notifyhub/contracts';

export class AppException extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string,
    status: number,
    readonly details?: unknown,
  ) {
    super(message, status);
  }

  static unauthorized(message: string): AppException {
    return new AppException(ERROR_CODES.UNAUTHORIZED, message, HttpStatus.UNAUTHORIZED);
  }

  static forbidden(message: string): AppException {
    return new AppException(ERROR_CODES.FORBIDDEN, message, HttpStatus.FORBIDDEN);
  }

  static notFound(message: string): AppException {
    return new AppException(ERROR_CODES.NOT_FOUND, message, HttpStatus.NOT_FOUND);
  }

  static conflict(message: string): AppException {
    return new AppException(ERROR_CODES.CONFLICT, message, HttpStatus.CONFLICT);
  }

  static validation(message: string, details?: unknown): AppException {
    return new AppException(
      ERROR_CODES.VALIDATION_FAILED,
      message,
      HttpStatus.BAD_REQUEST,
      details,
    );
  }

  /** 한도를 넘었다. 헤더의 Retry-After는 호출한 쪽(가드)이 따로 붙인다. */
  static rateLimited(retryAfterSeconds: number): AppException {
    return new AppException(
      ERROR_CODES.RATE_LIMITED,
      'Too many requests. Retry after the time in the Retry-After header.',
      HttpStatus.TOO_MANY_REQUESTS,
      { retryAfterSeconds },
    );
  }
}
