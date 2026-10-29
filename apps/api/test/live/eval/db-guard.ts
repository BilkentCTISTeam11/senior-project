/**
 * The database pin of the eval harness (AI-07, "Safety gates" 2). Pure: no import of config, Prisma or the app, so the unit
 * suite can exercise every rejection without a connection. Only a dedicated `keyif_ai_eval*` database on this machine passes.
 */
export const EVAL_DB_NAME = /^keyif_ai_eval(_[a-z0-9]+)?$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export class EvalDatabaseError extends Error {
  constructor(readonly reason: 'MISSING' | 'UNPARSEABLE' | 'PROTOCOL' | 'HOST' | 'NAME' | 'OVERRIDE' | 'CURRENT_DATABASE') {
    // Never echoes the URL: it carries a password.
    super(`eval database refused (${reason})`);
    this.name = 'EvalDatabaseError';
  }
}

export interface EvalDatabase { url: string; name: string; host: string }

/** Throws unless `raw` names a local `keyif_ai_eval*` database. Rejects connection-string overrides of the host or database. */
export function parseEvalDatabaseUrl(raw: string | undefined): EvalDatabase {
  if (!raw || raw.trim() === '') throw new EvalDatabaseError('MISSING');
  let url: URL;
  try { url = new URL(raw); } catch { throw new EvalDatabaseError('UNPARSEABLE'); }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') throw new EvalDatabaseError('PROTOCOL');
  // A query parameter can override the host or the database in libpq-style strings; refuse them outright.
  for (const key of url.searchParams.keys()) {
    if (['host', 'hostaddr', 'dbname', 'service', 'options'].includes(key.toLowerCase())) throw new EvalDatabaseError('OVERRIDE');
  }
  const host = url.hostname.toLowerCase();
  if (!LOCAL_HOSTS.has(host)) throw new EvalDatabaseError('HOST');
  let name: string;
  try { name = decodeURIComponent(url.pathname.replace(/^\//, '')); } catch { throw new EvalDatabaseError('UNPARSEABLE'); }
  if (!EVAL_DB_NAME.test(name)) throw new EvalDatabaseError('NAME');
  return { url: raw, name, host };
}

/** The same pattern on what the server says it is connected to (`SELECT current_database()`). */
export function assertCurrentDatabase(actual: string | null | undefined): void {
  if (typeof actual !== 'string' || !EVAL_DB_NAME.test(actual)) throw new EvalDatabaseError('CURRENT_DATABASE');
}

/** Runs `SELECT current_database()` through any query function and aborts unless the answer is an eval database. */
export async function verifyConnectedDatabase(query: () => Promise<string | null | undefined>): Promise<string> {
  const actual = await query();
  assertCurrentDatabase(actual);
  return actual as string;
}

/** The admin URL (same server, database `postgres`) used only by `eval:db` to drop and create the checked database. */
export function adminUrlFor(db: EvalDatabase): string {
  const url = new URL(db.url);
  url.pathname = '/postgres';
  return url.toString();
}
