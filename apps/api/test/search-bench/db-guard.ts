const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
export function parseSearchDatabaseUrl(raw: string | undefined, override = process.env.SEARCH_BENCH_DB, label = 'search bench') {
  const refuse = (reason: string): never => { throw new Error(`${label} database refused (${reason})`); };
  if (!raw?.trim()) return refuse('MISSING');
  let url: URL;
  try { url = new URL(raw); } catch { return refuse('UNPARSEABLE'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) return refuse('PROTOCOL');
  for (const key of url.searchParams.keys()) if (['host', 'hostaddr', 'dbname', 'service', 'options'].includes(key.toLowerCase())) return refuse('OVERRIDE');
  if (!LOCAL_HOSTS.has(url.hostname.toLowerCase())) return refuse('HOST');
  if (override !== undefined && !/^keyif_ai_[a-z0-9_]+$/.test(override)) return refuse('NAME');
  let name: string;
  try { name = decodeURIComponent(url.pathname.slice(1)); } catch { return refuse('UNPARSEABLE'); }
  if (name !== (override ?? 'keyif_ai_chat')) return refuse('NAME');
  return { url: raw, name };
}
export function assertCurrentDatabase(actual: string | undefined, expected: string, label = 'search bench'): void {
  if (actual !== expected) throw new Error(`${label} database refused (CURRENT_DATABASE)`);
}
export function assertRunId(runId: string): void {
  if (!/^[a-z0-9._-]+$/.test(runId) || runId === '.' || runId === '..') throw new Error('Invalid --run-id');
}
