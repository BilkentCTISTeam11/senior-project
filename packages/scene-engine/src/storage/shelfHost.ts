/**
 * CV3-09s §3.4/§3.5/§3.7 — the shelf host of a placed storage module and the hosting policy the callers share (validation,
 * re-seat, the editor's spots). Geometry lives in `cells.ts`; this file only turns a placed item into a `ShelfHost` and decides
 * which of its cells may host.
 */
import { isStorageModuleType, type PlacedItem, type Vec2 } from '@keyif/scene-schema';
import { carcassLayout } from '../carcass/parts';
import { moduleCarcassPlan } from '../carcass/plan';
import { placedItemRotationY } from '../geometry';
import type { TemplateCatalog } from '../templateCatalog';
import { shelfHostOf, type ShelfCell, type ShelfHost } from './cells';

/**
 * Owner-decided 2026-12-01 (CV3-09s §9 Q1/Q2/Q5): the proposed defaults, gathered here so one edit flips them.
 * - `closedFronts` (Q1): cells behind a DOOR/GLASS front or sliding panels are offered by the editor only while that front is open
 *   in the view (`'while-open'`), `'never'`, or `'always'`. Validation never rejects a stored guest because a door is closed now.
 * - `noFit` (Q2): a guest that fits nowhere on its host after an edit goes to the floor in front of the host (`'floor'`, with a
 *   notice), or is removed (`'delete'`, undoable).
 * - `wardrobeShelves` (Q5): the shelf zones of a module that also has a HANG zone (a wardrobe) host too.
 */
export interface ShelfHostingPolicy {
  closedFronts: 'while-open' | 'never' | 'always';
  noFit: 'floor' | 'delete';
  wardrobeShelves: boolean;
}

/** Owner-decided 2026-12-01 (Q1/Q2/Q5): see `ShelfHostingPolicy`. */
export const SHELF_HOSTING_POLICY: Readonly<ShelfHostingPolicy> = Object.freeze({
  closedFronts: 'while-open',
  noFit: 'floor',
  wardrobeShelves: true,
});

/**
 * May `cell` host at all (view independent)? Only the wardrobe rule (Q5) narrows it; a closed front never does (§3.3: validation is
 * independent of the view). Under `closedFronts: 'never'` a cell behind a closed front is not hostable either.
 */
export function shelfCellHostable(cell: Pick<ShelfCell, 'moduleHasHang' | 'closedFront'>, policy: ShelfHostingPolicy = SHELF_HOSTING_POLICY): boolean {
  if (cell.moduleHasHang && !policy.wardrobeShelves) return false;
  if (cell.closedFront && policy.closedFronts === 'never') return false;
  return true;
}

/**
 * §3.7: does the editor offer `cell` now? `exposed` is the view's answer for a cell behind a closed front (its door group is open,
 * or its bay is the one the sliding panels expose); OPEN cells are always offered.
 */
export function shelfCellOffered(cell: Pick<ShelfCell, 'moduleHasHang' | 'closedFront'>, exposed: boolean, policy: ShelfHostingPolicy = SHELF_HOSTING_POLICY): boolean {
  if (!shelfCellHostable(cell, policy)) return false;
  if (!cell.closedFront || policy.closedFronts === 'always') return true;
  return exposed;
}

/** A storage module's template entry: the item's product is a configured storage module of a known template. */
export function isStorageHost(item: Pick<PlacedItem, 'productId' | 'config'>, templates: TemplateCatalog | null | undefined): boolean {
  const entry = templates?.get(item.productId);
  return !!entry && !!item.config && isStorageModuleType(entry.moduleType);
}

/**
 * The `ShelfHost` of a placed storage module at its (derived) pose, drawn as the editor draws it (`moduleCarcassPlan` input,
 * `carcassLayout`); null when the item is not a configured storage module or its layout cannot be built. Cells are filtered by
 * `shelfCellHostable` under `policy`.
 */
export function storageShelfHost(
  item: PlacedItem,
  templates: TemplateCatalog | null | undefined,
  polygon: readonly Vec2[],
  policy: ShelfHostingPolicy = SHELF_HOSTING_POLICY,
): ShelfHost | null {
  if (!isStorageHost(item, templates) || !item.config) return null;
  const plan = moduleCarcassPlan(templates!.get(item.productId), item.productId, item.config);
  if (!plan?.input.interior) return null;
  const layout = carcassLayout(plan.input);
  if (layout.issues.length || !layout.parts.length) return null;
  const host = shelfHostOf({ position: item.position, rotationY: placedItemRotationY(item, polygon) }, layout, plan.input.interior);
  return { interior: host.interior, cells: host.cells.filter((c) => shelfCellHostable(c, policy)) };
}
