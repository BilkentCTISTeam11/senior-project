/**
 * CV2-16d1-lite / CV2-16d1: pure rules of the door/window (`opening` role) records. The gate (`gate.ts`) applies
 * `openingBlockViolations`; the importer derives the `product_opening_specs` row with `openingSpecOf`, which since 16d1 also
 * carries the 16d0a columns (`clear_width/height` = nominal, `sill_height`, `slide_depth`, `stack_hint`) and, since CV2-16g1b-1a-i,
 * `slide_mode`. `cam-bolme` never gets a row.
 */
import { OPENING_SLIDE_MODES, type CatalogRecord, type OpeningBlock } from './schema';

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
/** DB CHECK `opening_spec_ranges`: `slide_depth` is in (0, 0.30]. */
export const OPENING_MAX_SLIDE_DEPTH_M = 0.3;
/**
 * CV2-16g1b (spec section 4.3): the sliding rules. A SURFACE (barn) leaf overhangs its hole (`nominal`) by two overlaps in width and
 * by the rail side in height; `slide_depth` is how far the model stands in front of the wall plane (max z minus half the reference
 * wall, floored at 0.01 because the database needs it > 0, so a model inside the wall reads 0.01); a POCKET leaf stays inside the wall.
 */
export const OPENING_SURFACE_OVERHANG_WIDTH_M = Object.freeze({ min: 0.08, max: 0.14 });
export const OPENING_SURFACE_OVERHANG_HEIGHT_M = Object.freeze({ min: 0.05, max: 0.2 });
export const OPENING_SLIDE_DEPTH_FLOOR_M = 0.01;
export const OPENING_SLIDE_DEPTH_TOLERANCE_M = 0.005;
export const OPENING_POCKET_MAX_Z_M = 0.04;

/**
 * CV2-16d1 glass contract: a glass primitive is one whose MATERIAL name starts with `Glass`, case-sensitive. Mirrors the web
 * `glassMaterial.ts` `isGlassName` on the reviewed names (`Glass`, `GlassFrosted`); a test pins the two to one name list. Only real
 * panes may carry such a name (spacers are `Spacer`, beads `Bead`, frames `Frame`).
 */
export const isGlassMaterialName = (name: string): boolean => name.startsWith('Glass');

/**
 * Mirror of the web `glassMaterial.ts` `isGlassName` (word based, folds case, a glass word followed by a frame word is the frame).
 * This package cannot import the web app, so the rule is copied here and `glass-name.agreement.test.ts` (worker) asserts the two are
 * equal on a name list. The gate requires `webLooksGlass(name) === isGlassMaterialName(name)` for every material of an opening model,
 * so the web renders as glass exactly what the importer calls glass (`glass`, `WindowGlass` and `GlassFrame` are refused).
 */
