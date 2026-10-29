import type { AiLease } from './ai-lease.service';

export const AI_TOKEN_CAPS = {
  brief: 2048,
  room: 4096,
  selection: 4096,
  relations: 4096,
  'layout-repair': 2048,
  'capture-judge': 1024,
} as const;

export type AiFeature = keyof typeof AI_TOKEN_CAPS;
export type AiInputMessage = {
  role: 'user' | 'assistant';
  content: readonly (
    | { type: 'text'; text: string }
    | { type: 'image'; source: { type: 'base64'; mediaType: string; data: string } }
  )[];
};

export interface AiRequest<T> {
  feature: AiFeature;
  userId?: string;
  vendorId?: string;
  operationId: string;
  systemPrefix: string;
  schema: Record<string, unknown>;
  messages: readonly AiInputMessage[];
  effort: 'low' | 'medium';
  maxTokens: number;
  parse: (json: unknown) => T;
  signal?: AbortSignal;
  /**
   * Per-user in-flight lease (S-3). A multi-call orchestrator (AI-04) acquires one lease for the whole proposal and
   * passes it to every call; without it the client takes a short lease for this single call when `userId` is set.
   */
  lease?: AiLease;
}

export interface AiResult<T> {
  data: T;
  callId: string;
  model: string;
  durationMs: number;
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export type AiOutcome = 'success' | 'refusal' | 'truncated' | 'invalid_output' | 'provider_error' | 'aborted';

export interface AiCallRecord {
  operationId: string;
  userId?: string;
  vendorId?: string;
  feature: AiFeature;
  model: string;
  usage: AiUsage | null;
  stopReason: string | null;
  outcome: AiOutcome;
  durationMs: number;
}
