/**
 * CV2-05f3 halt latch of the wave-1 bulk import (spec 4.9, B2). Same pattern as `attach-latch.ts`: a row of the existing `system_settings` table,
 * written and read under the importer advisory lock, so it is serialised with every chunk transaction. It is scoped by the WAVE IDENTITY, the pair
 * (`selection_sha256` of `selection-r4-bulk.json`, `report_sha256` of the run-2 report) that every `BULK_ABO` batch row carries, never by the plan
 * sha (which changes on every rerun). `deactivate --wave` and `rollback --wave` set it; `reactivate --wave` removes it; `apply` reads it inside
 * every chunk transaction after the lock (`bulk_halted`), so a running apply stops before its next chunk commits.
 */
import type pg from 'pg';
import { transaction } from './apply.js';
import type { ImportTarget } from './profile.js';

export interface WaveIdentity {
  /** sha256 of `selection-r4-bulk.json`. */
  selectionSha256: string;
  /** sha256 of the run-2 `report.json`. */
  reportSha256: string;
}
export const BULK_HALT_PREFIX = 'catalog_import.bulk_halted.';
export const bulkHaltKey = (wave: WaveIdentity) =>
  `${BULK_HALT_PREFIX}${wave.selectionSha256}.${wave.reportSha256}`;

/** Throws `bulk_halted` when the wave is halted. Callable inside or outside a transaction. */
export async function assertBulkNotHalted(client: pg.Client, wave: WaveIdentity) {
  const rows = await client.query('SELECT 1 FROM system_settings WHERE key=$1', [
    bulkHaltKey(wave),
  ]);
  if (rows.rowCount) throw new Error('bulk_halted');
}

/** Writes (or refreshes) the mark in its own transaction under the importer lock. */
export async function haltBulk(
  client: pg.Client,
  target: ImportTarget,
  wave: WaveIdentity,
  by: string,
) {
  await transaction(client, target, async () => {
    await client.query(
      "INSERT INTO system_settings(key,value,updated_at) VALUES($1,$2::jsonb,(now() AT TIME ZONE 'UTC')) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at",
      [bulkHaltKey(wave), JSON.stringify({ by, at: new Date().toISOString() })],
    );
  });
}

/** Removes the mark (own transaction, importer lock); true when it was set. */
export async function clearBulkHalt(
  client: pg.Client,
  target: ImportTarget,
  wave: WaveIdentity,
): Promise<boolean> {
  return transaction(client, target, async () => {
    const rows = await client.query('DELETE FROM system_settings WHERE key=$1 RETURNING key', [
      bulkHaltKey(wave),
    ]);
    return rows.rowCount === 1;
  });
}
