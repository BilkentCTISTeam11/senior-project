import pg from 'pg';
import type { ImportTarget } from './profile.js';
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
