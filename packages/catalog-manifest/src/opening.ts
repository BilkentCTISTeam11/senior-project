/**
 * CV2-16d1-lite: pure rules of the door/window (`opening` role) records. The gate (`gate.ts`) applies
 * `openingBlockViolations`; the importer derives the `product_opening_specs` row with `openingSpecOf`.
 * Only `opening_type` and `operation` are written (the 16d0a columns stay null). `cam-bolme` never gets a row.
 */
import type { CatalogRecord, OpeningBlock } from './schema';

/** The leaves that carry an opening spec and the type each one maps to (`category-roles.json`: role `opening`, mount `wall`). */
export const OPENING_CATEGORY_TYPE: Readonly<Record<string, OpeningBlock['type']>> = Object.freeze({
  kapi: 'DOOR',
  pencere: 'WINDOW',
});
/** Operations a door may carry; a window may carry any. */
export const DOOR_OPERATIONS: readonly OpeningBlock['operation'][] = Object.freeze([
  'SINGLE_LEAF',
  'DOUBLE_LEAF',
  'SLIDING',
]);
/**
 * Mirrors of the scene constants the z-extent rule is measured against (`scene-engine`: `WALL_THICKNESS` extrude.ts:27,
 * `OPENING_FRAME_DEPTH` geometry.ts:219, `WINDOW_SILL_INWARD_REACH` = 0.05 + 0.14 / 2). This package cannot import the scene
 * engine, so they are copied; an apps/worker test asserts they equal the scene-engine exports.
 *
 * Origin convention (RoomShell): model z = 0 is the WALL CENTRE, +z into the room. So the model may reach
 * `-(T/2 + OPENING_OUTER_REACH)` outside and `T/2 + max(frame depth, sill reach)` inside.
 */
export const OPENING_WALL_THICKNESS = 0.1;
export const OPENING_FRAME_DEPTH = 0.06;
export const OPENING_WINDOW_SILL_INWARD_REACH = 0.12;
/**
 * PROVISIONAL: how far a model may project outside the outer wall face (outer sill, drip edge, balcony threshold). 0.15 m is
 * chosen so the declared 0.25 m depth of the balcony door and the windows fits. To be confirmed by measuring the real GLBs in the
 * live wave (they are not on the development machine); a changed value is a reviewed change here.
 */
export const OPENING_OUTER_REACH = 0.15;
/** Tolerance of the z-extent and nominal-size checks (the gate's origin epsilon). */
export const OPENING_EPSILON_M = 0.005;
/** The outer size may exceed the nominal clear size by at most this per axis (frame, jambs, reveal). */
export const OPENING_MAX_FRAME_M = 0.2;
export const OPENING_ORIGIN_RULE = 'opening-bottom-centre';

/** Whether a record is subject to the opening block: a `renoda-fixture` record of a spec-carrying leaf with role `opening`. */
export function isOpeningFixture(record: Pick<CatalogRecord, 'source' | 'categorySlug' | 'role'>) {
  return (
    record.source === 'renoda-fixture' &&
    record.role === 'opening' &&
    Object.hasOwn(OPENING_CATEGORY_TYPE, record.categorySlug)
  );
}

/** Failing reason codes of a record's `opening` block, in check order (empty = fine). Pure over the record and its role row. */
export function openingBlockViolations(
  record: CatalogRecord,
  originRule: string | null | undefined,
): string[] {
  const codes: string[] = [];
  const fail = (code: string) => {
    if (!codes.includes(code)) codes.push(code);
  };
  const subject = isOpeningFixture(record);
  const block = record.opening;
  if (!subject) {
    if (block) fail('opening_block_unexpected');
    return codes;
  }
  if (!block) {
    fail('opening_block_missing');
    return codes;
  }
  if (OPENING_CATEGORY_TYPE[record.categorySlug] !== block.type) fail('opening_type_mismatch');
  if (block.type === 'DOOR' && !DOOR_OPERATIONS.includes(block.operation))
    fail('opening_operation_invalid');
  if (record.mount !== 'wall') fail('opening_mount_invalid');
  if (originRule !== OPENING_ORIGIN_RULE || record.originPolicy) fail('opening_origin_rule');
  const outer = record.dimensions;
  if (outer) {
    for (const [nominal, size] of [
      [block.nominal.width, outer.width],
      [block.nominal.height, outer.height],
    ] as const)
      if (nominal > size + OPENING_EPSILON_M || size - nominal > OPENING_MAX_FRAME_M + 1e-9)
        fail('opening_nominal_invalid');
  }
  const bounds = record.primary?.bounds;
  if (bounds) {
    const inward =
      OPENING_WALL_THICKNESS / 2 + Math.max(OPENING_FRAME_DEPTH, OPENING_WINDOW_SILL_INWARD_REACH);
    const outward = OPENING_WALL_THICKNESS / 2 + OPENING_OUTER_REACH;
    if (
      bounds.min[2] < -outward - OPENING_EPSILON_M ||
      bounds.max[2] > inward + OPENING_EPSILON_M ||
      bounds.max[2] - bounds.min[2] > inward + outward + OPENING_EPSILON_M
    )
      fail('opening_z_extent');
  }
  if (block.glassMeshes.some((name) => !name.startsWith('Glass'))) fail('opening_glass_name');
  if (block.glazed && block.glassMeshes.length === 0) fail('opening_glass_missing');
  if (!block.glazed && block.glassMeshes.length > 0) fail('opening_glass_unexpected');
  if (block.materialNames.length === 0) fail('opening_material_names_missing');
  return codes;
}

/** The `product_opening_specs` row (type + operation only) of a planned product, or null when the product carries none. */
export interface OpeningSpecInput {
  categorySlug: string;
  mount: string;
  anchorType: string;
  opening?: Pick<OpeningBlock, 'type' | 'operation'> | undefined;
}
export function openingSpecOf(
  input: OpeningSpecInput,
): { openingType: OpeningBlock['type']; operation: OpeningBlock['operation'] } | null {
  const expected = Object.hasOwn(OPENING_CATEGORY_TYPE, input.categorySlug)
    ? OPENING_CATEGORY_TYPE[input.categorySlug]
    : undefined;
  if (!input.opening) {
    // A door/window leaf must never be written without its spec; every other leaf (`cam-bolme` included) carries none.
    if (expected) throw new Error('opening_spec_missing');
    return null;
  }
  if (!expected) throw new Error('opening_spec_category_unsupported');
  if (input.opening.type !== expected) throw new Error('opening_spec_type_mismatch');
  if (input.anchorType !== 'WALL' || input.mount !== 'wall')
    throw new Error('opening_spec_anchor_not_wall');
  return { openingType: input.opening.type, operation: input.opening.operation };
}
