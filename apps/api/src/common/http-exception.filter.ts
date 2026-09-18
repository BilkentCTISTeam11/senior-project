import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { type Response } from 'express';

/**
 * One error shape for every client (NFR-USE-04: what went wrong + what to do next):
 *   { statusCode, code, message, details? }
 * `code` is a stable machine-readable identifier; `message` is human-readable.
 */
export interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const body = this.toBody(exception);
    if (body.statusCode >= 500) this.log.error({ err: exception }, body.message);
    res.status(body.statusCode).json(body);
  }

  private toBody(exception: unknown): ErrorBody {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();
      if (typeof raw === 'string') return { statusCode: status, code: codeFor(status), message: raw };
      const r = raw as Record<string, unknown>;
      // class-validator failures arrive as { message: string[] }.
      if (Array.isArray(r.message)) {
        return {
          statusCode: status,
          code: 'VALIDATION_FAILED',
          message: 'Some fields are invalid.',
          details: r.message,
        };
      }
      const { statusCode: _s, code, message, error: _e, details, ...rest } = r;
      // An explicit `details` wins; otherwise any extra keys become the details object.
      const extra = details !== undefined ? details : Object.keys(rest).length ? rest : undefined;
      return {
        statusCode: status,
        code: typeof code === 'string' ? code : codeFor(status),
        message: typeof message === 'string' ? message : String(r.error ?? codeFor(status)),
        ...(extra !== undefined ? { details: extra } : {}),
      };
    }
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong on our side. Please try again.',
    };
  }
}

function codeFor(status: number): string {
  return (
    {
      400: 'BAD_REQUEST',
      401: 'UNAUTHORIZED',
      403: 'FORBIDDEN',
      404: 'NOT_FOUND',
      409: 'CONFLICT',
      413: 'PAYLOAD_TOO_LARGE',
      422: 'UNPROCESSABLE',
      429: 'RATE_LIMITED',
    }[status] ?? 'ERROR'
  );
}
