export type AiErrorCode =
  | 'AI_NOT_CONFIGURED' | 'AI_REQUEST_INVALID' | 'AI_INPUT_TOO_LARGE' | 'AI_MODEL_UNPRICED'
  | 'AI_REFUSAL' | 'AI_MAX_TOKENS' | 'AI_INVALID_OUTPUT' | 'AI_RATE_LIMITED'
  | 'AI_PROVIDER_AUTH' | 'AI_PROVIDER_REQUEST' | 'AI_TIMEOUT' | 'AI_UNAVAILABLE'
  | 'AI_PROVIDER_ERROR' | 'AI_ABORTED' | 'AI_ACCOUNTING_FAILED' | 'AI_SLOT_INVALID'
  | 'AI_BUSY' | 'AI_BUDGET_EXCEEDED';

/** Contains no provider payload, prompt, secret or underlying exception. */
export class AiError extends Error {
  constructor(readonly code: AiErrorCode, readonly retryAfterSeconds?: number) {
    super(code);
    this.name = new.target.name;
  }
}

export class AiRefusalError extends AiError {
  constructor() { super('AI_REFUSAL'); }
}
export class AiTruncatedError extends AiError {
  constructor() { super('AI_MAX_TOKENS'); }
}
export class AiInvalidOutputError extends AiError {
  constructor() { super('AI_INVALID_OUTPUT'); }
}
