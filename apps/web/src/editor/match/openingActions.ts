import { effectiveFit } from '@keyif/scene-engine';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { openingFitContext, type ApplyOpeningProduct } from '../newRoomDefaults';
import { useMatchStore } from './match.store';
import { bulkStyleRows, withOpeningStyles, type OpeningRow } from './openingRows';

/**
 * M9-4 P2: what a tap on an opening card does (spec section 4). Every action is the user's: nothing here runs by itself. A finish is one scene
 * commit (the normal undo); a product goes through the existing atomic pick (`useApplyOpeningProduct`, passed in by the sheet), whose opening
 * patch is recomputed here from the live room and the real product, never taken from the proposal.
 */
export type OpeningNote = 'nofit' | 'gone' | 'busy';

const ui = () => useMatchStore.getState();
const editor = () => useEditorStore.getState();

/** Loads the candidate products of the opening rows (names, sizes, thumbnails, models) that the editor does not have yet. */
export async function ensureOpeningProducts(rows: readonly OpeningRow[]): Promise<void> {
  const have = editor().products;
  const ids = [...new Set(rows.flatMap((r) => r.candidates.map((c) => c.productId)))].filter((id) => !have[id]);
  if (ids.length === 0) return;
  editor().addProducts(await fetchProductsBatch(ids));
}

/** "Uygula": the suggested style for one opening (colour and product kept), recorded as `accepted`. */
export function applyOpeningStyle(row: OpeningRow): void {
  const style = row.suggestStyle;
  if (!style) return;
  editor().commit((scene) => withOpeningStyles(scene, [{ openingId: row.opening.openingId, style }]));
  ui().decide([{ capturedId: row.key, state: 'accepted' }]);
}

/** "Önerilen biçimleri uygula": one commit over openings that have no stored finish at all; never over an existing entry. Returns the count. */
export function applyOpeningStyles(rows: readonly OpeningRow[]): number {
  const scene = editor().scene;
  if (!scene) return 0;
  const targets = bulkStyleRows(rows, scene);
  if (targets.length === 0) return 0;
  editor().commit((s) => withOpeningStyles(s, targets.map((r) => ({ openingId: r.opening.openingId, style: r.suggestStyle! }))));
  ui().decide(targets.map((r) => ({ capturedId: r.key, state: 'accepted' as const })));
  return targets.length;
}

/**
 * "Yerleştir" / "Bunu seç": fits a candidate product into the opening. Re-reads the live opening and the product and recomputes the fit: a
 * product that no longer fits (the room changed, RESIZE, blocked) is refused with the `nofit` note and nothing changes. An API failure
 * throws (the sheet shows `openingPickErrorText`); the pick is one server transaction, so a failure changes nothing.
 */
export async function placeOpeningProduct(row: OpeningRow, productId: string, apply: ApplyOpeningProduct): Promise<OpeningNote | null> {
  const room = editor().room;
  const live = room?.openings.find((o) => o.id === row.opening.openingId);
  if (!room || !live || live.type !== row.opening.type) return 'gone';
  await ensureOpeningProducts([{ ...row, candidates: row.candidates.filter((c) => c.productId === productId) }]);
  const product = editor().products[productId];
  if (!product?.available || !product.opening || product.opening.openingType !== live.type) return 'nofit';
  const fit = effectiveFit(product.opening, product, live, openingFitContext(room, live));
  if ((fit.state !== 'EXACT' && fit.state !== 'FIT') || fit.blocked) return 'nofit';
  // One pick at a time, whichever row asked (the flag lives in the store, so closing the sheet mid-pick does not reset it).
  if (ui().pickBusy) return 'busy';
  const shownRun = ui().runId;
  ui().setPickBusy(true);
  try {
    await apply({ openingId: live.id, product, patch: fit.patch });
    // The decision is recorded on the run the sheet showed (`decide` remembers it): the pick may start a new run for the changed room.
    ui().decide([{ capturedId: row.key, state: 'swapped', productId }], shownRun);
  } finally {
    ui().setPickBusy(false);
  }
  return null;
}

/** "Olduğu gibi kalsın". */
export const keepOpening = (row: OpeningRow): void => ui().decide([{ capturedId: row.key, state: 'kept' }]);

/** "Yeniden öner": the row is open again. */
export const reopenOpening = (row: OpeningRow): void => ui().decide([{ capturedId: row.key, state: 'reverted' }]);

/** "Göster": selects the door or window in the 3D view. */
export const showOpening = (row: OpeningRow): void => editor().selectShell({ kind: 'opening', id: row.opening.openingId });
