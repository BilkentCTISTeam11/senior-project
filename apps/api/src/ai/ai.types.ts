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
  /** Called immediately before each provider request. A caller may refuse the request by throwing. */
  beforeProviderRequest?: (kind: 'count' | 'generation') => void;
}

export interface AiChatResult {
  message: Message;
  callId: string;
  costMicroUsd: bigint;
  usage: AiUsage;
  durationMs: number;
}

// ---------------------------------------------------------------------------------------------- OC-17: `AiClient.converse`

/**
 * OC-17 (spec §5.2): the features of the tool-use conversation, `AiClient.converse`: the photo model's script agent
 * (`capture-build`) and its reviewer (`capture-review`). Both are build features: the `build` lease scope and the build ceiling.
 */
export const AI_CONVERSE_FEATURES = AI_CAPTURE_BUILD_FEATURES;
export type AiConverseFeature = (typeof AI_CONVERSE_FEATURES)[number];

/**
 * The models a `converse` call may name itself (`AiConverseRequest.model`), for the photo model's tier table (owner
 * decision 2026-12-13: Sonnet for a simple product, Opus for a curved one). Without a name the call runs on the
 * feature's setting (`AI_CAPTURE_BUILD_MODEL`). Haiku is not here: it is the classifier's, through `generate`.
 */
export const AI_CONVERSE_MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6'] as const;
export type AiConverseModel = (typeof AI_CONVERSE_MODELS)[number];

/** The limits of one `converse` request (spec §5.2). `generate` keeps its own, smaller ones. */
export const AI_CONVERSE_LIMITS = {
  /**
   * Largest `maxTokens`. With `maxPromptTokens` this is the worst case a call may reserve: 0.90 USD on Opus. A call reserves
   * for its own `maxTokens`: 16 000 (0.82 USD) for every tier row, 20 000 only for a COMPLEX round with OC-27 D1 on
   * (`AGENT_COMPLEX_LONG_CALL`). Was 16 000 before D1.
   */
  maxTokens: 20_000,
  /** The counted prompt above which a call is refused (AI_INPUT_TOO_LARGE); the runner prunes old images well before. */
  maxPromptTokens: 100_000,
  /**
   * OC-29 A1: the largest `AiConverseRequest.maxPromptTokens` a call may ask for instead (the DETAILED `sc-4c` agent, which
   * never prunes its history). The models' context is 1M tokens; this bound is the look-ahead's: a call reserves its prompt
   * as a cache write, 200 000 on Opus with 20 000 output is 1.40 USD, under the DETAILED start and revision reserves.
   */
  maxPromptTokensCeiling: 200_000,
  maxMessages: 120,
  /** Blocks of one message, and the text or image blocks inside one tool result (OC-33: 32, was 16: `sc-5g`'s zoom answers up to 12 regions in one). */
  maxBlocks: 96,
  maxToolResultBlocks: 32,
  /** Images in the whole request, those inside tool results included. */
  maxImages: 64,
  /**
   * OC-36: the most `AiConverseRequest.maxImages` and `maxImageDataChars` may ask for instead (a round with many product photos;
   * the provider takes 600 images and 128 MB a request, docs of 2026-12-22).
   */
  maxImagesCeiling: 96,
  maxImageDataCharsCeiling: 20 * 1_048_576,
  /** Cache breakpoints on message blocks. With the automatic one on the system prompt: three in a request. */
  maxMessageBreakpoints: 2,
  /** OC-21b: five since `sc-3` (zoom, build, check, finish and, in a first round, measure). */
  maxTools: 5,
  /**
   * The tool definitions as JSON, in bytes. OC-27 §4.2a correction 5: 12 288 since `sc-4a`, whose first-round tools (finish
   * with its colour regions) are 8 224 bytes; `sc-3`'s are 7 503. Was 8 192. OC-27 D (§5.0h): 13 312 since `sc-4e`, whose largest
   * first-round tools (measure with joints and marks, lean) are 13 017 bytes since §5.0i's trim (13 124 before); `sc-4d`'s largest are 12 287. Was 12 288.
   */
  maxToolsJsonBytes: 13_312,
  /**
   * One tool's description, in characters (as zod counts a string's length). OC-27 §5.0i: named here so the photo-model tests
   * hold every version's tools to the same number the envelope enforces (sc-4e's measure was 4 095 and could not start a round).
   */
  maxToolDescriptionChars: 4000,
  /** The request as JSON with every image's `data` emptied, in bytes: scripts travel inside `tool_use` inputs. */
  maxRequestJsonBytes: 2 * 1_048_576,
} as const;

/**
 * How long a cache breakpoint of a `converse` call lives. `5m` is the default and the only one that can be sent today:
 * `1h` is part of the request's shape, but the price table has no one-hour cache-write rate (`AI_PRICES.cacheWrite` is
 * the five-minute rate), so the client refuses it (AI_REQUEST_INVALID) rather than book a call at the wrong price
 * (spec §5.5, §17 item 28). `AI_CONVERSE_PRICED_CACHE_TTLS` gains `1h` together with its rate and its ledger column.
 */
