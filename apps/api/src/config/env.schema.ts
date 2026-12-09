import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { isAiModelPriced } from '../ai/ai-pricing';
import { evidenceStorageError } from './evidence-storage';
import { layoutCaptureDirError } from './layout-capture-dir';
import { privateStorageProblems } from './private-storage.config';

/** Empty or blank counts as unset (compose passes `${X:-}` as an empty string). */
const optionalString = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);

const bool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

/** Largest accepted value of a monthly AI budget setting, in USD: far above any real budget, far below an unlimited one. */
export const AI_BUDGET_MAX_USD = 100_000;
/** A monthly USD ceiling. An empty value coerces to 0 (fail closed: blocked, or capture off). */
const budgetUsd = (fallback: number) => z.coerce.number().finite().nonnegative().max(AI_BUDGET_MAX_USD).default(fallback);
const captureModel = (fallback: string) => z.string().trim().optional().transform((v) => v || fallback);
const CAPTURE_MODEL_SETTINGS = ['AI_CAPTURE_PRECHECK_MODEL', 'AI_CAPTURE_BUILD_MODEL', 'AI_CAPTURE_JUDGE_MODEL'] as const;

/**
 * Phase 3 owner decision 5 (2026-12-02): a STRICT mode flag. Trimmed and lower-cased; unset or empty = `fallback`; any other value fails
 * startup validation with a message naming the flag, the allowed values and the value given (e.g. "AI_RELATION_GRAPH must be one of
 * off|shadow (got 'active')"). Never silently treated as off at boot. Used by AI_RELATION_GRAPH; AI_GLOBAL_LAYOUT_SCORE follows the same rule.
 */
