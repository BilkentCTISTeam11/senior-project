/**
 * S4-01 §3: the guards of `seed-panel-demo-vendor.ts`, pure (no database, no storage) so they are unit tested. Every
 * guard runs before the script's first write.
 */
import { isKnownDevPassword } from '../../src/bootstrap/admin';
import { Prisma } from '../../src/generated/prisma/client';
import { randomSeedPassword, type SeedPassword } from './seed-credentials';

export interface PanelDemoArgs {
  expectDatabase: string;
  expectBucket: string;
  dryRun: boolean;
  /** Re-hash the existing owner's password from PANEL_DEMO_VENDOR_PASSWORD (never a random one). */
  resetOwnerPassword: boolean;
}

export class PanelDemoRefusal extends Error {
  override name = 'PanelDemoRefusal';
}

const USAGE =
  'usage: pnpm --filter @keyif/api seed:panel-demo -- --expect-database <name> --expect-bucket <name> [--dry-run] [--reset-owner-password]';

/** `--expect-database` and `--expect-bucket` are required (as `--flag value` or `--flag=value`); anything unknown is refused. */
export function parsePanelDemoArgs(argv: readonly string[]): PanelDemoArgs {
  const values: Record<string, string | undefined> = {};
  let dryRun = false;
  let resetOwnerPassword = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--') continue; // pnpm passes the separator through
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--reset-owner-password') {
      resetOwnerPassword = true;
      continue;
    }
    const match = /^--(expect-database|expect-bucket)(?:=(.*))?$/.exec(arg);
    if (!match) throw new PanelDemoRefusal(`Unknown argument ${JSON.stringify(arg)}. ${USAGE}`);
    const value = match[2] ?? argv[++i];
    if (!value || value.startsWith('--')) throw new PanelDemoRefusal(`--${match[1]} needs a value. ${USAGE}`);
    values[match[1]!] = value;
  }
  const expectDatabase = values['expect-database'];
  const expectBucket = values['expect-bucket'];
  if (!expectDatabase) throw new PanelDemoRefusal(`--expect-database is required. ${USAGE}`);
  if (!expectBucket) throw new PanelDemoRefusal(`--expect-bucket is required. ${USAGE}`);
  return { expectDatabase, expectBucket, dryRun, resetOwnerPassword };
}

/** This version is development/test only: running it against a production API environment is refused. */
export function assertNotProduction(nodeEnv: string | undefined): void {
  if ((nodeEnv ?? '').trim().toLowerCase() === 'production')
    throw new PanelDemoRefusal('Refusing to run the panel demo seed with NODE_ENV=production (dev/test only).');
}

/** `current_database()` must equal the database the operator named. */
export function assertExpectedDatabase(expected: string, actual: string | null | undefined): void {
  if (!actual || actual !== expected)
    throw new PanelDemoRefusal(
      `Database mismatch: connected to ${JSON.stringify(actual ?? null)}, --expect-database is ${JSON.stringify(expected)}. Nothing was written.`,
    );
}

/** `S3_BUCKET` must equal the bucket the operator named. */
export function assertExpectedBucket(expected: string, configured: string | undefined): void {
  if (!configured || configured !== expected)
    throw new PanelDemoRefusal(
      `Bucket mismatch: S3_BUCKET is ${JSON.stringify(configured ?? null)}, --expect-bucket is ${JSON.stringify(expected)}. Nothing was written.`,
    );
}

/** Query parameters of a connection string that carry a secret; masked like the URL password. */
const SECRET_QUERY_PARAMS = ['password', 'sslpassword'] as const;

/** The database name and the connection string with its password masked, for the first lines the script prints. */
export function describeDatabaseUrl(databaseUrl: string | undefined): { database: string; masked: string } {
  const url = parseDatabaseUrl(databaseUrl);
  if (url.password) url.password = '***';
  for (const key of SECRET_QUERY_PARAMS) if (url.searchParams.has(key)) url.searchParams.set(key, '***');
  return { database: databaseNameOf(url), masked: url.toString() };
}

function parseDatabaseUrl(databaseUrl: string | undefined): URL {
  if (!databaseUrl) throw new PanelDemoRefusal('DATABASE_URL is not set.');
  try {
    return new URL(databaseUrl);
  } catch {
    throw new PanelDemoRefusal('DATABASE_URL is not a valid URL.');
  }
}

