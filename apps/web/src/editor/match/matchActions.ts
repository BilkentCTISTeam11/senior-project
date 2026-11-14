import { matchCategoryForCaptureKey, toCaptureKey } from '@keyif/scene-schema';
import { withCapturedEdit } from '../capturedEdits';
import { fetchProductsBatch } from '../editor.api';
import { guestsOf } from '../guests';
import { useEditorStore } from '../editor.store';
import { useMatchStore } from './match.store';
import { choosePicks, planMatchRevert, rowPicks, type MatchApplyPlan, type MatchRow, type MatchSkipReason } from './matchPlan';

/**
 * M9-4 P1c: what a tap in the review sheet does (spec 3.4, 5.2, 5.3). Each action is one scene commit at most, and records its review
 * decision; the origin of everything placed here is `MATCH` (a tap also writes `accepted`/`swapped`, a bulk placement writes nothing).
 */
export type RowNotes = Record<string, MatchSkipReason>;

const ui = () => useMatchStore.getState();
const editor = () => useEditorStore.getState();

/** The matcher items of a row (never a product the user placed themselves). */
const matchItemIdsOf = (row: MatchRow): string[] => {
  const scene = editor().scene;
  return row.itemIds.filter((id) => scene?.items.find((i) => i.id === id)?.origin === 'MATCH');
};

/** Loads the candidate products of rows into the editor (names, sizes, models): the ones the catalogue still offers. */
export async function ensureCandidateProducts(rows: readonly MatchRow[]): Promise<void> {
  const have = editor().products;
  const ids = [...new Set(rows.flatMap((r) => r.entry.candidates.map((c) => c.productId)))].filter((id) => !have[id]);
  if (ids.length === 0) return;
  editor().addProducts(await fetchProductsBatch(ids));
}

const notesOf = (plan: MatchApplyPlan, rows: readonly MatchRow[]): RowNotes => {
  const out: RowNotes = {};
  for (const skip of plan.skipped) {
    const row = rows.find((r) => r.entries.some((e) => e.capturedId === skip.capturedId));
    if (row) out[row.key] = skip.reason;
  }
  return out;
};

/** A row tap: places (or swaps to) one candidate for every member of the row. The decision is written only for what was placed. */
export function placeRow(row: MatchRow, productId: string): RowNotes {
  const swapped = matchItemIdsOf(row);
  // Never swap an item out from under the products the user put on it.
  const scene = editor().scene;
  if (scene && swapped.some((id) => guestsOf(scene, id).length > 0)) return { [row.key]: 'guests' };
  const plan = editor().applyMatchPicks(rowPicks(row, productId), { allowEdited: true, removeItemIds: swapped });
  if (!plan) return {};
  if (plan.placed.length > 0) {
    ui().decide(plan.placed.map((p) => ({ capturedId: p.capturedId, state: swapped.length > 0 ? ('swapped' as const) : ('accepted' as const), ...(swapped.length > 0 ? { productId } : {}) })));
  }
  return notesOf(plan, [row]);
}

/** "Tümünü yerleştir": the top candidate of every open choice row in one commit, no decisions (the items stay "Önerildi"). */
export function placeAll(rows: readonly MatchRow[]): RowNotes {
  const products = editor().products;
  const plan = editor().applyMatchPicks(choosePicks(rows, (id) => !!products[id]));
  return plan ? notesOf(plan, rows) : {};
}

/** "Tamam" / "Tümünü kabul": marks placed matcher items as reviewed; the scene does not change. */
export function acceptRows(rows: readonly MatchRow[]): void {
  ui().decide(rows.filter((r) => r.state === 'placed').flatMap((r) => r.entries.map((e) => ({ capturedId: e.capturedId, state: 'accepted' as const }))));
}

/** "Kutu kalsın": records the choice. A placed item goes back to its box first. */
export function keepBox(row: MatchRow): RowNotes {
  const notes = matchItemIdsOf(row).length > 0 ? boxBack(row) : {};
  if (Object.keys(notes).length === 0) ui().decide(row.entries.map((e) => ({ capturedId: e.capturedId, state: 'kept' as const })));
  return notes;
}

