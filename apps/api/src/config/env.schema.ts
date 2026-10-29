import { z } from 'zod';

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

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('30d'),

  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: bool.default(true),
  ASSET_PUBLIC_URL: z.string().url(),

  MAIL_PROVIDER: z.enum(['smtp', 'resend', 'noop']).default('smtp'),
  MAIL_FROM: z.string().default('Renoda <no-reply@keyif.local>'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  RESEND_API_KEY: z.string().optional().default(''),

  MAPTILER_API_KEY: z.string().optional().default(''),
  AI_MODEL: z.string().min(1).default('claude-haiku-5-5'),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  /** Empty = the SDK's own default host. Deliberately NOT the SDK's ANTHROPIC_BASE_URL, so a stray env var cannot redirect the key. */
  AI_BASE_URL: z.union([z.literal(''), z.string().url()]).optional().default(''),
  /** Ceiling for the whole AI feature per UTC month, summed from ai_calls.cost_micro_usd (AI-04 gate, S-3). 0 blocks all calls. */
  AI_MONTHLY_BUDGET_USD: z.coerce.number().finite().nonnegative().default(20),
  AI_LEASE_TTL_SECONDS: z.coerce.number().int().min(10).max(900).default(120),
  /** Distinct AI proposals one user may start per UTC day, charged or not (AI-04). */
  AI_PROPOSAL_DAILY_ATTEMPTS: z.coerce.number().int().min(1).default(10),
  /** Distinct text-to-room drafts one user may start per UTC day, whether or not they produced a room (AI-05). */
  AI_DRAFT_DAILY_LIMIT: z.coerce.number().int().min(1).default(20),
  /** Per-user ceiling on the UTC-month ai_calls spend, on top of AI_MONTHLY_BUDGET_USD (AI-04, AI-05). 0 blocks the user. */
  AI_USER_MONTHLY_BUDGET_USD: z.coerce.number().finite().nonnegative().default(0.5),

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
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}
