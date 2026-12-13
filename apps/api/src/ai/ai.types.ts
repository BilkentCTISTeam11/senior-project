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
  listing: 900,
  // AI-17 (rev 2 item 5): up to 30 slots; the first attempt scales with the slot count (`selectionTokens`), the retry is the cap.
  selection: 8192,
  relations: 6144,
  'layout-repair': 3072,
  // OC-04 capture features (see AI_CAPTURE_FEATURES). Precheck: 2048, to be measured in 04b's live check (Haiku spends most of its
  // output on thinking). Review: 24 000 (a blueprint, OC-01; no caller). Judge: 6 000 (measured in OC-01: up to 1 783 used).
  // Build: 32 000 (OC-10a part 0: the owner's revision wrote 23 249 tokens, thinking included, 751 under the old cap of 24 000;
  // 1.25 x the most seen, rounded up). Only the frame and revise tasks ask for it; the other tasks' own caps are in
  // `photo-model/call-limits.ts`.
  'capture-precheck': 2048,
  'capture-build': 32_000,
  'capture-review': 24_000,
  'capture-judge': 6000,
  // OC-11 slice 2a: the refinement layer's INSPECT call (judges and locates in one closed answer, up to 8 findings). R9 plans
  // 1.5-2.5k of output; 8 000 leaves room for thinking at medium effort.
  'capture-refine': 8000,
  // AI-15: designer notes, one best-effort call after the proposal is finished (no retry, so first = cap). AI-16 F4: 512 -> 768
  // (1/14 live calls truncated at 512); the runner's worst-case check rises from 556 to 684 micro-USD, far below the per-proposal cap (0.02 USD then, AI-17: 0.03).
  notes: 768,
  'catalog-enrich': 768,
  // AI-20a: existing-item suggestions, one best-effort call in parallel with the notes (no retry, so first = cap; the first attempt
  // scales with the eligible rows, `existingMaxTokens`, and never exceeds this).
  existing: 4096,
  chat: 4000,
  'chat-router': 256,
  'chat-worker': 4000,
} as const;

export type AiFeature = keyof typeof AI_TOKEN_CAPS;

/**
 * OC-04: the capture features, the one list the client, the usage sums and the capture code share (OC-08 adds to it). They run on
 * their own model settings, against the whole-app ceiling and their own two ceilings (D2: one hard total), and carry a
 * `vendorId` (a canonical UUID) and no `userId`.
 */
export const AI_CAPTURE_FEATURES = ['capture-precheck', 'capture-build', 'capture-review', 'capture-judge', 'capture-refine'] as const satisfies readonly AiFeature[];
export type AiCaptureFeature = (typeof AI_CAPTURE_FEATURES)[number];

/** AI-30: the chat features, summed together against AI_CHAT_MONTHLY_BUDGET_USD (inside the whole-app ceiling). */
export const AI_CHAT_FEATURES = ['chat', 'chat-router', 'chat-worker'] as const satisfies readonly AiFeature[];

export function isCaptureFeature(feature: AiFeature): feature is AiCaptureFeature {
  return (AI_CAPTURE_FEATURES as readonly AiFeature[]).includes(feature);
}

/**
 * OC-10a part 5: the capture features that build a model. Inside the capture ceiling they have a ceiling of their own
 * (`AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD`), so that builds, at about ten times a judgement each, cannot use up what the judge
 * and the pre-check run on.
 */
export const AI_CAPTURE_BUILD_FEATURES = ['capture-build', 'capture-review'] as const satisfies readonly AiCaptureFeature[];

export function isCaptureBuildFeature(feature: AiFeature): feature is (typeof AI_CAPTURE_BUILD_FEATURES)[number] {
  return (AI_CAPTURE_BUILD_FEATURES as readonly AiFeature[]).includes(feature);
}

/**
 * The lease scopes of a capture call (`AiRequest.leaseScope`): which features may ask for one, and the scope's own lease TTL
 * in seconds (null = the global `AI_LEASE_TTL_SECONDS`, 120 by default).
 * - `judge` (OC-08): `vendor:<id>:judge`, the global TTL.
 * - `build` (OC-10a part 5): `vendor:<id>:build`, 400 s. The longest build call the spike measured took 242 s; its deadline is
 *   1.5 x that, 365 s (`photo-model/call-limits.ts`), and the lease must outlive the deadline by more than the client's 5 s
 *   margin. The global TTL is the TTL of every other AI lease, a customer's proposal lease included, so it is not raised.
 */
export const AI_LEASE_SCOPES = {
  judge: { features: ['capture-judge'], ttlSeconds: null },
  // OC-11 slice 2a: `vendor:<id>:refine`, the global TTL (an INSPECT call is a judgement's size), apart from the judge's lease
  // so that a vendor's refinement and its judgement of another scan never answer each other with AI_BUSY.
  refine: { features: ['capture-refine'], ttlSeconds: null },
  build: { features: AI_CAPTURE_BUILD_FEATURES, ttlSeconds: 400 },
} as const satisfies Record<string, { features: readonly AiCaptureFeature[]; ttlSeconds: number | null }>;
export type AiLeaseScope = keyof typeof AI_LEASE_SCOPES;

/** The lease TTL of a scope in seconds: its own, or the global one when it has none or no scope is given. */
export function leaseTtlSecondsOf(scope: AiLeaseScope | undefined, globalTtlSeconds: number): number {
  return (scope ? AI_LEASE_SCOPES[scope].ttlSeconds : null) ?? globalTtlSeconds;
}