/** "Kutuya dön": removes one row's matcher items (whatever their state) and records `reverted`. */
export function boxBack(row: MatchRow): RowNotes {
  const ids = matchItemIdsOf(row);
  if (ids.length === 0) return {};
  const plan = editor().revertMatch({ proposal: ui().proposal, decisions: ui().design }, ids);
  if (!plan || plan.removed.length === 0) return plan && plan.keptGuests > 0 ? { [row.key]: 'guests' } : {};
  ui().decide(row.entries.map((e) => ({ capturedId: e.capturedId, state: 'reverted' as const })));
  return {};
}

/** What "Tümünü geri al" would do, for the confirmation (nothing is changed). */
export function previewRevertAll() {
  const scene = editor().scene;
  if (!scene) return { removed: [] as string[], keptAccepted: 0, keptGuests: 0 };
  return planMatchRevert({ scene, proposal: ui().proposal, decisions: ui().design, remove: (s) => s });
}

/** "Tümünü geri al": one commit; accepted items and items with guests stay. */
export function revertAll(): void {
  editor().revertMatch({ proposal: ui().proposal, decisions: ui().design });
  const auto = ui().auto;
  if (auto) ui().setAuto(null);
}

/** The banner's "Geri al" after the automatic apply: an undo while the scene is still the applied one, else the scene-based revert. */
export function undoAutoApply(): void {
  const auto = ui().auto;
  if (!auto) return;
  const state = editor();
  if (state.scene === auto.appliedScene) state.undo();
  else state.revertMatch({ proposal: ui().proposal, decisions: ui().design }, auto.itemIds);
  ui().setAuto(null);
}

/**
 * A "Hangisi?" answer. R1: Davlumbaz/Klima record the answer and open the replace catalogue on that class (never the retype route);
 * Hiçbiri hides the box. R2 (members [chandelier, fan]): Avize hides the fan box, Tavan vantilatörü the chandelier box, Hiçbiri both.
 */
export function answerQuestion(row: MatchRow, answer: string): void {
  const entry = row.entry;
  const conflict = entry.conflict;
  if (!conflict) return;
  if (conflict.rule === 'R1') {
    if (answer === 'none') {
      editor().hideCapturedMany([entry.capturedId]);
    } else {
      ui().decide([{ capturedId: entry.capturedId, state: 'answered', answer }]);
      editor().openCatalogForCaptured(entry.capturedId, matchCategoryForCaptureKey(toCaptureKey(answer)) ?? null);
    }
    return;
  }
  const [chandelier, fan] = conflict.members;
  const hide = answer === 'lighting.chandelier' ? [fan] : answer === 'climate.ceiling_fan' ? [chandelier] : [chandelier, fan];
  editor().hideCapturedMany(hide.filter((id): id is string => !!id));
  ui().decide([{ capturedId: entry.capturedId, state: 'answered', answer }]);
}

/**
 * Asks a "Hangisi?" question again (and undoes a "Hiçbiri"): the boxes the answer hid come back in ONE commit and the answer is recorded as
 * `reverted`, so the row is open again. Also the way back from a hidden row.
 */
export function reopenQuestion(row: MatchRow): void {
  const state = editor();
  const ids = new Set(row.entries.map((e) => e.capturedId));
  for (const id of row.entry.conflict?.members ?? []) ids.add(id);
  const hidden = [...ids].filter((id) => state.scene?.capturedEdits?.some((e) => e.capturedId === id && e.hidden));
  if (hidden.length > 0) state.commit((scene) => hidden.reduce((next, id) => withCapturedEdit(next, id, { hidden: undefined }), scene));
  ui().decide([{ capturedId: row.entry.capturedId, state: 'reverted' }]);
}

/** "Göster": selects the scanned box or the placed item of a row in the 3D view. */
export function showRow(row: MatchRow): void {
  const state = editor();
  if (row.itemIds[0]) state.select(row.itemIds[0]);
  else state.selectCaptured(row.entry.capturedId);
}

/** "Ürün seç" on an answered R1 question: the replace catalogue on the class the user named. */
export function reopenCatalogue(row: MatchRow): void {
  const answer = ui().design?.entries[row.entry.capturedId]?.answer;
  if (answer && answer !== 'none') editor().openCatalogForCaptured(row.entry.capturedId, matchCategoryForCaptureKey(toCaptureKey(answer)) ?? null);
}