export const strictModeFlag = <const T extends readonly [string, ...string[]]>(name: string, values: T, fallback: T[number]) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() || undefined : v),
    z.enum(values, { error: (iss) => `${name} must be one of ${values.join('|')} (got '${String(iss.input)}')` }).default(fallback as never),
  );

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  API_PORT: z.coerce.number().int().positive().default(3000),
  API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  WEB_PUBLIC_URL: z.string().url().default('http://localhost:5173'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  /** Set to false only on a developer machine to run browser E2E suites; ignored in production. */
  RATE_LIMIT_ENABLED: bool.default(true),
  /** CV2-09 activation gate: while false every product/design read resolves recess depth 0 (inert); turn on per environment only after the editor and renderer shipped. */
  RECESS_ENABLED: bool.default(false),
  /** CV3 custom furniture: while false, new or changed CV3 scene content is refused (422 FEATURE_DISABLED); unchanged stored content stays saveable. */
  CUSTOM_FURNITURE_ENABLED: bool.default(false),
  /**
   * M9-3b rollout switch. While false (the default outside production; unset means true when NODE_ENV=production) the detector consent gates (model download, crop PUT, GEN photos, detector boxes
   * in a room POST) compute their decision, log a counter (no ids) and ALLOW; grant/withdraw, evidence and the purge on withdrawal
   * work regardless. Turn it on per environment once the phone ships the consent screens (3c).
   */
  DETECTOR_CONSENT_ENFORCED: bool.optional(),
  /**
   * MOD-1a modular sofas: while false, new or structurally changed compositions are refused (422 FEATURE_DISABLED); unchanged
   * stored ones stay saveable. A moved group is unchanged for the flag rule, but it still needs a loaded system revision to
   * lay out; with no system it is refused (422 COMPOSITION_SYSTEM_UNKNOWN).
   */
  MODULAR_ENABLED: bool.default(false),
  /**
   * CV2-16e0a stretchable products and host binding (`item-params-v1`, `item-host-v1`): while false, a new or changed
   * `params`/`host` on a placed item is refused (422 FEATURE_DISABLED); unchanged stored values stay saveable.
   */
  ITEM_PARAMS_ENABLED: bool.default(false),
  /**
   * CV2-21 layered curtain rails (`curtain-layers-v1`): while false, a new or changed `layers` on a curtain rail is refused
   * (422 FEATURE_DISABLED); unchanged stored layers stay saveable and removal-only edits (clearing a slot, shrinking or dropping
   * `layers`, removing the rail) are always allowed. Stored layers still render and validate (the geometry is data driven).
   */
  CURTAIN_LAYERS_ENABLED: bool.default(false),
  /**
   * CV2-25 skirting presets (`skirting-v1`): while false, new or changed skirting-v1 content on the baseboard (`profile`,
   * `productId`, `variantId`, `matchFloor`, `wallOverrides`) is refused (422 FEATURE_DISABLED); unchanged stored content stays
   * saveable and removal-only edits are always allowed. A client that did not declare `skirting-v1` is refused 409
   * SCENE_CAPABILITY_REQUIRED on a design that holds such content, whatever the flag.
   */
  SKIRTING_ENABLED: bool.default(false),
  /**
   * LV-8 ADR-1 free colour (`material-color-v1`): while false, a new or changed `colorHex` on a floor, wall, ceiling,
   * structure finish or baseboard is refused (422 FEATURE_DISABLED); unchanged stored colours stay saveable and removal-only
   * edits are always allowed. A client that did not declare `material-color-v1` is refused 409 SCENE_CAPABILITY_REQUIRED on a
   * design that holds a colour, whatever the flag.
   */
  MATERIAL_COLOR_ENABLED: bool.default(false),
  /**
   * LV-8 ADR-1 design layer (`design-zones-v1`, `design-walls-v1`, `design-openings-v1`): one flag per content family of
   * `SceneDocument.designZones` (floor zones, ceiling zones and ceiling presets; wall zones, new walls and joinery; ceiling openings and designed
   * openings). While false, a new or changed zone of the family is refused (422 FEATURE_DISABLED); unchanged stored zones stay saveable
   * and removal-only edits are always allowed. A client that did not declare the key is refused 409 SCENE_CAPABILITY_REQUIRED on a
   * design that holds such a zone, whatever the flag. ROLLBACK means flag off, never reverting the API (an older zod strips the layer).
   */
  DESIGN_ZONES_ENABLED: bool.default(false),
  DESIGN_WALLS_ENABLED: bool.default(false),
  DESIGN_OPENINGS_ENABLED: bool.default(false),
  /**
   * LV-8f-4 (`design-wall-openings-v1`): designed frame-only wall openings (`WALL_OPENING` zones: a window or balcony door that exists in one design
   * only). Same rule as the flags above: a new or changed zone is refused while false (422 FEATURE_DISABLED), stored ones stay saveable. Turn it
   * on only in the test environment until the web declares the key.
   */
  DESIGN_WALL_OPENINGS_ENABLED: bool.default(false),
  /**
   * LV-8k wall thickness: while false, a new or changed `thickness` of a room wall (`PATCH /rooms/:id` `wallThickness`) is refused
   * (422 FEATURE_DISABLED); clearing a value (`null`) and round-trips (the stored value sent again) are always allowed. Stored thicknesses
   * are kept on every PATCH whatever the flag. Roll back by flag, never by reverting the API (an older zod strips the field).
   */
  WALL_THICKNESS_ENABLED: bool.default(false),

  /**
   * M9-4 scan-to-editor matcher (docs/tasks/mobile/M9-4-scan-to-editor-matcher-worker.md §6). While false (the default) nothing is
   * queued and `GET /rooms/:id/match` answers 404 MATCH_DISABLED. When true only accounts with the ROOM_DETECTOR feature get runs.
   * The `matcher` container has its own switch of the same name in infra/.env.matcher.
   */
  ROOM_MATCH_ENABLED: bool.default(false),
  /**
   * M9-4 P1d calibration page (docs/tasks/mobile/M9-4-P1d-calibration-spec.md 2). All three must be set for the owner-only routes to answer; any
   * other state (flag off, an empty or malformed list) is 404 CALIBRATION_DISABLED. ADMIN_IDS: the owner's admin account(s); USER_IDS: the owner's
   * own test END_USER accounts whose rooms and crops may be shown. Comma-separated uuids.
   */
  ROOM_MATCH_CALIBRATION_ENABLED: bool.default(false),
  ROOM_MATCH_CALIBRATION_ADMIN_IDS: optionalString,
  ROOM_MATCH_CALIBRATION_USER_IDS: optionalString,

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  /**
   * M9-3D: key of the HMAC that pseudonymises the user id in `consent_evidence` (survives account deletion). Required in
   * production (>= 32 chars) and never derived from another secret; development and test use a fixed dev key. Keep it for as
   * long as evidence is kept: losing it makes old rows unlinkable to a person. Rotation: move the old value to
   * CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS and set a new one; rows carry the id of the key that made them.
   */
  CONSENT_EVIDENCE_HMAC_KEY: optionalString.pipe(z.string().min(32).optional()),
  CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS: optionalString.pipe(z.string().min(32).optional()),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('30d'),

  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: bool.default(true),
  ASSET_PUBLIC_URL: z.string().url(),
  /**
   * OC-05 capture evidence: a private bucket of its own with a key pair of its own (endpoint and region are the S3_ ones). All
   * three together or none; empty = evidence off (the upload answers 503). Checked in `validateEnv` (evidenceStorageError).
   */
  S3_EVIDENCE_BUCKET: z.string().trim().optional().default(''),
  S3_EVIDENCE_ACCESS_KEY_ID: z.string().trim().optional().default(''),
  S3_EVIDENCE_SECRET_ACCESS_KEY: z.string().trim().optional().default(''),
  /**
   * OC-05: optional, comma-separated public URL bases at which the evidence bucket could be served (its r2.dev URL, a custom
   * domain). The start-up check also tries an anonymous read there; an empty value adds nothing.
   */
  S3_EVIDENCE_PROBE_URLS: z.string().trim().optional().default(''),
  /**
   * M9-1a §4, all optional: a private bucket (no public URL, no CORS, presigned reads only) and its own token. Unset bucket →
   * the private store is off (detector downloads answer DETECTOR_NONE). Rules: config/private-storage.config.ts.
   */
  S3_PRIVATE_BUCKET: optionalString,
  S3_PRIVATE_ACCESS_KEY_ID: optionalString,
  S3_PRIVATE_SECRET_ACCESS_KEY: optionalString,

  MAIL_PROVIDER: z.enum(['smtp', 'resend', 'noop']).default('smtp'),
  MAIL_FROM: z.string().default('Renoda <no-reply@keyif.local>'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  RESEND_API_KEY: z.string().optional().default(''),

  MAPTILER_API_KEY: z.string().optional().default(''),
  AI_CHAT_ENABLED: bool.default(false),
  AI_CHAT_ANON_ENABLED: bool.default(false),
  AI_CHAT_MODEL_FAST: z.string().trim().min(1).default('claude-haiku-5-5'),
  AI_CHAT_MODEL_BALANCED: z.string().trim().min(1).default('claude-sonnet-5-5'),
  AI_CHAT_MODEL_STRONG: z.string().trim().min(1).default('claude-opus-5-5'),
  AI_MODEL: z.string().min(1).default('claude-haiku-5-5'),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  /** Empty = the SDK's own default host. Deliberately NOT the SDK's ANTHROPIC_BASE_URL, so a stray env var cannot redirect the key. */
  AI_BASE_URL: z.union([z.literal(''), z.string().url()]).optional().default(''),
  /**
   * Ceiling for every AI call per UTC month, capture included, summed from ai_calls.cost_micro_usd (AI-04 gate, S-3; OC-04 D2: one
   * hard total). 0 blocks all calls. At most AI_BUDGET_MAX_USD so a typo cannot make the ceiling effectively unlimited.
   */
  AI_MONTHLY_BUDGET_USD: budgetUsd(20),
  /**
   * OC-04 capture models: trimmed, empty = the default. Not refused at start (a bad value must not stop the API): an unpriced
   * model is logged once at start by name and fails each capture call on it with AI_MODEL_UNPRICED.
   */
  AI_CAPTURE_PRECHECK_MODEL: captureModel('claude-haiku-5-5'),
  /** Model of `capture-build` and `capture-review`. */
  AI_CAPTURE_BUILD_MODEL: captureModel('claude-opus-5-5'),
  AI_CAPTURE_JUDGE_MODEL: captureModel('claude-opus-5-5'),
  /**
   * OC-04: ceiling per UTC month for all capture features together, inside AI_MONTHLY_BUDGET_USD (the start is refused when it is
   * above it). 0 (the default) turns capture off: nothing is sent.
   */
  AI_CAPTURE_MONTHLY_BUDGET_USD: budgetUsd(0),
  /** OC-04: ceiling per UTC month for one vendor's capture features. 0 also turns capture off. */
  AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: budgetUsd(5),
  /**
   * AI-30 owner decision (2026-11-16): ceiling per UTC month for the chat features together (`AI_CHAT_FEATURES`), inside
   * AI_MONTHLY_BUDGET_USD (the start is refused when it is above it). Unset or empty = no separate chat ceiling (the whole-app
   * ceiling alone). 0 pauses chat. Only the chat calls' own rows count; a design proposal a chat turn starts is the `propose`
   * feature and counts against the whole-app ceiling only.
   */
  AI_CHAT_MONTHLY_BUDGET_USD: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().finite().nonnegative().max(AI_BUDGET_MAX_USD).optional()),
  AI_LEASE_TTL_SECONDS: z.coerce.number().int().min(10).max(900).default(120),
  /** DEPRECATED (AI-12 F5): no longer read; the per-plan `aiDailyAttempts` column decides. Accepted so an old .env still boots. */
  AI_PROPOSAL_DAILY_ATTEMPTS: z.unknown().optional(),
  /** Distinct text-to-room drafts one user may start per UTC day, whether or not they produced a room (AI-05). */
  AI_DRAFT_DAILY_LIMIT: z.coerce.number().int().min(1).default(20),
  /** DEPRECATED (AI-12 F5): no longer read; the per-plan `aiMonthlyCostCapCents` column decides. Accepted so an old .env still boots. */
  AI_USER_MONTHLY_BUDGET_USD: z.unknown().optional(),
  /**
   * AI-19 F: development aid, empty = off. An absolute directory outside any git checkout where the API writes the solver input of
   * each proposal's kept solve (ids and numbers only, newest 50 kept), so a phone run can be re-solved at $0. Refused in production.
   */
  AI_CAPTURE_LAYOUT_DIR: z.string().trim().optional().default(''),

  /**
   * AI-29 feature flags. They are read straight from process.env (`seatingGroupsEnabled`), and @nestjs/config copies only the keys
   * this schema keeps into process.env, so without these two lines a value in .env never reached the code and the flag stayed off.
   * Plain strings on purpose: the readers accept 1/true/on, the `bool` transform would reject `on`.
   */
  AI_SEATING_GROUPS: z.string().optional(),
  AI_SEATING_GENERATOR: z.string().optional(),
  /**
   * AI-30 Y2: the chat's targeted move (moveTargets/moveItemIds/moveReference* in propose_rearrange, the server referent resolver and the
   * lock), read straight from process.env by `targetedMoveEnabled` like the flags above (hence a plain string: unset = ON (owner decision 2026-12-09), 1/true/on = on, 0/false/off = the kill switch).
   * Independent of AI_SEATING_GROUPS, which gates only the seating generator/archetypes.
   */
  AI_TARGETED_MOVE: z.string().optional(),
  /**
   * AI-31 design rules: `off` (default; no resolver call, no evaluation), `shadow` (measured and reported to an observer only) or
   * `active` (a rule may steer a generator, and only with AI_SEATING_GROUPS on). Read by `designRulesMode` from process.env.
   * AI_DESIGN_RULES_OVERRIDES ("id:mode,id:mode") is bench/local only.
   */
  AI_DESIGN_RULES: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() || undefined : v), z.enum(['off', 'shadow', 'active']).default('off')),
  AI_DESIGN_RULES_OVERRIDES: z.string().optional(),
  /**
   * AI-31 D3: with 1/true/on the relations prompt gives every moved item its current pose (`now`: centreM, wall, faces) and one line saying
   * it is context, not a constraint. Read from process.env by `relationsContextEnabled`; default off (the request is then byte-identical).
   */
  AI_RELATIONS_CONTEXT: z.string().optional(),
  /**
   * AI-33 Phase 2 relation graph: `off` (default; nothing built) or `shadow` (the Spatial Relationship Graph is built and evaluated on the
   * final layout for a dev/bench observer only; it never changes placement, a score or the response). Any other value (including
   * `active`, reserved for Phase 3) is rejected at startup (`strictModeFlag`, owner decision 5: "AI_RELATION_GRAPH must be one of
   * off|shadow (got 'active')"). Read by `relationGraphMode` (apps/api/src/ai/propose/relation-graph.ts) from the process.env this schema
   * validated at boot; independent of AI_DESIGN_RULES.
   */
  AI_RELATION_GRAPH: strictModeFlag('AI_RELATION_GRAPH', ['off', 'shadow'], 'off'),
  /**
   * AI-33 Phase 3 global layout score: `off` (default; no candidate pool is built, byte-identical behaviour), `shadow` (the route-level
   * candidates of a proposal are ranked by the Global Layout Objective and traced for a dev/bench observer only; never changes the
   * response) or `experimental` (the objective's winner replaces the legacy winner, with or without an observer). Strict
   * (`strictModeFlag`): any other value fails startup ("AI_GLOBAL_LAYOUT_SCORE must be one of off|shadow|experimental (got '<value>')").
   * `experimental` is dev / bench only (O1): rejected at startup when NODE_ENV=production. Read by `globalLayoutScoreMode`
   * (apps/api/src/ai/propose/candidate-pool.ts); independent of AI_RELATION_GRAPH and AI_DESIGN_RULES.
   */
  AI_GLOBAL_LAYOUT_SCORE: strictModeFlag('AI_GLOBAL_LAYOUT_SCORE', ['off', 'shadow', 'experimental'], 'off'),
  /** Hierarchical search defaults to off. Production allows shadow evaluation only. */
  AI_HIERARCHICAL_LAYOUT: strictModeFlag('AI_HIERARCHICAL_LAYOUT', ['off', 'shadow', 'experimental'], 'off'),
  /**
   * S1.4 targeted executor (apps/api/src/ai/propose/targeted-executor.ts): `on` (DEFAULT when unset, owner decision 2026-12-09), `off` (the kill switch; byte-identical to the pre-executor behaviour), `shadow` (the legacy
   * path decides, the executor runs on the side and only a trace comparison is recorded) or `on` (a fully specified canonical targeted move
   * is executed directly: no A5 call, independent of AI_HIERARCHICAL_LAYOUT). Strict: any other value fails startup. Unlike the experimental
   * flags above, `on` is allowed in production (it is the production execution path for structured destinations) and is the default; set `off` to switch it off.
   */
  AI_TARGETED_EXECUTOR: strictModeFlag('AI_TARGETED_EXECUTOR', ['off', 'shadow', 'on'], 'on'),
  /**
   * S2.3 coordinated multi-action plan executor (apps/api/src/ai/propose/plan-proposal.ts): `on` (DEFAULT when unset; the plan result is returned), `off` (the kill switch; the chat tool does not
   * advertise `actions` and `POST .../ai/propose` refuses a `plan` with 400 PLAN_EXECUTOR_DISABLED, no fallback), `shadow` (the plan
   * is validated and executed on the server and the trace observed, but the response carries no scene) or `on` (the plan result is
   * returned). Strict: any other value fails startup. Allowed in production (owner decision 2026-12-09; `off` is the kill switch).
   */
  AI_SEMANTIC_CORRECTION: strictModeFlag('AI_SEMANTIC_CORRECTION', ['off', 'on'], 'off'),
  AI_ACTION_PLAN_EXECUTOR: strictModeFlag('AI_ACTION_PLAN_EXECUTOR', ['off', 'shadow', 'on'], 'on'),
  /** S3.3: deterministic tool-input normalisation + bounded recovery of recoverable tool-contract errors (shares the semantic correction budget). ON by default, also in production (owner decision 2026-12-09); `off` is the kill switch. */
  AI_TOOL_RECOVERY: strictModeFlag('AI_TOOL_RECOVERY', ['off', 'on'], 'on'),
  /** S3.3: bounded geometric replanning inside the plan executor's single budget; replanned results are approval-gated. Dev/test only. */
  AI_PLAN_REPLAN: strictModeFlag('AI_PLAN_REPLAN', ['off', 'on'], 'off'),
  /**
   * S4.5 Phase B: the development-only materialized layout-alternatives routes (`/designs/:id/ai/layout-alternatives`). `off` (default):
   * every route is 404 before any work. `on` is dev/test only and is rejected at startup when NODE_ENV=production.
   */
  AI_DESIGN_ALTERNATIVES_DEV: strictModeFlag('AI_DESIGN_ALTERNATIVES_DEV', ['off', 'on'], 'off'),

  /**
   * Worker threads that run the AI layout solver off the API event loop. Unset or empty = max(1, min(2, CPUs - 1)) (computed by
   * `AppConfigService.aiSolver`); 0 = solve inline on the event loop. At most 16.
   */
  AI_SOLVER_WORKERS: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.coerce.number().int().min(0).max(16).optional()),
  /** Longest one solve may run on a worker before the worker is terminated and replaced (the solve then fails like a spent deadline). */
  AI_SOLVER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),

  PLAN_FREE_USER_ROOMS: z.coerce.number().int().default(3),
  PLAN_FREE_USER_DESIGNS: z.coerce.number().int().default(3),
  PLAN_FREE_USER_PLACEMENTS: z.coerce.number().int().default(100),
  PLAN_FREE_VENDOR_LISTINGS: z.coerce.number().int().default(10),

  ASSET_MAX_TRIANGLES: z.coerce.number().int().default(50_000),
  ASSET_MAX_FILE_BYTES: z.coerce
    .number()
    .int()
    .default(5 * 1024 * 1024),
  ASSET_MAX_TEXTURE_PX: z.coerce.number().int().default(2048),

  ADMIN_EMAIL: z.string().email().default('admin@keyif.local'),
  ADMIN_PASSWORD: z.string().min(8).default('admin12345'),
}).superRefine((env, ctx) => {
  for (const problem of privateStorageProblems(env)) ctx.addIssue({ code: 'custom', path: [problem.path], message: problem.message });
  if (env.NODE_ENV === 'production' && !env.CONSENT_EVIDENCE_HMAC_KEY) {
    ctx.addIssue({ code: 'custom', path: ['CONSENT_EVIDENCE_HMAC_KEY'], message: 'is required in production (>= 32 characters, kept for as long as consent evidence is kept)' });
  }
  if (env.CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS && env.CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS === env.CONSENT_EVIDENCE_HMAC_KEY) {
    ctx.addIssue({ code: 'custom', path: ['CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS'], message: 'must differ from CONSENT_EVIDENCE_HMAC_KEY' });
  }
  if (env.NODE_ENV === 'production' && env.AI_HIERARCHICAL_LAYOUT === 'experimental') {
    ctx.addIssue({ code: 'custom', path: ['AI_HIERARCHICAL_LAYOUT'], message: 'AI_HIERARCHICAL_LAYOUT=experimental is dev/bench only' });
  }
  if (env.NODE_ENV === 'production' && env.AI_SEMANTIC_CORRECTION === 'on') {
    ctx.addIssue({ code: 'custom', path: ['AI_SEMANTIC_CORRECTION'], message: 'AI_SEMANTIC_CORRECTION=on is dev/test only' });
  }
  for (const flag of ['AI_PLAN_REPLAN', 'AI_DESIGN_ALTERNATIVES_DEV'] as const) {
    if (env.NODE_ENV === 'production' && env[flag] === 'on') ctx.addIssue({ code: 'custom', path: [flag], message: `${flag}=on is dev/test only` });
  }
  if (env.NODE_ENV === 'production' && env.AI_GLOBAL_LAYOUT_SCORE === 'experimental') {
    ctx.addIssue({ code: 'custom', path: ['AI_GLOBAL_LAYOUT_SCORE'], message: "AI_GLOBAL_LAYOUT_SCORE=experimental is dev/bench only and is not allowed when NODE_ENV=production (use off or shadow)" });
  }
});

