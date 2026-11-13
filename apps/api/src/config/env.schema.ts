import { Logger } from '@nestjs/common';
import { z } from 'zod';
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
  /** Ceiling for the whole AI feature per UTC month, summed from ai_calls.cost_micro_usd (AI-04 gate, S-3). 0 blocks all calls. */
  AI_MONTHLY_BUDGET_USD: z.coerce.number().finite().nonnegative().default(20),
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
   * lock), read straight from process.env by `targetedMoveEnabled` like the flags above (hence a plain string, 1/true/on, default off).
   * Independent of AI_SEATING_GROUPS, which gates only the seating generator/archetypes.
   */
  AI_TARGETED_MOVE: z.string().optional(),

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
});

export type Env = z.infer<typeof envSchema>;

export const DEPRECATED_AI_ENV = ['AI_PROPOSAL_DAILY_ATTEMPTS', 'AI_USER_MONTHLY_BUDGET_USD'] as const;

/** AI-12 F5: one line naming the deprecated AI limit variables that are set (non-empty), or null when none is. */
export function deprecatedAiEnvWarning(raw: Record<string, unknown>): string | null {
  const set = DEPRECATED_AI_ENV.filter((k) => raw[k] !== undefined && String(raw[k]).trim() !== '');
  if (set.length === 0) return null;
  return `Deprecated and ignored: ${set.join(', ')}. AI daily attempts and the per-user monthly cost cap are per plan now (admin plan screen); remove them from .env.`;
}

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const captureError = layoutCaptureDirError(result.data.AI_CAPTURE_LAYOUT_DIR, result.data.NODE_ENV);
  if (captureError) throw new Error(`Invalid environment configuration:\n  AI_CAPTURE_LAYOUT_DIR: ${captureError}`);
  const deprecated = deprecatedAiEnvWarning(raw);
  if (deprecated) new Logger('Config').warn(deprecated);
  return result.data;
}
