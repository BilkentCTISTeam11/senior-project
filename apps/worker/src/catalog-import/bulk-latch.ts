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
/** CV2-16b1a: the surface wave's latch (same table and lock, its own key prefix and refusal code `surface_halted`). */
export const SURFACE_HALT_PREFIX = 'catalog_import.surface_halted.';
/** A latch family: the key prefix and the code a halted wave throws. */
export interface HaltLatch {
  prefix: string;
  code: string;
}
export const BULK_LATCH: HaltLatch = Object.freeze({
  prefix: BULK_HALT_PREFIX,
  code: 'bulk_halted',
});
export const SURFACE_LATCH: HaltLatch = Object.freeze({
  prefix: SURFACE_HALT_PREFIX,
  code: 'surface_halted',
});
/** CV2-16c1: the object wave's latch (`catalog_import.object_halted.<set>.<report>`, refusal code `object_halted`). */
export const OBJECT_HALT_PREFIX = 'catalog_import.object_halted.';
export const OBJECT_LATCH: HaltLatch = Object.freeze({
  prefix: OBJECT_HALT_PREFIX,
  code: 'object_halted',
});
export const haltKey = (wave: WaveIdentity, latch: HaltLatch = BULK_LATCH) =>
  `${latch.prefix}${wave.selectionSha256}.${wave.reportSha256}`;
export const bulkHaltKey = (wave: WaveIdentity) => haltKey(wave, BULK_LATCH);

/** Throws the latch's code (`bulk_halted` by default) when the wave is halted. Callable inside or outside a transaction. */
export async function assertBulkNotHalted(
  client: pg.Client,
  wave: WaveIdentity,
  latch: HaltLatch = BULK_LATCH,
) {
  const rows = await client.query('SELECT 1 FROM system_settings WHERE key=$1', [
    haltKey(wave, latch),
  ]);
  if (rows.rowCount) throw new Error(latch.code);
}

/** Writes (or refreshes) the mark in its own transaction under the importer lock. */
export async function haltBulk(
  client: pg.Client,
  target: ImportTarget,
  wave: WaveIdentity,
  by: string,
  latch: HaltLatch = BULK_LATCH,
) {
  await transaction(client, target, async () => {
    await client.query(
      "INSERT INTO system_settings(key,value,updated_at) VALUES($1,$2::jsonb,(now() AT TIME ZONE 'UTC')) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at",
      [haltKey(wave, latch), JSON.stringify({ by, at: new Date().toISOString() })],
    );
  });
}

/** Removes the mark (own transaction, importer lock); true when it was set. */
export async function clearBulkHalt(
  client: pg.Client,
  target: ImportTarget,
  wave: WaveIdentity,
  latch: HaltLatch = BULK_LATCH,
): Promise<boolean> {
  return transaction(client, target, async () => {
    const rows = await client.query('DELETE FROM system_settings WHERE key=$1 RETURNING key', [
      haltKey(wave, latch),
    ]);
    return rows.rowCount === 1;
  });
}