export type Env = z.infer<typeof envSchema>;

export const DEPRECATED_AI_ENV = ['AI_PROPOSAL_DAILY_ATTEMPTS', 'AI_USER_MONTHLY_BUDGET_USD'] as const;

/** AI-12 F5: one line naming the deprecated AI limit variables that are set (non-empty), or null when none is. */
export function deprecatedAiEnvWarning(raw: Record<string, unknown>): string | null {
  const set = DEPRECATED_AI_ENV.filter((k) => raw[k] !== undefined && String(raw[k]).trim() !== '');
  if (set.length === 0) return null;
  return `Deprecated and ignored: ${set.join(', ')}. AI daily attempts and the per-user monthly cost cap are per plan now (admin plan screen); remove them from .env.`;
}

/** OC-04: the capture model settings (names only, never values) that name a model missing from the price table. */
export function unpricedCaptureModelSettings(env: Pick<Env, (typeof CAPTURE_MODEL_SETTINGS)[number]>): string[] {
  return CAPTURE_MODEL_SETTINGS.filter((name) => !isAiModelPriced(env[name]));
}

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const captureError = layoutCaptureDirError(result.data.AI_CAPTURE_LAYOUT_DIR, result.data.NODE_ENV);
  if (captureError) throw new Error(`Invalid environment configuration:\n  AI_CAPTURE_LAYOUT_DIR: ${captureError}`);
  // OC-04 D2 (one hard total): the capture ceiling lies inside the whole-app ceiling.
  if (result.data.AI_CAPTURE_MONTHLY_BUDGET_USD > result.data.AI_MONTHLY_BUDGET_USD) {
    throw new Error('Invalid environment configuration:\n  AI_CAPTURE_MONTHLY_BUDGET_USD: must not exceed AI_MONTHLY_BUDGET_USD (one shared AI budget)');
  }
  // AI-30: the chat ceiling lies inside the whole-app ceiling too.
  if (result.data.AI_CHAT_MONTHLY_BUDGET_USD !== undefined && result.data.AI_CHAT_MONTHLY_BUDGET_USD > result.data.AI_MONTHLY_BUDGET_USD) {
    throw new Error('Invalid environment configuration:\n  AI_CHAT_MONTHLY_BUDGET_USD: must not exceed AI_MONTHLY_BUDGET_USD (one shared AI budget)');
  }
  // OC-05: names settings only, never their values.
  const evidenceError = evidenceStorageError(result.data, raw.S3_REVIEW_BUCKET);
  if (evidenceError) throw new Error(`Invalid environment configuration:\n  ${evidenceError}`);
  const unpriced = unpricedCaptureModelSettings(result.data);
  if (unpriced.length > 0) {
    new Logger('Config').error(`Not a priced model: ${unpriced.join(', ')}. Capture calls on it fail with AI_MODEL_UNPRICED; the other AI features are unaffected.`);
  }
  const deprecated = deprecatedAiEnvWarning(raw);
  if (deprecated) new Logger('Config').warn(deprecated);
  return result.data;
}
