/** No ambient configuration loading. Resolve and validate before creating any connection. */
export type ImportProfile = 'e2e' | 'local-catalog' | 'live';
export interface ImportTarget {
  profile: ImportProfile;
  databaseUrl: string;
  database: string;
  port: number;
  bucket: string;
  publicUrl: string;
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
  if (!['e2e', 'local-catalog', 'live'].includes(profile)) return fail();
  let url: URL;
  try {
    url = new URL(env.DATABASE_URL ?? '');
  } catch {
    return fail();
  }
  const database =
    profile === 'live' ? 'keyif' : profile === 'e2e' ? 'keyif_catalog_e2e' : 'keyif_catalog';
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const bucket = profile === 'live' ? 'renoda-demo' : 'keyif-catalog';
  const publicUrl = env.ASSET_PUBLIC_URL ?? '';
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.pathname !== `/${database}` ||
    url.hash ||
    [...url.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public') ||
    (profile === 'live' ? url.hostname !== 'postgres' : !local) ||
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
  if (profile === 'live') {
    if (
      publicUrl !== 'https://assets.renoda.app' ||
      env.CATALOG_IMPORT_LIVE !== '1' ||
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
