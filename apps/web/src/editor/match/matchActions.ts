import type { TFunction } from 'i18next';
import { designWallOpeningZones } from '@keyif/scene-engine';
import { matchCategoryForCaptureKey, toCaptureKey } from '@keyif/scene-schema';
import { designWallOpeningRefusalText, designWallOpeningsAvailable } from '../designWallOpenings/designWallOpeningActions';
import { sharedWallIdsOf } from '../designWallOpenings/sharedWallIds';
import { withCapturedEdit } from '../capturedEdits';
import { fetchProductsBatch } from '../editor.api';
import { guestsOf } from '../guests';
import { useEditorStore } from '../editor.store';
import type { SceneDocument } from '@keyif/scene-schema';
import type { DecisionPatch } from './match.api';
import { useMatchStore } from './match.store';
import { CURTAIN_YES, isCurtainQuestion, choosePicks, planMatchRevert, rowPicks, type MatchApplyContext, type MatchApplyPlan, type MatchPick, type MatchRow, type MatchSkipReason } from './matchPlan';
import type { CurtainOpeningKind } from './matchCurtain';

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

/** The text of a skip reason: a `opening:<code>` (a window or balcony door could not be added for the curtain) says why through the designed-opening refusal text. */
export const skipReasonText = (t: TFunction, reason: string): string =>
  reason.startsWith('opening:') ? designWallOpeningRefusalText(t, { code: reason.slice('opening:'.length) } as Parameters<typeof designWallOpeningRefusalText>[1]) : t(`editor.match.reason.${reason}`);

/**
 * LV-8f-4: the answers that let a picked curtain add its window / balcony door to THIS design. Only while designed wall openings are available (else the row keeps its honest
 * "add a window first" text and nothing is offered). The answer is the stored "Evet" of the curtain question; a row that was accepted since (the decision no longer
 * holds the answer) keeps the kind of the opening its item created, so a swap ("Seç") adds the opening again after the old one went with the old item.
 */
function curtainOpeningsFor(picks: readonly MatchPick[], swappedIds: readonly string[] = []): { curtainOpenings?: MatchApplyContext['curtainOpenings'] } {
  if (!designWallOpeningsAvailable()) return {};
  const { scene, room, roomId } = editor();
  const answers = new Map<string, CurtainOpeningKind>();
  for (const { entry } of picks) {
    if (!isCurtainQuestion(entry)) continue;
    // The stored answer first (it also rides on `accepted` / `swapped`); the type of the opening the swapped item created is the fallback.
    const stored = ui().design?.entries[entry.capturedId]?.answer;
    const owned = scene ? designWallOpeningZones(scene).find((z) => z.createdByItemId !== undefined && swappedIds.includes(z.createdByItemId)) : undefined;
    const kind = stored && CURTAIN_YES.includes(stored) ? stored : owned ? (owned.type === 'DOOR' ? 'balcony-door' : 'window') : undefined;
    if (kind === 'window' || kind === 'balcony-door') answers.set(entry.capturedId, kind);
  }
  if (answers.size === 0) return {};
  const sharedWallIds = room ? sharedWallIdsOf(roomId, room) : undefined;
  return { curtainOpenings: { answers, ...(sharedWallIds ? { sharedWallIds } : {}) } };
}

/** A row tap: places (or swaps to) one candidate for every member of the row. The decision is written only for what was placed. */
export function placeRow(row: MatchRow, productId: string): RowNotes {
  const swapped = matchItemIdsOf(row);
  // Never swap an item out from under the products the user put on it.
  const scene = editor().scene;
  if (scene && swapped.some((id) => guestsOf(scene, id).length > 0)) return { [row.key]: 'guests' };
  const picks = rowPicks(row, productId);
  const plan = editor().applyMatchPicks(picks, { allowEdited: true, removeItemIds: swapped, ...curtainOpeningsFor(picks, swapped) });
  if (!plan) return {};
  if (plan.placed.length > 0) {
    const answers = curtainOpeningsFor(picks, swapped).curtainOpenings?.answers;
    ui().decide(plan.placed.map((p) => ({ capturedId: p.capturedId, state: swapped.length > 0 ? ('swapped' as const) : ('accepted' as const), ...(swapped.length > 0 ? { productId } : {}), ...(answers?.get(p.capturedId) ? { answer: answers.get(p.capturedId)! } : {}) })));
  }
  return notesOf(plan, [row]);
}

/** A row that carries an old `accepted` / `swapped` (the item was undone or removed meanwhile) and gets a fresh placement without a decision: its mark is cleared. */
const staleReviewed = (capturedId: string): boolean => {
  const state = ui().design?.entries[capturedId]?.state;
  return state === 'accepted' || state === 'swapped';
};

/**
 * "Tümünü yerleştir": the top candidate of every open choice row in one commit; the items stay "Önerildi". A stale review mark of an object that is
 * placed again here (the earlier item was undone) is cleared with a `reverted` record, so the new item is not shown as confirmed.
 */
export function placeAll(rows: readonly MatchRow[]): RowNotes {
  const products = editor().products;
  const withOpenings = designWallOpeningsAvailable();
  const picks = choosePicks(rows, (id) => !!products[id], withOpenings ? (id) => ui().design?.entries[id]?.answer : undefined);
  const plan = editor().applyMatchPicks(picks, curtainOpeningsFor(picks));
  if (!plan) return {};
  const stale = plan.placed.filter((p) => staleReviewed(p.capturedId));
  if (stale.length > 0) ui().decide(stale.map((p) => ({ capturedId: p.capturedId, state: 'reverted' as const })));
  return notesOf(plan, rows);
}

