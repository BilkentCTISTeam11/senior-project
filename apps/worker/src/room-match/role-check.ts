import type { MatchDb } from './db.js';

/**
 * Start-up self-check of the matcher's database role (M9-4 §3.1): if the owner's DATABASE_URL ended up in infra/.env.matcher, the container
 * would hold far more than the spec allows. A superuser, or a role that can read `users`, is refused. Names no value.
 */
export async function databaseRoleProblem(db: MatchDb): Promise<string | undefined> {
  const { rows } = await db.query<{ super: boolean; users: boolean; designs: boolean }>(
    `SELECT coalesce((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false) AS super,
            has_table_privilege(current_user, 'users', 'SELECT') AS users,
            has_table_privilege(current_user, 'designs', 'SELECT') AS designs`,
  );
  const r = rows[0];
  if (!r) return 'the role check returned nothing';
  if (r.super) return 'the database role is a superuser (use the matcher role of infra/matcher-db-role.sql)';
  if (r.users || r.designs) return 'the database role can read users or designs (use the matcher role of infra/matcher-db-role.sql)';
  return undefined;
}

/**
 * M9-4 P2: true when the role can read the door/window spec table the opening proposals need (`infra/matcher-db-role.sql`, deploy step before the
 * worker that reads it). A missing grant is not fatal: the run goes PARTIAL without openings. Logged at start so the operator sees it.
 */
export async function openingSpecGrantMissing(db: MatchDb): Promise<boolean> {
  try {
    const { rows } = await db.query<{ ok: boolean }>(
      `SELECT bool_and(has_column_privilege(current_user, 'product_opening_specs', c, 'SELECT')) AS ok
       FROM unnest(ARRAY['product_id','opening_type','operation','clear_width','clear_height','sill_height','stack_hint','slide_mode']) AS c`,
    );
    return rows[0]?.ok !== true;
  } catch {
    return true;
  }
}

/**
 * M9-4 P1d-2: true when the role cannot read the approved threshold tables (`room_match_threshold_configs`: id, status, matcher_version, params, decided_at).
 * Not fatal: runs carry no AUTO tier. Logged at start so the operator sees it.
 */
export async function thresholdConfigGrantMissing(db: MatchDb): Promise<boolean> {
  try {
    const { rows } = await db.query<{ ok: boolean | null }>(
      `SELECT bool_and(has_column_privilege(current_user, 'room_match_threshold_configs', c, 'SELECT')) AS ok
       FROM unnest(ARRAY['id','status','matcher_version','params','decided_at']) AS c`,
    );
    return rows[0]?.ok !== true;
  } catch {
    return true;
  }
}

/**
 * M9-4 P3: true when the role can read `rooms.detection_summary` (`infra/matcher-db-role.sql`, applied after the API migration 20261114160000 and before the
 * worker that reads it). A missing grant (or column) is not fatal: runs end PARTIAL without table and shelf proposals. Logged at start so the operator sees it.
 */
export async function detectionSummaryGrantMissing(db: MatchDb): Promise<boolean> {
  try {
    const { rows } = await db.query<{ ok: boolean | null }>(`SELECT has_column_privilege(current_user, 'rooms', 'detection_summary', 'SELECT') AS ok`);
    return rows[0]?.ok !== true;
  } catch {
    return true;
  }
}

/**
 * S4: true when the role cannot call the two gate functions (`matcher_room_allowed`, `matcher_photo_allowed`: API migration 20261114170000, EXECUTE granted by
 * `infra/matcher-db-role.sql`). Fail closed: while they are missing the matcher refuses to open or work on any run (every gate answers no), so the start-up logs it.
 */
export async function gateFunctionsMissing(db: MatchDb): Promise<boolean> {
  try {
    const { rows } = await db.query<{ ok: boolean | null }>(
      `SELECT has_function_privilege(current_user, 'matcher_room_allowed(text)', 'EXECUTE') AND has_function_privilege(current_user, 'matcher_photo_allowed(text)', 'EXECUTE') AS ok`,
    );
    return rows[0]?.ok !== true;
  } catch {
    return true;
  }
}