export const AI_CONVERSE_CACHE_TTLS = ['5m', '1h'] as const;
export type AiConverseCacheTtl = (typeof AI_CONVERSE_CACHE_TTLS)[number];
export const AI_CONVERSE_PRICED_CACHE_TTLS: readonly AiConverseCacheTtl[] = ['5m'];

/** A tool the model may call. `input_schema` is a JSON Schema object, sent as it is. */
export interface AiToolDefinition {
  /** `^[a-z_]{1,32}$`, unique in the request. */
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/** A text block of a user message. `cache: true` puts a cache breakpoint on it (the moving breakpoint of the newest message). */
export type AiConverseTextBlock = { type: 'text'; text: string; cache?: true };
/** The result of one tool call: text and images, never nested results. `cache` as on a text block. */
export type AiToolResultBlock = {
  type: 'tool_result';
  /** The `id` of the `tool_use` block it answers: `^[0-9A-Za-z_]{1,64}$`. */
  tool_use_id: string;
  content: readonly ({ type: 'text'; text: string } | { type: 'image'; mediaType: 'image/jpeg' | 'image/png'; data: string })[];
  is_error?: boolean;
  cache?: true;
};
export type AiConverseUserBlock = AiConverseTextBlock | AiImageBlock | AiToolResultBlock;

/**
 * A block of an assistant message as the provider gave it: opaque to the client. It is validated for its type (and a
 * `tool_use` for its id, name and input object) and for size, and sent back as the very object it was given: thinking
 * blocks keep their signatures, and nothing is added, dropped or reordered. A block that carries `cache_control` is
 * refused: breakpoints are set only through `cache` on user blocks, where the client counts them.
 */
export type AiProviderBlock = { type: 'text' | 'thinking' | 'redacted_thinking' | 'tool_use'; [key: string]: unknown };

export type AiConverseMessage =
  | { role: 'user'; content: readonly AiConverseUserBlock[] }
  | { role: 'assistant'; content: readonly AiProviderBlock[] };

export interface AiConverseRequest {
  feature: AiConverseFeature;
  /** A verified `VendorProfile.id` (canonical uuid v7). A converse call is a vendor's, never a user's. */
  vendorId: string;
  operationId: string;
  systemPrefix: string;
  /** 1 to 5 tools (`AI_CONVERSE_LIMITS.maxTools`); with the system prompt they are the cached head of every call of the conversation. */
  tools: readonly AiToolDefinition[];
  /** Starts and ends with a user message. */
  messages: readonly AiConverseMessage[];
  effort: 'low' | 'medium' | 'high';
  /** At most `AI_CONVERSE_LIMITS.maxTokens`. */
  maxTokens: number;
  /** Required; at most the lease's TTL minus 5 s (395 s under `build`). The count step gets at most 30 s of it. */
  timeoutMs: number;
  /** Always `build` (`vendor:<vendorId>:build`). */
  leaseScope: 'build';
  /** A caller-owned `vendor:<vendorId>:build` lease spanning several calls; without it the call takes and releases its own. */
  lease?: AiLease;
  signal?: AbortSignal;
  /** One of `AI_CONVERSE_MODELS`; left out, the feature's setting. Priced, reserved and booked as the model that is sent. */
  model?: AiConverseModel;
  /** The TTL of every breakpoint of the call; left out, `5m`. See `AI_CONVERSE_CACHE_TTLS`: `1h` is refused until it is priced. */
  cacheTtl?: AiConverseCacheTtl;
  /**
   * OC-29 A1: the counted prompt above which this call is refused (AI_INPUT_TOO_LARGE), at most
   * `AI_CONVERSE_LIMITS.maxPromptTokensCeiling`; left out, `AI_CONVERSE_LIMITS.maxPromptTokens`. A caller's look-ahead
   * prices the same number (`captureCeilings`'s `promptTokens`).
   */
  maxPromptTokens?: number;
  /** OC-36: images this call may hold, at most `maxImagesCeiling`; left out, `AI_CONVERSE_LIMITS.maxImages`. */
  maxImages?: number;
  /** OC-36: base64 characters of image data this call may hold, at most `maxImageDataCharsCeiling`; left out, `AI_CAPTURE_IMAGE_DATA_CHARS`. */
  maxImageDataChars?: number;
  /**
   * OC-29 F: `none` sends `tool_choice: {type: "none"}` (the model answers without a tool; the tools stay in the request, so the
   * tools and system caches hold and the messages cache is written again). Left out, no `tool_choice` is sent.
   */
  toolChoice?: 'none';
  /**
   * OC-31: the provider drops the thinking blocks whose earlier turns have changed instead of refusing the request
   * (`thinking.block_binding.prefix_mismatch_behavior: "drop_block"`, beta). Only for a conversation known to hold such a change,
   * and then on every later request of it; left out, a change is refused (`AiPrefixMismatchError`) and so stays visible.
   */
  dropBoundThinking?: true;
}

export interface AiConverseResult {
  /** The answer's blocks as plain JSON values: append them to the conversation unchanged. */
  content: AiProviderBlock[];
  /** `tool_use`: run the tools and send their results; `end_turn`: the model stopped without asking for a tool. */
  stopReason: 'end_turn' | 'tool_use';
  usage: AiUsage;
  callId: string;
  model: string;
  durationMs: number;
}
