import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { AiError, type AiErrorCode } from './ai.errors';

/**
 * The one HTTP contract for AI failures (AI-04 and AI-05).
 *
 * Body shape (the shape `HttpExceptionFilter` writes): `{ statusCode, code, message, details? }`. `message` is a fixed
 * English sentence; provider text, prompts and the internal `AiErrorCode` never reach a body. None of these errors
 * debits the allowance.
 *
 * Feature errors that are not an `AiErrorCode` (AI_PROPOSAL_FAILED, AI_DAILY_LIMIT, AI_USER_BUDGET_EXCEEDED,
 * AI_DRAFT_LIMIT, ...) extend {@link AiHttpException}; the same {@link AiErrorFilter} then writes them, including
 * `Retry-After`.
 */
export class AiHttpException extends HttpException {
  constructor(
    status: number,
    readonly publicCode: string,
    message: string,
    readonly details?: unknown,
    readonly retryAfterSeconds?: number,
  ) {
    super({ statusCode: status, code: publicCode, message, ...(details !== undefined ? { details } : {}) }, status);
  }
}

interface Row {
  status: number;
  code: string;
  message: string;
  /** Fixed `Retry-After` seconds; `'error'` = from the error (default 30). */
  retryAfter?: number | 'error';
  /** Logged server side, never in the body. */
  log?: boolean;
}

const UNAVAILABLE: Row = {
  status: 503, code: 'AI_UNAVAILABLE', message: 'The AI assistant is temporarily unavailable. Please try again later.', retryAfter: 30, log: true,
};

/** `satisfies Record<AiErrorCode, Row>`: a new `AiErrorCode` fails to compile until it has a row. */
export const AI_HTTP_TABLE = {
  AI_BUSY: { status: 429, code: 'AI_BUSY', message: 'Another AI request of yours is still running. Wait for it and retry.', retryAfter: 10 },
  AI_RATE_LIMITED: { status: 429, code: 'AI_RATE_LIMITED', message: 'The AI service is busy. Please retry shortly.', retryAfter: 'error' },
  AI_BUDGET_EXCEEDED: { status: 503, code: 'AI_BUDGET_EXCEEDED', message: 'The AI assistant is paused for now. Please try again later.', retryAfter: 3600 },
  AI_UNAVAILABLE: { ...UNAVAILABLE, log: false },
  AI_TIMEOUT: { status: 504, code: 'AI_TIMEOUT', message: 'The AI assistant took too long to answer. Please try again.' },
  AI_NOT_CONFIGURED: UNAVAILABLE,
  AI_MODEL_UNPRICED: UNAVAILABLE,
  AI_PROVIDER_AUTH: UNAVAILABLE,
  AI_PROVIDER_REQUEST: UNAVAILABLE,
  AI_PROVIDER_ERROR: UNAVAILABLE,
  AI_ACCOUNTING_FAILED: UNAVAILABLE,
  AI_REFUSAL: { status: 422, code: 'AI_REFUSAL', message: 'The AI assistant could not help with this request.' },
  AI_INVALID_OUTPUT: { status: 502, code: 'AI_OUTPUT_FAILED', message: 'The AI assistant returned an unusable answer. Please try again.' },
  AI_MAX_TOKENS: { status: 502, code: 'AI_OUTPUT_FAILED', message: 'The AI assistant returned an unusable answer. Please try again.' },
  AI_INPUT_TOO_LARGE: { status: 422, code: 'AI_INPUT_TOO_LARGE', message: 'The request is too large for the AI assistant.' },
  AI_REQUEST_INVALID: { status: 500, code: 'AI_INTERNAL', message: 'Something went wrong on our side. Please try again.', log: true },
  AI_SLOT_INVALID: { status: 500, code: 'AI_INTERNAL', message: 'Something went wrong on our side. Please try again.', log: true },
  AI_ABORTED: { status: 408, code: 'AI_ABORTED', message: 'The request was cancelled.' },
} as const satisfies Record<AiErrorCode, Row>;

const logger = new Logger('AiHttp');

/** Maps an {@link AiError} to the shared HTTP exception. Logs only the internal code for the 5xx "our side" rows. */
export function toAiHttpException(error: AiError): AiHttpException {
  const row: Row = AI_HTTP_TABLE[error.code];
  if (row.log) logger.error({ code: error.code });
  const retryAfter = row.retryAfter === 'error' ? (error.retryAfterSeconds ?? 30) : row.retryAfter;
  return new AiHttpException(row.status, row.code, row.message, undefined, retryAfter);
}

/** Writes `AiError` and `AiHttpException` bodies with `Retry-After`; everything else falls through to HttpExceptionFilter. */
@Catch(AiError, AiHttpException)
export class AiErrorFilter implements ExceptionFilter {
  catch(exception: AiError | AiHttpException, host: ArgumentsHost): void {
    const http = exception instanceof AiError ? toAiHttpException(exception) : exception;
    const res = host.switchToHttp().getResponse<Response>();
    if (http.retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(Math.max(1, Math.ceil(http.retryAfterSeconds))));
    res.status(http.getStatus()).json(http.getResponse());
  }
}
