import type { ArgumentsHost } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AI_HTTP_TABLE, AiErrorFilter, AiHttpException, toAiHttpException } from './ai-http';
import { AiError, type AiErrorCode } from './ai.errors';

const CODES = Object.keys(AI_HTTP_TABLE) as AiErrorCode[];

function host() {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  return { res, host: { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost };
}

describe('ai-http table', () => {
  it('has a row for all 18 AiErrorCodes', () => {
    expect(CODES).toHaveLength(18);
    // keep in sync with ai.errors.ts: a new code fails typecheck (satisfies Record<AiErrorCode, Row>) and this list
    expect(CODES.sort()).toEqual([
      'AI_ABORTED', 'AI_ACCOUNTING_FAILED', 'AI_BUDGET_EXCEEDED', 'AI_BUSY', 'AI_INPUT_TOO_LARGE', 'AI_INVALID_OUTPUT',
      'AI_MAX_TOKENS', 'AI_MODEL_UNPRICED', 'AI_NOT_CONFIGURED', 'AI_PROVIDER_AUTH', 'AI_PROVIDER_ERROR', 'AI_PROVIDER_REQUEST',
      'AI_RATE_LIMITED', 'AI_REFUSAL', 'AI_REQUEST_INVALID', 'AI_SLOT_INVALID', 'AI_TIMEOUT', 'AI_UNAVAILABLE',
    ]);
  });

  it.each([
    ['AI_BUSY', 429, 'AI_BUSY', 10],
    ['AI_RATE_LIMITED', 429, 'AI_RATE_LIMITED', 30],
    ['AI_BUDGET_EXCEEDED', 503, 'AI_BUDGET_EXCEEDED', 3600],
    ['AI_UNAVAILABLE', 503, 'AI_UNAVAILABLE', 30],
    ['AI_TIMEOUT', 504, 'AI_TIMEOUT', undefined],
    ['AI_NOT_CONFIGURED', 503, 'AI_UNAVAILABLE', 30],
    ['AI_MODEL_UNPRICED', 503, 'AI_UNAVAILABLE', 30],
    ['AI_PROVIDER_AUTH', 503, 'AI_UNAVAILABLE', 30],
    ['AI_PROVIDER_REQUEST', 503, 'AI_UNAVAILABLE', 30],
    ['AI_PROVIDER_ERROR', 503, 'AI_UNAVAILABLE', 30],
    ['AI_ACCOUNTING_FAILED', 503, 'AI_UNAVAILABLE', 30],
    ['AI_REFUSAL', 422, 'AI_REFUSAL', undefined],
    ['AI_INVALID_OUTPUT', 502, 'AI_OUTPUT_FAILED', undefined],
    ['AI_MAX_TOKENS', 502, 'AI_OUTPUT_FAILED', undefined],
    ['AI_INPUT_TOO_LARGE', 422, 'AI_INPUT_TOO_LARGE', undefined],
    ['AI_REQUEST_INVALID', 500, 'AI_INTERNAL', undefined],
    ['AI_SLOT_INVALID', 500, 'AI_INTERNAL', undefined],
    ['AI_ABORTED', 408, 'AI_ABORTED', undefined],
  ] as const)('%s -> %i %s', (code, status, publicCode, retryAfter) => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const e = toAiHttpException(new AiError(code));
      expect(e.getStatus()).toBe(status);
      expect(e.getResponse()).toMatchObject({ statusCode: status, code: publicCode });
      expect(e.retryAfterSeconds).toBe(retryAfter);
    } finally { log.mockRestore(); }
  });

  it('uses the provider retry-after for AI_RATE_LIMITED', () => {
    expect(toAiHttpException(new AiError('AI_RATE_LIMITED', 42)).retryAfterSeconds).toBe(42);
  });

  it('bodies are {statusCode, code, message} and never carry an internal code or provider text', () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      for (const code of CODES) {
        const body = toAiHttpException(new AiError(code)).getResponse() as Record<string, unknown>;
        expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
        expect(typeof body.message).toBe('string');
        if (['AI_NOT_CONFIGURED', 'AI_MODEL_UNPRICED', 'AI_PROVIDER_AUTH', 'AI_PROVIDER_REQUEST', 'AI_PROVIDER_ERROR', 'AI_ACCOUNTING_FAILED', 'AI_REQUEST_INVALID', 'AI_SLOT_INVALID'].includes(code)) {
          expect(JSON.stringify(body)).not.toContain(code);
        }
      }
    } finally { log.mockRestore(); }
  });

  it('logs only the internal code for internal failures', () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      toAiHttpException(new AiError('AI_PROVIDER_AUTH'));
      expect(log).toHaveBeenCalledWith({ code: 'AI_PROVIDER_AUTH' });
    } finally { log.mockRestore(); }
  });
});

describe('AiErrorFilter', () => {
  it('writes an AiError with Retry-After', () => {
    const { res, host: h } = host();
    new AiErrorFilter().catch(new AiError('AI_BUSY'), h);
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '10');
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith({ statusCode: 429, code: 'AI_BUSY', message: expect.any(String) });
  });
  it('writes a feature exception with details and its own Retry-After; none when absent', () => {
    const a = host();
    new AiErrorFilter().catch(new AiHttpException(429, 'AI_DAILY_LIMIT', 'm', { limit: 10 }, 3600.2), a.host);
    expect(a.res.setHeader).toHaveBeenCalledWith('Retry-After', '3601');
    expect(a.res.json).toHaveBeenCalledWith({ statusCode: 429, code: 'AI_DAILY_LIMIT', message: 'm', details: { limit: 10 } });
    const b = host();
    new AiErrorFilter().catch(new AiHttpException(422, 'AI_PROPOSAL_FAILED', 'm', { reason: 'X' }), b.host);
    expect(b.res.setHeader).not.toHaveBeenCalled();
  });
});