const databaseNameOf = (url: URL): string => decodeURIComponent(url.pathname.replace(/^\//, ''));
/** `[::1]` → `::1`, lower case (a non-special URL scheme keeps the host's case). */
const hostOf = (url: URL): string => url.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();

const LOCAL_DATABASE_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1']);
const LOCAL_STORAGE_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);
/** A development, e2e or smoke copy of a session database (`keyif_s4`, `keyif_s4_e2e`, `keyif_s4_smoke`); never `keyif`. */
export const PANEL_DEMO_DATABASE_PATTERN = /^keyif_s\d+(_e2e|_smoke)?$/;
/** Local forwards to databases that are not development copies. */
const REFUSED_DATABASE_PORTS: ReadonlySet<string> = new Set(['5433', '5434']);
/** Query parameters the pg connection-string parser reads as the host or port, overriding the URL's own. */
const HOST_OVERRIDE_PARAMS = ['host', 'hostaddr', 'port'] as const;

/**
 * Allowlist of the database the script may write: a local host (localhost, 127.0.0.1, ::1), not port 5433/5434, no
 * host/port override in the query, and a session database name ({@link PANEL_DEMO_DATABASE_PATTERN}).
 */
export function assertLocalSessionDatabase(databaseUrl: string | undefined): void {
  const url = parseDatabaseUrl(databaseUrl);
  const host = hostOf(url);
  if (!LOCAL_DATABASE_HOSTS.has(host))
    throw new PanelDemoRefusal(`DATABASE_URL host ${JSON.stringify(host)} is not local (localhost, 127.0.0.1, ::1). Nothing was written.`);
  if (REFUSED_DATABASE_PORTS.has(url.port)) throw new PanelDemoRefusal(`DATABASE_URL port ${url.port} is refused. Nothing was written.`);
  const override = HOST_OVERRIDE_PARAMS.find((key) => url.searchParams.has(key));
  if (override) throw new PanelDemoRefusal(`DATABASE_URL must not set ?${override}= (host/port override). Nothing was written.`);
  const database = databaseNameOf(url);
  if (!PANEL_DEMO_DATABASE_PATTERN.test(database))
    throw new PanelDemoRefusal(
      `Database ${JSON.stringify(database)} is not a session database (keyif_s<N>, keyif_s<N>_e2e, keyif_s<N>_smoke). Nothing was written.`,
    );
}

/** Allowlist of the object storage the script may upload to: `S3_ENDPOINT` on localhost or 127.0.0.1 only (never R2). */
export function assertLocalStorageEndpoint(endpoint: string | undefined): void {
  if (!endpoint) throw new PanelDemoRefusal('S3_ENDPOINT is not set. Nothing was written.');
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new PanelDemoRefusal('S3_ENDPOINT is not a valid URL. Nothing was written.');
  }
  const host = hostOf(url);
  if (!LOCAL_STORAGE_HOSTS.has(host))
    throw new PanelDemoRefusal(`S3_ENDPOINT host ${JSON.stringify(host)} is not local (localhost, 127.0.0.1). Nothing was written.`);
}

/** The e-mail the owner is looked up and created with: trimmed, lower case, the default when blank. */
export function normalizeOwnerEmail(raw: string | undefined, fallback: string): string {
  return ((raw ?? '').trim() || fallback).trim().toLowerCase();
}

/**
 * The owner is create-only and never taken over: with no store yet, an existing account with that e-mail is refused;
 * with a store, the owner must be the store's own user. A soft-deleted owner is refused (never restored here).
 */
export function assertOwnerTakeover(
  ownerEmail: string,
  vendor: { userId: string } | null,
  owner: { id: string; deletedAt: Date | null } | null,
): void {
  if (!vendor && owner)
    throw new PanelDemoRefusal(`${ownerEmail} already exists and the store does not: the owner is create-only, refusing to adopt it.`);
  if (vendor && owner?.id !== vendor.userId)
    throw new PanelDemoRefusal(`The store exists with another owner than ${ownerEmail}; refusing to take it over.`);
  if (owner?.deletedAt) throw new PanelDemoRefusal(`${ownerEmail} is a deleted account; refusing to restore it.`);
}

/** Columns left out of the digest, at the top level of a row only (a JSON column keeps its own `number`/`updatedAt`). */
const DIGEST_EXCLUDED_COLUMNS: ReadonlySet<string> = new Set(['updatedAt', 'number']);

/** One row for the idempotency digest (amendment 9): its excluded top-level columns dropped, the rest canonical. */
export function digestRow(row: Record<string, unknown>): unknown {
  return canonicalJson(Object.fromEntries(Object.entries(row).filter(([k]) => !DIGEST_EXCLUDED_COLUMNS.has(k))));
}

/** Canonical JSON value: dates as ISO strings, decimals as strings, object keys sorted; nothing dropped. */
export function canonicalJson(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Prisma.Decimal) return value.toString();
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonicalJson((value as Record<string, unknown>)[k])]),
    );
  return value;
}

/** Minimum length of an operator-chosen owner password (create or reset). */
export const PANEL_DEMO_PASSWORD_MIN = 16;

function assertChosenPassword(value: string, context: string): string {
  if (value.length < PANEL_DEMO_PASSWORD_MIN)
    throw new PanelDemoRefusal(`${context} needs PANEL_DEMO_VENDOR_PASSWORD (${PANEL_DEMO_PASSWORD_MIN}+ characters). Nothing was written.`);
  if (isKnownDevPassword(value))
    throw new PanelDemoRefusal('PANEL_DEMO_VENDOR_PASSWORD is a former hard-coded development password (public in git history). Nothing was written.');
  return value;
}

/** `--reset-owner-password` only takes an operator-chosen password (16+ characters, not a former dev default), never a generated one. */
export function ownerPasswordForReset(value: string | undefined): string {
  return assertChosenPassword(value ?? '', '--reset-owner-password');
}

/** The new owner's password: the operator's (same rule as a reset) when given, otherwise a random one printed once. */
export function ownerPasswordForCreate(value: string | undefined, random: () => string = randomSeedPassword): SeedPassword {
  if (value === undefined || !value.trim()) return { value: random(), generated: true };
  return { value: assertChosenPassword(value, 'Creating the owner with a chosen password'), generated: false };
}
