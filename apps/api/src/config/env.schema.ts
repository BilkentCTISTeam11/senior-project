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
  /** CV3 custom furniture: while false, new or changed CV3 scene content is refused (422 FEATURE_DISABLED); unchanged stored content stays saveable. */
  CUSTOM_FURNITURE_ENABLED: bool.default(false),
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

  PLAN_FREE_USER_ROOMS: z.coerce.number().int().default(1),
  PLAN_FREE_USER_DESIGNS: z.coerce.number().int().default(1),
  PLAN_FREE_USER_PLACEMENTS: z.coerce.number().int().default(50),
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
