import { S3Client } from '@aws-sdk/client-s3';
import pg from 'pg';
import { isLiveClass, type ImportTarget } from './profile.js';
/** `readOnly` makes the whole session read-only, so snapshot/plan cannot write even by mistake. */
export async function connectTarget(
  target: ImportTarget,
  options: { readOnly?: boolean } = {},
): Promise<pg.Client> {
  const client = new pg.Client({
    connectionString: target.databaseUrl,
    connectionTimeoutMillis: 5000,
    application_name: 'cv2-05b-import',
  });
  await client.connect();
  try {
    const {
      rows: [row],
    } = await client.query(
      'SELECT current_database() AS db, current_schema() AS schema, inet_server_port() AS port',
    );
    if (row.db !== target.database || row.schema !== 'public' || row.port !== target.port)
      throw new Error('unexpected_target');
    if (options.readOnly)
      await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
    return client;
  } catch (error) {
    await client.end();
    throw error;
  }
}

export interface ObjectStore {
  client: S3Client;
  bucket: string;
}
/**
 * S3 client for the resolved profile only (never `../storage.js`/`../config.js`). Credentials come from the
 * explicit environment passed in. A local profile may only talk to a loopback endpoint, so a copied
 * `keyif-catalog` bucket name can never reach a real store; `live` needs the R2 endpoint shape (05c).
 */
export function connectStore(
  target: ImportTarget,
  env: Record<string, string | undefined>,
): ObjectStore {
  let endpoint: URL;
  try {
    endpoint = new URL(env.S3_ENDPOINT ?? '');
  } catch {
    throw new Error('unexpected_store');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  const live = /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint.hostname);
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.pathname !== '/' ||
    (isLiveClass(target.profile) ? !(live && endpoint.protocol === 'https:') : !local) ||
    env.S3_BUCKET !== target.bucket ||
    !env.S3_ACCESS_KEY_ID ||
    !env.S3_SECRET_ACCESS_KEY
  )
    throw new Error('unexpected_store');
  return {
    bucket: target.bucket,
    client: new S3Client({
      endpoint: endpoint.origin,
      region: env.S3_REGION || 'auto',
      forcePathStyle: env.S3_FORCE_PATH_STYLE !== 'false',
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    }),
  };
}
