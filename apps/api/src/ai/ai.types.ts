import type { Message, MessageParam, TextBlockParam, Tool } from '@anthropic-ai/sdk/resources/messages';
import type { AiLease } from './ai-lease.service';

/**
 * Largest `maxTokens` the client accepts per feature. AI-04 first attempts use smaller numbers; the cap is the raised value
 * its one truncation retry sends, so the retry really is a different request.
 */
export const AI_TOKEN_CAPS = {
  // AI-07 E8: the brief's first attempt was 3072 (long slot lists truncated at 2048). AI-18 3.4: first 4096, retry 6144 (an
  // AI-17 h4 brief with the 50-item ceiling wrote 3,318 tokens and paid a retry); the cap is the retry and stays above the first.
  brief: 6144,
  room: 4096,
  // AI-17 (rev 2 item 5): up to 30 slots; the first attempt scales with the slot count (`selectionTokens`), the retry is the cap.
  selection: 8192,
  relations: 6144,
  'layout-repair': 3072,
  'capture-judge': 1024,
  // AI-15: designer notes, one best-effort call after the proposal is finished (no retry, so first = cap). AI-16 F4: 512 -> 768
  // (1/14 live calls truncated at 512); the runner's worst-case check rises from 556 to 684 micro-USD, far below the per-proposal cap (0.02 USD then, AI-17: 0.03).
  notes: 768,
  // AI-20a: existing-item suggestions, one best-effort call in parallel with the notes (no retry, so first = cap; the first attempt
  // scales with the eligible rows, `existingMaxTokens`, and never exceeds this).
  existing: 4096,
  chat: 4000,
  'chat-router': 256,
  'chat-worker': 4000,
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
   * Hard wall-time limit of this whole call (token count + message), in ms from the moment `generate` starts. The client derives
   * the SDK request timeout from what is left of it and cuts the call off itself shortly after, whatever the SDK or the network
   * does. A pipeline passes the time left to its deadline; default 60 s.
   */
  timeoutMs?: number;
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
  /**
   * Conservative worst-case cost booked when the provider may have billed a call whose usage is unknown (abort, timeout,
   * connection loss after the request was sent). Only used while `usage` is null, so every spend cap still sees the call.
   */
  estimatedCostMicroUsd?: bigint;
  stopReason: string | null;
  outcome: AiOutcome;
  durationMs: number;
  /**
   * The value-free parse diagnostics of an `invalid_output` call (`parseFailureIssues`), for the eval's in-memory ledger only
   * (AI-07 E10c). `AiUsageService` never persists it: there is no column for it.
   */
  issues?: readonly string[];
}

/** Ledger rows of one operation (`AiUsageService.operationUsage`). */
export interface AiOperationUsage {
  rows: {
    feature: string; outcome: string; inputTokens: number | null; outputTokens: number | null;
    cacheReadTokens: number | null; cacheWriteTokens: number | null; costMicroUsd: bigint | null; durationMs: number;
    /** Only the eval's in-memory ledger fills it (`AiCallRecord.issues`); the database ledger has no such column. */
    issues?: readonly string[];
  }[];
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costMicroUsd: bigint;
  durationMs: number;
}

/** SDK-native tool history; one caller-owned lease can cover every call in a chat turn. */
export interface AiChatRequest {
  feature: 'chat' | 'chat-router' | 'chat-worker';
  model: string;
  userId?: string;
  operationId: string;
  system: TextBlockParam[];
  /** Number of frozen prefix blocks; volatile context follows this cache boundary. Defaults to all blocks. */
  stableSystemBlocks?: number;
  messages: MessageParam[];
  tools: Tool[];
  effort: 'low' | 'medium';
  maxTokens?: number;
  /** `none` keeps the tool definitions (history may contain tool_use blocks) but forbids a new call; default `auto`. */
  toolChoice?: 'auto' | 'none';
  lease?: AiLease;
  signal?: AbortSignal;
  /** Provisional text deltas; callers must clear them on refusal. Thinking is never exposed. */
  onText?: (text: string) => void;
  /** Called when the model starts a tool call in this response, so text streamed so far is known to be scratch prose. */
  onToolUse?: () => void;
  outputSchema?: Record<string, unknown>;
  maxCostMicroUsd?: bigint;
}

export interface AiChatResult {
  message: Message;
  callId: string;
  costMicroUsd: bigint;
  usage: AiUsage;
  durationMs: number;
}
