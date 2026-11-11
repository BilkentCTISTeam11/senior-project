/** No ambient configuration loading. Resolve and validate before creating any connection. */
export type ImportProfile =
  'e2e' | 'local-catalog' | 'live' | 'live-rehearsal' | 'scratch' | 'm9-catalog';
/**
 * CV2-16b1a §6: the `scratch` profile is a throw-away local database that a reviewed runner creates and drops. Its name comes from
 * `CATALOG_IMPORT_SCRATCH_DB` and must match this pattern, which never accepts a named database (`keyif`, `keyif_catalog`,
 * `keyif_catalog_e2e`, `keyif_mobile*`, `keyif_editor`, `keyif_restore_rehearsal`) nor the 16a runner names (`cv216_<hex>`).
 */
export const SCRATCH_DATABASE_PATTERN = /^keyif_cv216_scratch_[a-f0-9]{8}$/;
/**
 * CV2-05f3 (B1): the live-class profiles talk to the production-shaped stack: host `postgres`, bucket `renoda-demo`, the R2 endpoint and
 * `https://assets.renoda.app`. `live-rehearsal` is the restored live copy (database `keyif_restore_rehearsal`) with the real, already uploaded objects.
 * Every guard that once tested `profile === 'live'` asks this predicate instead, so a new live-class profile cannot silently take a local branch.
 */
export const isLiveClass = (profile: string): profile is 'live' | 'live-rehearsal' =>
  profile === 'live' || profile === 'live-rehearsal';
export const REHEARSAL_DATABASE = 'keyif_restore_rehearsal';
export interface ImportTarget {
  profile: ImportProfile;
  databaseUrl: string;
  database: string;
  port: number;
  bucket: string;
  publicUrl: string;
  /** m9-catalog only: the local Postgres container's bridge address (M9_CATALOG_SERVER_ADDR), see assertLocalServer. */
  serverAddr?: string;
}
export interface ProfileOptions {
  /**
   * The live acknowledgement (`--ack` + `--plan-sha256`) protects writes. Read-only modes (`snapshot`, `plan`)
   * run on `live` without it, because the plan digest is the output of `plan`. Default is mutating (fail closed).
   */
  mutating?: boolean;
  ack?: string;
  planSha?: string;
  /**
   * `local-seed --assets remote` (§2.15): rows carry `https://assets.renoda.app/<key>` directly. Only the
   * `local-catalog` profile may use it, and only with exactly that public URL. Never a default.
   */
  remoteAssets?: boolean;
}
/**
 * Public-URL hosts a LOCAL profile may write into the local DB (owner decision 2026-10-28): loopback, and exactly
 * the owner's machine mDNS name, so a phone on the LAN can load the local assets. Never used for `live`
 * (which pins `https://assets.renoda.app`) nor for `--assets remote`.
 */
