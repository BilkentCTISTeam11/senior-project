import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { type Response } from 'express';
import {
  FAMILY_CONSTRAINTS,
  FAMILY_ERROR_CODES,
  FAMILY_MEMBER_NOT_BUNDLE_MESSAGE,
  familyConstraintViolation,
} from '../catalog/product-families';
import { modularMappingViolation } from '../modular-systems/mapping-errors';
import { isCommerceReservationConflict } from '../commerce/payments/reservation-errors';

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
    this.write(res, body);
  }

  /** How the body is sent. A route with stricter response rules (a private image proxy) overrides this one step. */
  protected write(res: Response, body: ErrorBody): void {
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
    // P3-2a: the JSON body parser's size limit (100 kB) is a client error, not a 500.
    if (isBodyTooLarge(exception)) {
      return { statusCode: HttpStatus.PAYLOAD_TOO_LARGE, code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' };
    }
    if (isCommerceReservationConflict(exception)) {
      return { statusCode: HttpStatus.CONFLICT, code: 'COMMERCE_STOCK_RESERVED', message: 'This stock is reserved for a pending checkout.' };
    }
    // CV2-05v-2c: a refusal of the product-family triggers (also from a failed COMMIT of the deferred ones) is a 409.
    // Only the five named family constraints are mapped; any other database error keeps the 500 below, and no SQL text,
    // table or constraint name reaches the body.
    const family = familyConstraintViolation(exception);
    if (family === FAMILY_CONSTRAINTS.notBundle) {
      return { statusCode: HttpStatus.CONFLICT, code: FAMILY_ERROR_CODES.memberNotBundle, message: FAMILY_MEMBER_NOT_BUNDLE_MESSAGE };
    }
    if (family) {
      return {
        statusCode: HttpStatus.CONFLICT,
        code: FAMILY_ERROR_CODES.constraint,
        message: 'This change would break the rules of the product family the product belongs to.',
      };
    }
    // MOD-1b review: an ordinary product write (vendor category edit, import, admin bundle flag, variant move, category
    // reparent) that a modular mapping trigger refuses is a 409 naming the rule, never a 500; no SQL text reaches the body.
    const modular = modularMappingViolation(exception);
    if (modular) {
      return {
        statusCode: HttpStatus.CONFLICT,
        code: 'PRODUCT_MODULAR_MAPPED',
        message: 'This product is a module of a modular system, and this change would break its mapping. Unmap it first.',
        details: { constraint: modular },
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

/** body-parser's error for a body over its `limit` (express `json()`), raised before any route runs. */
function isBodyTooLarge(exception: unknown): boolean {
  if (typeof exception !== 'object' || exception === null) return false;
  const e = exception as { type?: unknown; status?: unknown };
  return e.type === 'entity.too.large' && e.status === 413;
}
