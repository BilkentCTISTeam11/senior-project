/**
 * CV2-05v-6c: the kill switch is a LATCH, not a point-in-time action (review R2). `deactivate` and `rollback --kind attach` write a
 * persistent "attach halted" mark for the families file (and wave) they act on; `apply --kind attach` refuses to start and refuses
 * every further chunk while a mark covers the chunk's wave (`attach_halted`), so an apply that is still running, or one resumed later,
 * cannot create new ACTIVE siblings after the kill. `reactivate --kind attach` removes the mark.
 *
 * The mark is a row of the existing `system_settings` table (key/value, no migration; the application's settings service only reads
 * its own known keys and ignores everything else). It is written and read under the importer advisory lock, so it is serialised with
 * every chunk transaction: a chunk either commits before the mark or sees it.
 */
import type pg from 'pg';
import { transaction } from './apply.js';
import type { ImportTarget } from './profile.js';

export type HaltScope = 'all' | 'seeded' | 'new';
export const HALT_SCOPES: readonly HaltScope[] = ['all', 'seeded', 'new'];
export const HALT_PREFIX = 'catalog_import.attach_halted.';
export const haltKey = (familiesSha256: string, scope: HaltScope) =>
  `${HALT_PREFIX}${familiesSha256}.${scope}`;

/** The scopes that stop a chunk of `wave`: the whole file and that wave. */
export const haltKeysFor = (familiesSha256: string, wave: string) => [
  haltKey(familiesSha256, 'all'),
  haltKey(familiesSha256, wave === 'seeded' ? 'seeded' : 'new'),
];

/** Throws `attach_halted` when a mark covers `wave` of this families file. Callable inside or outside a transaction. */
export async function assertNotHalted(client: pg.Client, familiesSha256: string, wave: string) {
  const rows = await client.query('SELECT key FROM system_settings WHERE key=ANY($1::text[])', [
    haltKeysFor(familiesSha256, wave),
  ]);
  if (rows.rowCount) throw new Error('attach_halted');
}

/** Writes (or refreshes) the mark in its own transaction under the importer lock. */
export async function haltAttach(
  client: pg.Client,
  target: ImportTarget,
  familiesSha256: string,
  scope: HaltScope,
  by: string,
) {
  await transaction(client, target, async () => {
    await client.query(
      "INSERT INTO system_settings(key,value,updated_at) VALUES($1,$2::jsonb,(now() AT TIME ZONE 'UTC')) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at",
      [haltKey(familiesSha256, scope), JSON.stringify({ by, scope, at: new Date().toISOString() })],
    );
  });
}

/** Removes the marks of `scopes` (own transaction, importer lock); returns the scopes that were set. */
export async function clearAttachHalt(
  client: pg.Client,
  target: ImportTarget,
  familiesSha256: string,
  scopes: readonly HaltScope[],
): Promise<HaltScope[]> {
  return transaction(client, target, async () => {
    const rows = await client.query(
      'DELETE FROM system_settings WHERE key=ANY($1::text[]) RETURNING key',
      [scopes.map((s) => haltKey(familiesSha256, s))],
    );
    const gone = new Set(rows.rows.map((r) => r.key as string));
    return scopes.filter((s) => gone.has(haltKey(familiesSha256, s)));
  });
}
