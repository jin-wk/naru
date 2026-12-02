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
}
