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
/**
 * OC-21b: a request the client refused before sending anything, with WHY: a field path and a code (zod's issue code or a
 * fixed tag such as `messages.images`), never a value, a text or an image. For internal logs only; an HTTP response maps
 * the code alone (`toAiHttpException`).
 */
export class AiRequestInvalidError extends AiError {
  constructor(readonly reason: string) { super('AI_REQUEST_INVALID'); }
}
/**
 * P0 merge review B2: a call the client never sent because its budget check could not be made before the send (the shared
 * ledger's store down, a spend read that failed, stale epochs past the retries: the ledger's `AI_ACCOUNTING_FAILED`). Its
 * code is the transient `AI_UNAVAILABLE`, so a caller's failure table treats it as a passing fault; `notSent` tells a caller
 * that counts calls before sending them (the DETAILED round's `round_calls`) that this one may be given back. Nothing was
 * billed and no ledger row was written. (`AI_ACCOUNTING_FAILED` itself keeps one meaning: sent, but the usage is unusable.)
 */
export class AiNotSentError extends AiError {
  readonly notSent = true as const;
  constructor() { super('AI_UNAVAILABLE'); }
}
/**
 * OC-31: the provider's prefix check refused a conversation (HTTP 400, "The block is bound to a different conversation"):
 * something before a thinking block differs from what the model saw when it wrote it. Nothing was generated or billed. The caller
 * goes on by sending the conversation again, and from then on always, with `AiConverseRequest.dropBoundThinking`.
 */
export class AiPrefixMismatchError extends AiError {
  constructor() { super('AI_PROVIDER_REQUEST'); }
}
export class AiInvalidOutputError extends AiError {
  /**
   * Privacy-safe parse diagnostics (`ai-parse-diagnostics.ts`: schema paths and issue codes only, never values) for internal
   * logs and the AI-07 eval; never sent in an HTTP response (`toAiHttpException` maps the code only).
   */
  constructor(readonly issues: readonly string[] = []) { super('AI_INVALID_OUTPUT'); }
}

/**
 * S6: a chat call's worst-case cost exceeds what is left of the turn's provider-cost budget (the turn ceiling per mode, capped
 * by the user's monthly AI cost cap; ChatAccessService.turnBudgetMicroUsd); distinct from the global budget guard. The turn's
 * credits were charged up front; the chat SSE reports this as CHAT_TURN_LIMIT (the answer got too long), never as a credits upsell.
 */
export class AiChatCreditsError extends AiError {
  constructor() { super('AI_BUDGET_EXCEEDED'); }
}
