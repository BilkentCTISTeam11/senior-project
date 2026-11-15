import { z } from 'zod';

/**
 * The matcher's own settings (M9-4 §3.1). It must NOT import `../config.ts`: that file demands the asset bucket's write key, which the
 * matcher never gets. Everything here is read from the environment the `matcher` compose service passes (infra/.env.matcher), and
 * `matcherEnvProblems` refuses to start when a secret that belongs to another service is present.
 */
const bool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');
const optional = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);

export const matcherEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.string().default('info'),
  /** Off by default: the process then idles and consumes nothing. */
  ROOM_MATCH_ENABLED: bool.default(false),
  /**
   * Owner decision 2026-11-15: an entry whose size is exact and unambiguous gets tier AUTO without a calibrated PHOTO table (core/size-auto.ts). Off by default;
   * runs already made keep the tiers they were made with (the run identity does not include this flag), so a new Save or a MATCHER_VERSION bump produces the new tiers.
   */
  ROOM_MATCH_SIZE_AUTO: bool.default(false),
  /**
   * Owner decision 2026-11-15 (after the first run on a real salon: rank 2 was always within the margin, so size-based AUTO placed nothing). With ROOM_MATCH_SIZE_AUTO
   * on, the rank-2 margin is not required: the best candidate (equal scores: colour distance, size error, product id) is placed and the entry is marked
   * `autoAmbiguous`. Meant until PHOTO similarity is calibrated. Off by default; without ROOM_MATCH_SIZE_AUTO it does nothing.
   */
  ROOM_MATCH_SIZE_AUTO_AMBIGUOUS: bool.default(false),
  /**
   * Owner decision 2026-11-15 (second): the one switch. off | exact (= ROOM_MATCH_SIZE_AUTO) | exact-ambiguous (= ROOM_MATCH_SIZE_AUTO + _AMBIGUOUS) | fits: every
   * suggestion that fits at scale 1 except Yaklaşık is placed (no axis tolerance beyond the engine's fit, no rank-2 margin); entries more than 3 cm / 5 % off are
   * marked `autoLoose`. When set it wins over the two older booleans, which keep working as aliases when it is not set (`sizeAutoModeOf`).
   */
  ROOM_MATCH_SIZE_AUTO_MODE: optional.pipe(z.enum(['off', 'exact', 'exact-ambiguous', 'fits']).optional()),
  /** The matcher's own database role (infra/matcher-db-role.sql): SELECT on rooms, crops and catalogue, INSERT/UPDATE on room_match_runs. */
  /** Required while the matcher is on (checked in `matcherEnvProblems`): an idle matcher needs no database. */
  DATABASE_URL: optional,
  REDIS_URL: z.string().default('redis://localhost:6379'),
  /** Private bucket (the crops) and the matcher's own Object-Read-only token. All three together or none (P1b reads crops with them). */
  S3_ENDPOINT: optional.pipe(z.string().url().optional()),
  S3_REGION: z.string().default('auto'),
  S3_FORCE_PATH_STYLE: bool.default(true),
  S3_PRIVATE_BUCKET: optional,
  S3_MATCHER_ACCESS_KEY_ID: optional,
  S3_MATCHER_SECRET_ACCESS_KEY: optional,
  /** The ONNX image embedder (SigLIP 2 base, fp32) and the sha256 that pins the file. Both together or none (none: PHOTO runs end PARTIAL). */
  ROOM_MATCH_EMBEDDER_MODEL: optional,
  ROOM_MATCH_EMBEDDER_SHA256: optional.pipe(z.string().regex(/^[0-9a-f]{64}$/).optional()),
  /** ONNX Runtime intra-op threads: the matcher must not take every core of the host (compose also caps `cpus`). */
  ROOM_MATCH_EMBEDDER_THREADS: z.coerce.number().int().min(1).max(8).default(2),
  /** Public catalogue images (the vector backfill CLI fetches from this origin only). */
  ASSET_PUBLIC_URL: optional.pipe(z.string().url().optional()),
});
export type MatcherConfig = z.infer<typeof matcherEnvSchema>;