export const LOCAL_PUBLIC_HOSTS: readonly string[] = Object.freeze([
  'localhost',
  '127.0.0.1',
  '[::1]',
  'ulass-macbook-pro.local',
]);
export function resolveProfile(
  env: Record<string, string | undefined>,
  profile: string,
  options: ProfileOptions = {},
): ImportTarget {
  const { ack, planSha } = options;
  const mutating = options.mutating !== false;
  const fail = () => {
    throw new Error('unexpected_target');
  };
  if (!['e2e', 'local-catalog', 'live', 'live-rehearsal', 'scratch'].includes(profile))
    return fail();
  // The scratch profile is never reachable with a live or rehearsal switch, nor in a production process.
  if (
    profile === 'scratch' &&
    (!SCRATCH_DATABASE_PATTERN.test(env.CATALOG_IMPORT_SCRATCH_DB ?? '') ||
      env.CATALOG_IMPORT_LIVE !== undefined ||
      env.CATALOG_IMPORT_REHEARSAL !== undefined ||
      env.NODE_ENV === 'production' ||
      options.remoteAssets)
  )
    return fail();
  let url: URL;
  try {
    url = new URL(env.DATABASE_URL ?? '');
  } catch {
    return fail();
  }
  const database =
    profile === 'live'
      ? 'keyif'
      : profile === 'live-rehearsal'
        ? REHEARSAL_DATABASE
        : profile === 'e2e'
          ? 'keyif_catalog_e2e'
          : profile === 'scratch'
            ? env.CATALOG_IMPORT_SCRATCH_DB!
            : 'keyif_catalog';
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const liveClass = isLiveClass(profile);
  const bucket = liveClass ? 'renoda-demo' : 'keyif-catalog';
  const publicUrl = env.ASSET_PUBLIC_URL ?? '';
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.pathname !== `/${database}` ||
    url.hash ||
    [...url.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public') ||
    (liveClass ? url.hostname !== 'postgres' : !local) ||
    (url.port || '5432') !== '5432' ||
    env.S3_BUCKET !== bucket
  )
    return fail();
  let assets: URL;
  try {
    assets = new URL(publicUrl);
  } catch {
    return fail();
  }
  if (assets.username || assets.password || assets.search || assets.hash) return fail();
  if (liveClass) {
    // `live` needs CATALOG_IMPORT_LIVE=1; `live-rehearsal` needs CATALOG_IMPORT_REHEARSAL=1 and refuses CATALOG_IMPORT_LIVE (set -> unexpected_target),
    // and `live` refuses the rehearsal switch, so neither switch can open the other profile.
    const switches =
      profile === 'live'
        ? env.CATALOG_IMPORT_LIVE === '1' && !env.CATALOG_IMPORT_REHEARSAL
        : env.CATALOG_IMPORT_REHEARSAL === '1' && !env.CATALOG_IMPORT_LIVE;
    if (
      publicUrl !== 'https://assets.renoda.app' ||
      !switches ||
      (mutating && (!planSha?.match(/^[a-f0-9]{64}$/) || ack !== planSha.slice(0, 12)))
    )
      return fail();
  } else if (options.remoteAssets) {
    if (profile !== 'local-catalog' || publicUrl !== 'https://assets.renoda.app') return fail();
  } else if (
    // m7: a local profile writes only loopback URLs into the local DB (and HEADs only loopback hosts).
    !['http:', 'https:'].includes(assets.protocol) ||
    !LOCAL_PUBLIC_HOSTS.includes(assets.hostname) ||
    assets.pathname !== '/keyif-catalog'
  )
    return fail();
  url.search = '';
  return {
    profile: profile as ImportProfile,
    databaseUrl: url.href,
    database,
    port: 5432,
    bucket,
    publicUrl,
  };
}

/**
 * `live-rehearsal` mode and flag allowlist (spec 4.11), checked before any input is read: `plan`, `report`, `apply`, `rollback` (without
 * `--purge-objects`), `deactivate`, `reactivate`, `snapshot`, with `--kind bulk`, `--kind attach`, (CV2-16b1a) `--kind surface` or (CV2-16c1) `--kind object`; (CV2-17) `plan`, `apply`, `revert`
 * with `--kind slug-refold` (the CLI keeps `revert` to that kind). Everything else is `unexpected_target`:
 * `upload`, `probe`, `local-seed`, `generate`, `stage`, `verify`, `cleanup-demo-objects`, `--purge-objects`, `--assets`, `--metadata`, the seed kind.
 * Other profiles are not restricted here.
 */
