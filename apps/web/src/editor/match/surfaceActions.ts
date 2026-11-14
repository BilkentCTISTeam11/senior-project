import { fetchProductsBatch, type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { PENDING_TRAY_MAX } from '../pendingPlacements';
import { useMatchStore } from './match.store';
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
  /** Items covered by an unkeyed hand-off chip of the same product (no second chip). */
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
 * or the item's best. Skips what is already in the tray or placed (`addPendingPlacements` knows both keys), takes an unkeyed hand-off chip of the
 * same product as that item's chip, and adds only as many as the tray has room for: the rest is reported as `failed` ("N eklenemedi").
 */
export async function addSurfaceToTray(row: SurfaceRow, chosen: string | undefined): Promise<SurfaceAddResult> {
  try {
    await ensureSurfaceProducts([row]);
  } catch {
    // A failed fetch only means those items cannot be chipped now (counted below); the row stays open for a retry.
  }
  const store = editor();
  const unkeyed = new Map<string, number>();
  for (const chip of store.pendingPlacements) if (!chip.key) unkeyed.set(chip.productId, (unkeyed.get(chip.productId) ?? 0) + 1);
  const queue: { productId: string; source: 'b1'; key: string }[] = [];
  let failed = 0;
  let covered = 0;
  for (const item of row.openItems) {
    const productId = chipProductFor(item, chosen);
    if (!productId) continue; // no candidate: nothing to chip (a NO_PRODUCT item is not a failure)
    if (!trayable(store.products[productId])) {
      failed++;
      continue;
    }
    const left = unkeyed.get(productId) ?? 0;
    if (left > 0) {
      unkeyed.set(productId, left - 1);
      covered++;
      continue;
    }
    queue.push({ productId, source: 'b1', key: item.key });
  }
  const free = Math.max(0, PENDING_TRAY_MAX - store.pendingPlacements.length);
  const added = queue.length > 0 ? editor().addPendingPlacements(queue.slice(0, free)).length : 0;
  failed += queue.length - Math.min(queue.length, free);
  return { added, failed, covered };
}

/** "Gerek yok": the row's open items are `kept` (no scene change). */
export const keepSurface = (row: SurfaceRow): void => ui().decide(row.openItems.map((item) => ({ capturedId: item.key, state: 'kept' as const })));

/** "Yeniden göster": the row's kept items are open again. */
export const reopenSurface = (row: SurfaceRow): void => ui().decide(row.keptItems.map((item) => ({ capturedId: item.key, state: 'reverted' as const })));