/** "Önerileri yerleştir" on a light class: its candidates are fetched first, then the same one-commit placement as "Tümünü yerleştir". */
export async function placeLightRows(rows: readonly MatchRow[]): Promise<RowNotes> {
  await ensureCandidateProducts(rows);
  return placeAll(rows);
}

/** "Tamam" / "Tümünü kabul": marks placed matcher items as reviewed; the scene does not change. */
export function acceptRows(rows: readonly MatchRow[]): void {
  ui().decide(rows.filter((r) => r.state === 'placed').flatMap((r) => r.entries.map((e) => {
    // A curtain question keeps its "Evet" answer through the review mark.
    const answer = isCurtainQuestion(e) ? ui().design?.entries[e.capturedId]?.answer : undefined;
    return { capturedId: e.capturedId, state: 'accepted' as const, ...(answer && CURTAIN_YES.includes(answer) ? { answer } : {}) };
  })));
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
  if (!scene) return { removed: [] as string[], chosen: 0, keptSurface: 0, keptGuests: 0, capturedIds: [] as string[] };
  return planMatchRevert({ scene, proposal: ui().proposal, decisions: ui().design, remove: (s) => s });
}

/** What "Tümünü geri al" did, for the result line's "Geri al": the scene it produced and the review marks it replaced. */
export interface RevertAllResult {
  count: number;
  scene: SceneDocument | null;
  previous: DecisionPatch[];
}

/**
 * "Tümünü geri al": ONE commit that returns every matcher item (the ones the user tapped too) to its scanned box, and records `reverted` for each
 * (a later "Tümünü geri al" or a stale "accepted" can then never mistake them). Items that carry products and surface guests stay.
 */
export function revertAll(): RevertAllResult {
  const before = ui().design;
  const plan = editor().revertMatch({ proposal: ui().proposal, decisions: before });
  if (ui().auto) ui().setAuto(null);
  if (!plan || plan.removed.length === 0) return { count: 0, scene: null, previous: [] };
  const previous = plan.capturedIds.flatMap((id): DecisionPatch[] => {
    const d = before?.entries[id];
    return d && (d.state === 'accepted' || d.state === 'swapped') ? [{ capturedId: id, state: d.state, ...(d.productId ? { productId: d.productId } : {}) }] : [];
  });
  ui().decide(plan.capturedIds.map((id) => ({ capturedId: id, state: 'reverted' as const })));
  return { count: plan.removed.length, scene: editor().scene, previous };
}

/** "Geri al" in the result line of `revertAll`: an undo while the scene is still the one the revert made; the earlier review marks come back. */
export function undoRevertAll(result: RevertAllResult): boolean {
  if (!result.scene || editor().scene !== result.scene) return false;
  editor().undo();
  ui().decide(result.previous);
  return true;
}

/** "Yeniden öner" on a row whose box was kept: the row is open again (a `reverted` record, nothing changes in the scene). */
export function reopenKept(row: MatchRow): void {
  ui().decide(row.entries.map((e) => ({ capturedId: e.capturedId, state: 'reverted' as const })));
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
  // S1c (owner Q1 (c)): "is there a window or a balcony door behind this curtain?". Every answer is stored per design like the other decisions and changes nothing in the room
  // or the scene: "yes" (window / balcony-door) only lets the row offer its curtain candidates, "none" closes the row and the boxes stay.
  if (isCurtainQuestion(entry)) {
    if (entry.question!.options.includes(answer)) ui().decide([{ capturedId: entry.capturedId, state: 'answered', answer }]);
    return;
  }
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
  // Only the boxes the ANSWER hid come back (an R1/R2 "Hiçbiri" hides through `hideCapturedMany`, unmarked). A box a placement hid carries `hiddenByItemId` and comes back
  // with its item; a curtain question hides nothing, so a box the user hid is never shown by "Yanıtı değiştir".
  const hidden = isCurtainQuestion(row.entry) ? [] : [...ids].filter((id) => state.scene?.capturedEdits?.some((e) => e.capturedId === id && e.hidden && !e.hiddenByItemId));
  if (hidden.length > 0) state.commit((scene) => hidden.reduce((next, id) => withCapturedEdit(next, id, { hidden: undefined }), scene));
  ui().decide([{ capturedId: row.entry.capturedId, state: 'reverted' }]);
}

/**
 * "Göster" and a tap on the row: selects the scanned box or the placed item of a row in the 3D view and brings the camera to it (framed into
 * the part of the view the open review sheet leaves visible; the 2D plan has no camera to move).
 */
export function showRow(row: MatchRow): void {
  const state = editor();
  if (row.itemIds[0]) state.select(row.itemIds[0]);
  else state.selectCaptured(row.entry.capturedId);
  const now = editor();
  const selected = row.itemIds[0] ? now.selectedId === row.itemIds[0] : now.selectedCapturedId === row.entry.capturedId;
  if (selected && (now.cameraMode === 'ORBIT' || now.cameraMode === 'DOLLHOUSE' || now.cameraMode === 'TOP_DOWN')) now.requestCamera('focus');
}

/** "Ürün seç" on an answered R1 question: the replace catalogue on the class the user named. */
export function reopenCatalogue(row: MatchRow): void {
  const answer = ui().design?.entries[row.entry.capturedId]?.answer;
  if (answer && answer !== 'none') editor().openCatalogForCaptured(row.entry.capturedId, matchCategoryForCaptureKey(toCaptureKey(answer)) ?? null);
}