const WEB_GLASS_WORDS = new Set(['glass', 'glazing', 'glazed', 'pane', 'panes', 'cam', 'cami']);
const WEB_FRAME_WORDS = new Set([
  'frame',
  'frames',
  'framing',
  'border',
  'trim',
  'edge',
  'handle',
  'seal',
  'gasket',
  'cerceve',
  'çerçeve',
  'kasa',
  'kenar',
]);
export function webNameWords(name: string): string[] {
  return name
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .split(/[^\p{L}\d]+|(?<=\p{L})(?=\d)|(?<=\d)(?=\p{L})/u)
    .filter(Boolean)
    .map((w) =>
      w
        .toLowerCase()
        .replace(/ı/g, 'i')
        .replace(/i\u0307/g, 'i'),
    );
}
export function webLooksGlass(name: string): boolean {
  const words = webNameWords(name);
  const glass = words.findIndex(
    (w) => WEB_GLASS_WORDS.has(w) || w.startsWith('glass') || w.startsWith('glaz'),
  );
  if (glass < 0) return false;
  return !words.slice(glass + 1).some((w) => WEB_FRAME_WORDS.has(w));
}
/** A window's sill must be above the floor and reachable in a storey: (0, 1.5] m. */
export const OPENING_MAX_WINDOW_SILL_M = 1.5;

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
    // SURFACE: the leaf overhangs the hole on purpose (barn), so it has its own window instead of "at most one frame".
    const surface = block.slideMode === 'SURFACE';
    for (const [nominal, size, range] of [
      [block.nominal.width, outer.width, surface ? OPENING_SURFACE_OVERHANG_WIDTH_M : undefined],
      [block.nominal.height, outer.height, surface ? OPENING_SURFACE_OVERHANG_HEIGHT_M : undefined],
    ] as const)
      if (range) {
        if (size - nominal < range.min - 1e-9 || size - nominal > range.max + 1e-9)
          fail('opening_nominal_invalid');
      } else if (nominal > size + OPENING_EPSILON_M || size - nominal > OPENING_MAX_FRAME_M + 1e-9)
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
  // `glassMeshes` holds the material names of the glass primitives (see `OpeningBlockSchema`).
  if (block.glassMeshes.some((name) => !isGlassMaterialName(name))) fail('opening_glass_name');
  if (block.glazed && block.glassMeshes.length === 0) fail('opening_glass_missing');
  if (!block.glazed && block.glassMeshes.length > 0) fail('opening_glass_unexpected');
  if (block.materialNames.length === 0) fail('opening_material_names_missing');
  // The listed glass names must be real materials of the file, and no `Glass*` material may be left unlisted.
  if (block.glassMeshes.some((name) => !block.materialNames.includes(name)))
    fail('opening_glass_not_material');
  if (
    block.materialNames.some(
      (name) => isGlassMaterialName(name) && !block.glassMeshes.includes(name),
    )
  )
    fail('opening_glass_unlisted');
  // 16d0a columns: mirrors of the DB CHECKs, so a bad record fails the gate before any write.
  if (block.type === 'DOOR' && block.sillHeight !== undefined && block.sillHeight !== 0)
    fail('opening_sill_invalid');
  if (block.type === 'WINDOW' && block.sillHeight === undefined) fail('opening_sill_missing');
  // A window sill of 0 is a door; above 1.5 m the window sits against the 2.6 m ceiling (market windows run 0.8-1.2 m, bathrooms to 1.5 m).
  if (
    block.type === 'WINDOW' &&
    block.sillHeight !== undefined &&
    (block.sillHeight <= 0 || block.sillHeight > OPENING_MAX_WINDOW_SILL_M)
  )
    fail('opening_sill_invalid');
  if (block.materialNames.some((name) => webLooksGlass(name) !== isGlassMaterialName(name)))
    fail('opening_glass_name_divergent');
  if (
    block.operation !== 'SLIDING' &&
    (block.slideDepth !== undefined || block.stackHint !== undefined)
  )
    fail('opening_slide_only');
  if (block.operation === 'SLIDING' && block.slideDepth === undefined)
    fail('opening_sliding_incomplete');
  if (block.slideDepth !== undefined && block.slideDepth > OPENING_MAX_SLIDE_DEPTH_M)
    fail('opening_slide_depth_invalid');
  // CV2-16g1b-1a-i: `slide_mode` mirrors the DB CHECK opening_spec_slide_mode_sliding_only; every SLIDING record names its mode.
  if (block.slideMode !== undefined && block.operation !== 'SLIDING')
    fail('opening_slide_mode_only');
  if (block.operation === 'SLIDING' && block.slideMode === undefined)
    fail('opening_slide_mode_missing');
  // Only a door slides on a rail or into the wall (a sliding window is out of scope), and the mode must be a known one.
  if (
    block.slideMode !== undefined &&
    (!OPENING_SLIDE_MODES.includes(block.slideMode) ||
      (block.slideMode !== 'IN_FRAME' && block.type !== 'DOOR'))
  )
    fail('opening_slide_mode_invalid');
  if (block.operation === 'SLIDING' && block.slideDepth !== undefined && bounds) {
    const expected = Math.max(
      OPENING_SLIDE_DEPTH_FLOOR_M,
      bounds.max[2] - OPENING_WALL_THICKNESS / 2,
    );
    if (Math.abs(block.slideDepth - expected) > OPENING_SLIDE_DEPTH_TOLERANCE_M + 1e-9)
      fail('opening_slide_depth_mismatch');
  }
  if (
    block.slideMode === 'POCKET' &&
    bounds &&
    (Math.abs(bounds.min[2]) > OPENING_POCKET_MAX_Z_M + 1e-9 ||
      Math.abs(bounds.max[2]) > OPENING_POCKET_MAX_Z_M + 1e-9)
  )
    fail('opening_pocket_z_extent');
  return codes;
}

/** The input of `openingSpecOf`: the category/anchor of the planned product and its opening block (or its committed metadata shape). */
export interface OpeningSpecInput {
  categorySlug: string;
  mount: string;
  anchorType: string;
  opening?:
    | Pick<
        OpeningBlock,
        'type' | 'operation' | 'nominal' | 'sillHeight' | 'slideDepth' | 'stackHint' | 'slideMode'
      >
    | undefined;
}
/** The `product_opening_specs` row of a planned product (nullable columns are `null`, never undefined). */
export interface OpeningSpecRow {
  openingType: OpeningBlock['type'];
  operation: OpeningBlock['operation'];
  clearWidth: number;
  clearHeight: number;
  sillHeight: number | null;
  slideDepth: number | null;
  stackHint: 'LEFT' | 'RIGHT' | null;
  /** CV2-16g1b-1a-i: SLIDING only. For SURFACE `clearWidth/clearHeight` are the hole the leaf overhangs. */
  slideMode: NonNullable<OpeningBlock['slideMode']> | null;
}
export function openingSpecOf(input: OpeningSpecInput): OpeningSpecRow | null {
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
  const o = input.opening;
  // The same two rules as the database CHECKs, so a bad row is refused at plan time (SURFACE always has its hole: `nominal`).
  if (o.slideMode !== undefined && o.operation !== 'SLIDING')
    throw new Error('opening_slide_mode_only');
  // A window never falls back to the engine's default sill by a NULL (16d1 spec section 3).
  if (o.type === 'WINDOW' && o.sillHeight === undefined) throw new Error('opening_sill_missing');
  return {
    openingType: o.type,
    operation: o.operation,
    clearWidth: o.nominal.width,
    clearHeight: o.nominal.height,
    sillHeight: o.sillHeight ?? (o.type === 'DOOR' ? 0 : null),
    slideDepth: o.slideDepth ?? null,
    stackHint: o.stackHint ?? null,
    slideMode: o.slideMode ?? null,
  };
}
