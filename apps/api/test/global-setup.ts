import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { hashPassword } from '../src/auth/password';
import { config as loadEnv } from 'dotenv';
import { Client } from 'pg';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/e2e-admin';
import { assertE2eTarget } from './helpers/e2e-guard';

loadEnv({ path: [resolve(__dirname, '../.env'), resolve(__dirname, '../../../.env')], quiet: true });

const connect = async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  return db;
};

/**
 * The suites share the developer database and their admin decisions land in the append-only audit log. So they act
 * as a dedicated super admin (helpers/e2e-admin.ts) instead of the seed admin: it is created here, and after the run
 * only the audit rows that account wrote are removed (through the maintenance switch of migration
 * 20261003120000_admin_audit_log) before the account itself is deleted. Anything the seed admin, or anyone else, does
 * while the suites run stays in A08 "İşlem Geçmişi".
 */
export default async function setup(): Promise<() => Promise<void>> {
  await assertE2eTarget(); // M9: never run against the dev DB or dev buckets
  const db = await connect();
  try {
    const hash = await hashPassword(E2E_ADMIN_PASSWORD);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, role, name, email_verified, updated_at)
       VALUES ($1, $2, $3, 'ADMIN', 'E2E Admin', true, now())
       ON CONFLICT (email) DO UPDATE
         SET password_hash = EXCLUDED.password_hash, role = 'ADMIN', status = 'ACTIVE', suspended_until = NULL, deleted_at = NULL
       RETURNING id`,
      [randomUUID(), E2E_ADMIN_EMAIL, hash],
    );
    await db.query(
      `INSERT INTO admin_members (user_id, role, status, updated_at) VALUES ($1, 'SUPER_ADMIN', 'ACTIVE', now())
       ON CONFLICT (user_id) DO UPDATE SET role = 'SUPER_ADMIN', status = 'ACTIVE', disabled_at = NULL, updated_at = now()`,
      [rows[0]!.id],
    );
  } finally {
    await db.end();
  }

  return async () => {
    const teardown = await connect();
    try {
      await teardown.query('BEGIN');
      await teardown.query(`SET LOCAL keyif.audit_maintenance = 'on'`);
      await teardown.query(`DELETE FROM admin_audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email = $1)`, [E2E_ADMIN_EMAIL]);
      await teardown.query(`DELETE FROM users WHERE email = $1`, [E2E_ADMIN_EMAIL]);
      await teardown.query('COMMIT');
    } catch (err) {
      await teardown.query('ROLLBACK');
      throw err;
    } finally {
      await teardown.end();
    }
  };
}