/** Secrets of other services. The matcher has none of them by design: finding one means the wrong env file was loaded. */
export const FORBIDDEN_MATCHER_ENV = [
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'CONSENT_EVIDENCE_HMAC_KEY',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_PRIVATE_ACCESS_KEY_ID',
  'S3_PRIVATE_SECRET_ACCESS_KEY',
  'S3_EVIDENCE_ACCESS_KEY_ID',
  'S3_EVIDENCE_SECRET_ACCESS_KEY',
  'FAL_KEY',
  'FAL_API_KEY',
  'ANTHROPIC_API_KEY',
  'RESEND_API_KEY',
  'BLENDER_RUNNER_TOKEN',
] as const;

/** Names (never values) of the problems that stop the matcher from starting. */
/** In production any variable that looks like a credential is refused too (a name the list above does not know yet), except the matcher's own. */
const CREDENTIAL_NAME = /(SECRET|TOKEN|PASSWORD|API_KEY|HMAC|PRIVATE_KEY)/;

export function matcherEnvProblems(env: NodeJS.ProcessEnv): string[] {
  const forbidden = new Set<string>(FORBIDDEN_MATCHER_ENV.filter((name) => (env[name] ?? '').trim() !== ''));
  if (env.NODE_ENV === 'production') {
    for (const [name, value] of Object.entries(env)) {
      if ((value ?? '').trim() !== '' && CREDENTIAL_NAME.test(name) && !name.startsWith('S3_MATCHER_')) forbidden.add(name);
    }
  }
  const problems = [...forbidden].map((name) => `${name} must not be set in the matcher environment`);
  if (['true', '1'].includes((env.ROOM_MATCH_ENABLED ?? '').trim()) && !(env.DATABASE_URL ?? '').trim()) problems.push('DATABASE_URL is required while ROOM_MATCH_ENABLED is on');
  const s3 = [env.S3_PRIVATE_BUCKET, env.S3_MATCHER_ACCESS_KEY_ID, env.S3_MATCHER_SECRET_ACCESS_KEY].map((v) => (v ?? '').trim() !== '');
  if (s3.some(Boolean) && !s3.every(Boolean)) {
    problems.push('S3_PRIVATE_BUCKET, S3_MATCHER_ACCESS_KEY_ID and S3_MATCHER_SECRET_ACCESS_KEY must be set together or not at all');
  }
  const model = [env.ROOM_MATCH_EMBEDDER_MODEL, env.ROOM_MATCH_EMBEDDER_SHA256].map((v) => (v ?? '').trim() !== '');
  if (model.some(Boolean) && !model.every(Boolean)) problems.push('ROOM_MATCH_EMBEDDER_MODEL and ROOM_MATCH_EMBEDDER_SHA256 must be set together or not at all');
  if (s3.every(Boolean) && !(env.S3_ENDPOINT ?? '').trim()) problems.push('S3_ENDPOINT is required with the private bucket settings');
  return problems;
}

export function loadMatcherConfig(env: NodeJS.ProcessEnv): MatcherConfig {
  const problems = matcherEnvProblems(env);
  const parsed = matcherEnvSchema.safeParse(env);
  if (!parsed.success) problems.push(...parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  if (problems.length) throw new Error(`Invalid matcher environment:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  return (parsed as { data: MatcherConfig }).data;
}

export type SizeAutoMode = 'off' | 'exact' | 'exact-ambiguous' | 'fits';
/** The effective size-AUTO mode: ROOM_MATCH_SIZE_AUTO_MODE when set, else the two older booleans (ROOM_MATCH_SIZE_AUTO, then _AMBIGUOUS needs it). */
export function sizeAutoModeOf(c: Pick<MatcherConfig, 'ROOM_MATCH_SIZE_AUTO' | 'ROOM_MATCH_SIZE_AUTO_AMBIGUOUS' | 'ROOM_MATCH_SIZE_AUTO_MODE'>): SizeAutoMode {
  if (c.ROOM_MATCH_SIZE_AUTO_MODE) return c.ROOM_MATCH_SIZE_AUTO_MODE;
  if (!c.ROOM_MATCH_SIZE_AUTO) return 'off';
  return c.ROOM_MATCH_SIZE_AUTO_AMBIGUOUS ? 'exact-ambiguous' : 'exact';
}
/** The flags `processMatchJob` takes for a mode. */
export function sizeAutoFlags(mode: SizeAutoMode): { sizeAuto: boolean; sizeAutoAmbiguous: boolean; sizeAutoFits: boolean } {
  return { sizeAuto: mode !== 'off', sizeAutoAmbiguous: mode === 'exact-ambiguous' || mode === 'fits', sizeAutoFits: mode === 'fits' };
}