export const REHEARSAL_MODES: readonly string[] = Object.freeze([
  'plan',
  'report',
  'apply',
  'rollback',
  'deactivate',
  'reactivate',
  'snapshot',
  // CV2-17: `revert --kind slug-refold` (the CLI refuses `revert` for every other kind).
  'revert',
]);
export const REHEARSAL_KINDS: readonly string[] = Object.freeze([
  'bulk',
  'attach',
  'surface',
  'object',
  // CV2-17: the slug refold is rehearsed on the restored live copy before the live run.
  'slug-refold',
  // CV2-16g1a: `--delta openings` (seed kind) is rehearsed on the restored copy; a plain `--kind seed` rehearsal stays refused.
  'opening-delta',
]);
export const REHEARSAL_REFUSED_FLAGS: readonly string[] = Object.freeze([
  '--purge-objects',
  '--assets',
  '--metadata',
]);
export function assertRehearsalInvocation(
  profile: string | undefined,
  mode: string,
  kind: string,
  flags: Iterable<string>,
): void {
  if (profile !== 'live-rehearsal') return;
  const refused = new Set(REHEARSAL_REFUSED_FLAGS);
  if (
    !REHEARSAL_MODES.includes(mode) ||
    !REHEARSAL_KINDS.includes(kind) ||
    [...flags].some((flag) => refused.has(flag))
  )
    throw new Error('unexpected_target');
}

/**
 * M9-1b: the local copy of the live catalogue (`live-mirror.ts`). It never goes through `resolveProfile` (which reads `DATABASE_URL`):
 * the connection URL is built here from constants, so no ambient environment can retarget it. Allowlist: `keyif_m9_catalog`;
 * `keyif_m9` only when the caller also passes `allowRoomDb: 'keyif_m9'` (the explicit second step). Loopback host, port 5432,
 * never `NODE_ENV=production`. `M9_CATALOG_DATABASE_URL` is optional; when set it may only carry the local credentials and must
 * name the same database on a loopback host (a mismatch is refused, not followed). `bucket`/`publicUrl` are inert: no object store
 * client is ever created for this profile.
 */
export const M9_CATALOG_DATABASE = 'keyif_m9_catalog';
export const M9_ROOM_DATABASE = 'keyif_m9';
export const M9_CATALOG_ALLOWED_DATABASES: readonly string[] = Object.freeze([M9_CATALOG_DATABASE]);
const M9_LOCAL_CREDENTIALS = { user: 'keyif', password: 'keyif' };
export interface M9CatalogOptions {
  /** Defaults to `keyif_m9_catalog`. */
  database?: string;
  /** The second-step switch; must be exactly `keyif_m9` to target `keyif_m9`. */
  allowRoomDb?: string;
}
export function resolveM9CatalogTarget(
  env: Record<string, string | undefined>,
  options: M9CatalogOptions = {},
): ImportTarget {
  const fail = () => {
    throw new Error('unexpected_target');
  };
  const database = options.database ?? M9_CATALOG_DATABASE;
  // PGOPTIONS could inject session settings (search_path, default_transaction_read_only) into the connection.
  if (env.NODE_ENV === 'production' || env.PGOPTIONS !== undefined) return fail();
  if (database === M9_ROOM_DATABASE) {
    if (options.allowRoomDb !== M9_ROOM_DATABASE) return fail();
  } else if (options.allowRoomDb !== undefined || !M9_CATALOG_ALLOWED_DATABASES.includes(database))
    return fail();
  let user = M9_LOCAL_CREDENTIALS.user;
  let password = M9_LOCAL_CREDENTIALS.password;
  if (env.M9_CATALOG_DATABASE_URL !== undefined) {
    let url: URL;
    try {
      url = new URL(env.M9_CATALOG_DATABASE_URL);
    } catch {
      return fail();
    }
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      (url.port || '5432') !== '5432' ||
      url.pathname !== `/${database}` ||
      url.hash ||
      [...url.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public') ||
      !url.username
    )
      return fail();
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  }
  const built = new URL(`postgresql://localhost:5432/${database}`);
  built.username = user;
  built.password = password;
  return {
    profile: 'm9-catalog',
    databaseUrl: built.href,
    database,
    port: 5432,
    bucket: '',
    publicUrl: '',
    ...(env.M9_CATALOG_SERVER_ADDR ? { serverAddr: env.M9_CATALOG_SERVER_ADDR } : {}),
  };
}
