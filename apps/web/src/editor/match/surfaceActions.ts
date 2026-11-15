import type { SceneDocument } from '@keyif/scene-schema';
import { fetchProductsBatch, type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { PENDING_TRAY_MAX, type PendingPlacement } from '../pendingPlacements';
import { useMatchStore } from './match.store';
import { carrierHostOf } from './carrierPlacement';
import type { MatchSurfaceItem } from './matchTypes';
import { chipProductFor, type SurfaceRow } from './surfaceRows';

/**
 * M9-4 P3: what a tap on a surface row does (spec section 5). The sheet never places a guest: "Yerleştirilecekler'e ekle" fills the tray with keyed
 * chips (the user places each one, B1 puts it on the carrier's replacement) and "Gerek yok" records `kept` (no scene change). Every decision goes
 * through the store's batched `decide`.
 */
export interface SurfaceAddResult {
  /** Chips added to the tray. */
  added: number;
  /** Open items that got no chip: the tray is full, or the product is not loaded or cannot be placed. */
  failed: number;
  /** Items whose chip is an unkeyed hand-off chip of the same product, now replaced by the item's keyed chip (the tray did not grow). */
  covered: number;
}

const ui = () => useMatchStore.getState();
const editor = () => useEditorStore.getState();

/** A product the tray can hold: available, with a model, not a bundle (the rule of `usePendingPlacements`, or its hydration would drop the chip). */
const trayable = (p: EditorProduct | undefined): p is EditorProduct => !!p && p.available !== false && !!p.asset?.glbUrl && !p.bundleMembers?.length;

/** Loads the candidate products of these rows (names, sizes, thumbnails, models) that the editor does not have yet. */
export async function ensureSurfaceProducts(rows: readonly SurfaceRow[]): Promise<void> {
  const have = editor().products;
  const ids = [...new Set(rows.flatMap((r) => r.items.flatMap((l) => l.item.candidates.map((c) => c.productId))))].filter((id) => !have[id]);
  if (ids.length === 0) return;
  editor().addProducts(await fetchProductsBatch(ids));
}

/**
 * "Yerleştirilecekler'e ekle": one keyed chip per open item with a candidate, product = the user's pick (when it is one of the item's candidates)
 * or the item's best. Skips what is already in the tray or placed (`addPendingPlacements` knows both keys). An unkeyed hand-off chip of the same
 * product is REPLACED by that item's keyed chip (same product, `covered`): the item becomes chipped, so it leaves the open work and placing the
 * chip records its key. The rest adds only as many chips as the tray has room for: the remainder is reported as `failed` ("N eklenemedi").
 */
export async function addSurfaceToTray(row: SurfaceRow, chosen: string | undefined): Promise<SurfaceAddResult> {
  try {
    await ensureSurfaceProducts([row]);
  } catch {
    // A failed fetch only means those items cannot be chipped now (counted below); the row stays open for a retry.
  }
  const store = editor();
  const unkeyed = new Map<string, PendingPlacement[]>();
  for (const chip of store.pendingPlacements) if (!chip.key) unkeyed.set(chip.productId, [...(unkeyed.get(chip.productId) ?? []), chip]);
  const queue: { productId: string; source: 'b1'; key: string }[] = [];
  const swaps: { chip: PendingPlacement; productId: string; key: string }[] = [];
  let failed = 0;
  for (const item of row.openItems) {
    const productId = chipProductFor(item, chosen);
    if (!productId) continue; // no candidate: nothing to chip (a NO_PRODUCT item is not a failure)
    if (!trayable(store.products[productId])) {
      failed++;
      continue;
    }
    const chip = unkeyed.get(productId)?.shift();
    if (chip) swaps.push({ chip, productId, key: item.key });
    else queue.push({ productId, source: 'b1', key: item.key });
  }
  // A swap frees the slot it takes (the unkeyed chip goes first); a swap that adds nothing (the key is taken meanwhile) gives its old chip back.
  let covered = 0;
  if (swaps.length > 0) {
    for (const swap of swaps) editor().removePendingPlacement(swap.chip.id);
    const made = new Set(editor().addPendingPlacements(swaps.map((s) => ({ productId: s.productId, source: 'b1' as const, key: s.key }))).map((e) => e.key));
    const lost = swaps.filter((s) => !made.has(s.key));
    if (lost.length > 0) editor().addPendingPlacements(lost.map((s) => ({ productId: s.chip.productId, source: s.chip.source })));
    covered = swaps.length - lost.length;
    failed += lost.length;
  }
  const free = Math.max(0, PENDING_TRAY_MAX - editor().pendingPlacements.length);
  const added = queue.length > 0 ? editor().addPendingPlacements(queue.slice(0, free)).length : 0;
  failed += queue.length - Math.min(queue.length, free);
  return { added, failed, covered };
}

/**
 * Which open items of a row can be placed with one tap now: the ones whose scanned carrier is already replaced by a product (the guest goes onto it),
 * and the ones that cannot yet (their carrier still a scanned box, or no carrier known). Items with no candidate are neither.
 */
export function splitByCarrier(row: SurfaceRow, scene: Pick<SceneDocument, 'items' | 'capturedEdits'> | null): { ready: MatchSurfaceItem[]; waiting: MatchSurfaceItem[] } {
  const ready: MatchSurfaceItem[] = [];
  const waiting: MatchSurfaceItem[] = [];
  for (const item of row.openItems) {
    if (item.candidates.length === 0) continue;
    (item.carrier && scene && carrierHostOf(scene, item.carrier.carrierId) ? ready : waiting).push(item);
  }
  return { ready, waiting };
}

export interface SurfacePlaceResult {
  /** Guests placed on their carriers. */
  placed: number;
  /** Ready items that were not placed (the plan refused, the tray is full, the product cannot be placed): their chip, if any, stays in the tray. */
  failed: number;
}

/**
 * "Yerleştir": one tap places every open item of the row whose carrier is already a product, each on its carrier (the tray's own placement, so the
 * origin rules, the key record and the `accepted` decision stay the one path's). Items that must wait for their carrier are left alone.
 */
export async function placeSurfaceRow(row: SurfaceRow, chosen: string | undefined): Promise<SurfacePlaceResult> {
  try {
    await ensureSurfaceProducts([row]);
  } catch {
    // counted as failed below
  }
  const { ready } = splitByCarrier(row, editor().scene);
  const wanted = ready.flatMap((item) => {
    const productId = chipProductFor(item, chosen);
    return productId ? [{ productId, source: 'b1' as const, key: item.key }] : [];
  });
  const usable = wanted.filter((w) => trayable(editor().products[w.productId])).slice(0, Math.max(0, PENDING_TRAY_MAX - editor().pendingPlacements.length));
  let failed = ready.length - usable.length;
  const chips = usable.length > 0 ? editor().addPendingPlacements(usable) : [];
  failed += usable.length - chips.length;
  let placed = 0;
  for (const chip of chips) {
    const result = editor().placePendingPlacement(chip.id);
    if (result.ok && result.state === 'placed') placed++;
    else {
      failed++;
      if (result.ok) editor().cancelSurfacePick(); // a host pick opened: not a one-tap placement
    }
  }
  return { placed, failed };
}

/** "Gerek yok": the row's open items are `kept` (no scene change). */
export const keepSurface = (row: SurfaceRow): void => ui().decide(row.openItems.map((item) => ({ capturedId: item.key, state: 'kept' as const })));

/** "Yeniden göster": the row's kept items are open again. */
export const reopenSurface = (row: SurfaceRow): void => ui().decide(row.keptItems.map((item) => ({ capturedId: item.key, state: 'reverted' as const })));