export const AI_ENRICH_FEATURES = ['catalog-enrich'] as const satisfies readonly AiFeature[];
export type AiEnrichFeature = (typeof AI_ENRICH_FEATURES)[number];
export function isEnrichFeature(feature: AiFeature): feature is AiEnrichFeature {
  return (AI_ENRICH_FEATURES as readonly AiFeature[]).includes(feature);
}

/** The model settings `modelForFeature` reads (`AppConfigService.ai` and `.aiCapture` satisfy it). */
export interface AiModelSettings {
  readonly ai: { readonly model: string };
  /** `refineModel` (OC-11 slice 2a) is optional for hand-built settings; missing, `capture-refine` runs on the judge's model. */
  readonly aiCapture: { readonly precheckModel: string; readonly buildModel: string; readonly judgeModel: string; readonly refineModel?: string };
  readonly aiEnrich: { readonly model: string };
}

/**
 * Which capture model setting each capture feature runs on. Keyed by the capture feature type, so a feature added to
 * AI_CAPTURE_FEATURES without a setting here (or here without the list) is a compile error.
 */
export const AI_CAPTURE_MODEL_SETTING: Readonly<Record<AiCaptureFeature, keyof AiModelSettings['aiCapture']>> = {
  'capture-precheck': 'precheckModel',
  'capture-build': 'buildModel',
  'capture-review': 'buildModel',
  'capture-judge': 'judgeModel',
  'capture-refine': 'refineModel',
};

/**
 * The only feature-to-model mapping. Every existing feature runs on `AI_MODEL`; the capture settings are read only for a capture
 * feature, so a capture setting never affects an existing feature.
 */
export function modelForFeature(feature: AiFeature, config: AiModelSettings): string {
  if (isEnrichFeature(feature)) return config.aiEnrich.model;
  return isCaptureFeature(feature) ? config.aiCapture[AI_CAPTURE_MODEL_SETTING[feature]] ?? config.aiCapture.judgeModel : config.ai.model;
}

/**
 * OC-04 04b: the sum of the base64 `data` lengths of every image in one capture request. The client refuses a request above it
 * with AI_INPUT_TOO_LARGE; OC-08's judge sizes its frames so that its message stays under it.
 */
export const AI_CAPTURE_IMAGE_DATA_CHARS = 12 * 1_048_576;

/** Which ledger rows a monthly sum covers (`AiUsageService.monthlySpendMicroUsd`); none = every row. */
export type AiSpendScope = { features: readonly AiFeature[] };
/**
 * OC-04 04b: a photo or render, for the capture features only and only in a user message. `data` is plain base64 (no `data:`
 * prefix) whose first bytes match `mediaType`; `cache: true` puts a cache breakpoint on the block (at most two in a request).
 * The client neither resizes nor strips metadata: what is sent is what the caller prepared (OC-05).
 */
export type AiImageBlock = { type: 'image'; mediaType: 'image/jpeg' | 'image/png'; data: string; cache?: true };
/**
 * AI-22/AI-24: a server-re-encoded photo for the `listing` (up to 4) and `brief` (up to 10) features only. The caller (the listing
 * and brief services) has already decoded, resized, stripped metadata from and re-encoded it; the client only bounds it, and its
 * request schema admits only `image/jpeg`, `image/png` and `image/webp` here.
 */
export type AiSourceImageBlock = { type: 'image'; source: { type: 'base64'; mediaType: string; data: string } };
export type AiInputMessage = {
  role: 'user' | 'assistant';
  content: readonly ({ type: 'text'; text: string } | AiImageBlock | AiSourceImageBlock)[];
};

export interface AiRequest<T> {
  feature: AiFeature;
  userId?: string;
  vendorId?: string;
  operationId: string;
  systemPrefix: string;
  /**
   * The structured-output schema. Required for every feature except `capture-build` and `capture-review` (OC-04 04b): without it
   * the answer is plain JSON, read by `jsonOf`.
   */
  schema?: Record<string, unknown>;
  messages: readonly AiInputMessage[];
  /** `high` only for `capture-build` and `capture-review`. */
  effort: 'low' | 'medium' | 'high';
  maxTokens: number;
  parse: (json: unknown) => T;
  signal?: AbortSignal;
  /**
   * Hard wall-time limit of this whole call (token count + message), in ms from the moment `generate` starts. The client derives
   * the SDK request timeout from what is left of it and cuts the call off itself shortly after, whatever the SDK or the network
   * does. A pipeline passes the time left to its deadline; default 60 s. OC-04 04b: required for a capture feature, and at most
   * the lease TTL minus 5 s (the client renews the lease once before the call, never during it); the count step gets at most 30 s.
   * OC-10a part 5: the lease TTL is the scope's (`AI_LEASE_SCOPES`: 400 s for `build`), or a caller-owned lease's own.
   */
  timeoutMs?: number;
  /**
   * Per-user in-flight lease (S-3). A multi-call orchestrator (AI-04) acquires one lease for the whole proposal and
   * passes it to every call; without it the client takes a short lease for this single call when `userId` is set.
   */
  lease?: AiLease;
  /**
   * OC-08: a capture call may run under a lease subject of its own, `vendor:<vendorId>:judge` for `'judge'`, so that a vendor's
   * judge and its pre-check never answer each other with `AI_BUSY`. Only the lease changes: the in-process reserve and the vendor
   * ceiling stay keyed on `vendorId`. Refused (`AI_REQUEST_INVALID`) on any other feature.
   * OC-10a part 5: `'build'` (`vendor:<vendorId>:build`) for `capture-build` and `capture-review` only; its lease lives 400 s
   * instead of the global TTL (`AI_LEASE_SCOPES`), so a build call may take up to 395 s.
   */
  leaseScope?: AiLeaseScope;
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
