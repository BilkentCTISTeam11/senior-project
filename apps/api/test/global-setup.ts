import { config as loadEnv } from 'dotenv';
import { resolve } from 'node:path';
import { Client } from 'pg';

loadEnv({ path: [resolve(__dirname, '../.env'), resolve(__dirname, '../../../.env')], quiet: true });

/**
 * The suites share the developer database and their admin decisions land in the append-only audit log.
 * After the run, the records the seed admin produced during the run are removed through the maintenance switch
 * (see migration 20261003120000_admin_audit_log), so A08 "İşlem Geçmişi" is not filled with test decisions.
 * `created_at` is a UTC timestamp without zone (Prisma), so the start time is compared in UTC.
 */
export default function setup(): () => Promise<void> {
  const startedAt = new Date();
  return async () => {
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query(`SET LOCAL keyif.audit_maintenance = 'on'`);
      await db.query(
        `DELETE FROM admin_audit_logs
          WHERE created_at >= ($1::timestamptz AT TIME ZONE 'UTC')
            AND actor_id IN (SELECT id FROM users WHERE email = $2)`,
        [startedAt.toISOString(), process.env.ADMIN_EMAIL ?? 'admin@keyif.local'],
      );
      await db.query('COMMIT');
    } finally {
      await db.end();
    }
  };
}
