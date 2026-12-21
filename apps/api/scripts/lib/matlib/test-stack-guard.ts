/**
 * OC-30 step 1 (spec S1, A6, A16): the material library tools write only to the test stack. Production containers run on
 * the same host, so the guard pins host, port and name, not only "loopback": the database must be `oc_test_oc27` at
 * 127.0.0.1:5443, the bucket `oc27-seed` at 127.0.0.1:9000, and every object key must start with `matlib/`.
 */
export const TEST_DB = { host: '127.0.0.1', port: '5443', name: 'oc_test_oc27' } as const;
export const TEST_BUCKET = { host: '127.0.0.1', port: '9000', name: 'oc27-seed', prefix: 'matlib/' } as const;

/** Throws unless `url` is the test database. */
export function assertTestDatabase(url: string | undefined): void {
  if (!url) throw new Error('DATABASE_URL is not set');
  const u = new URL(url);
  const name = u.pathname.replace(/^\//, '');
  // pg honours host and port given as query parameters: refuse them (review item 8).
  for (const key of ['host', 'hostaddr', 'port']) if (u.searchParams.has(key)) throw new Error(`refused: DATABASE_URL carries a ${key} parameter`);
  if (u.hostname !== TEST_DB.host || u.port !== TEST_DB.port || name !== TEST_DB.name) {
    throw new Error(`refused: the material library tools write only to ${TEST_DB.name} at ${TEST_DB.host}:${TEST_DB.port} (got ${u.hostname}:${u.port}/${name})`);
  }
}

/** Throws unless `endpoint` and `bucket` are the test bucket. */
export function assertTestBucket(endpoint: string | undefined, bucket: string | undefined): void {
  if (!endpoint) throw new Error('S3_ENDPOINT is not set');
  const u = new URL(endpoint);
  if (u.hostname !== TEST_BUCKET.host || u.port !== TEST_BUCKET.port || bucket !== TEST_BUCKET.name) {
    throw new Error(`refused: the material library tools write only to ${TEST_BUCKET.name} at ${TEST_BUCKET.host}:${TEST_BUCKET.port} (got ${u.hostname}:${u.port}/${bucket ?? ''})`);
  }
}

/** Throws unless `key` lies under the library's prefix. */
export function assertLibraryKey(key: string): void {
  if (!key.startsWith(TEST_BUCKET.prefix) || key.includes('..')) throw new Error(`refused: object key outside ${TEST_BUCKET.prefix}: ${key}`);
}
