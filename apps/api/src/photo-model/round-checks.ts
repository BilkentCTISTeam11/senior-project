/**
 * OC-10a (plan rule 19; found in part 4's measurement, prepared in part 7 for the rounds of parts 8 and 9): what a round
 * changed against the version it started from, as check rows. A correction round at lower effort dropped three bars the
 * previous version had, and every check passed: no check looked at what was there before. These rows do.
 *
 * Pure: two drafts and the round's layer in, rows out. No database, no model call. The diff is `draftDiff` (parts matched by
 * id, lengths within a millimetre equal). A FIRST round has no previous version and gets no row.
 *
 *  - `PARTS_REMOVED`: every part (box, cylinder, front, ring, panel) the previous draft had and the new one does not. FAIL
 *    when there is one. A removal is never silent, in the round's own layer either: a vendor who asked for a part to go
 *    confirms it, like any other FAIL. The one exception is a FRAME round's own frame parts: `replaceFrame` rebuilds the
 *    frame from the bars, so its old parts go by design (`replacedParts`).
 *  - `CHANGED_OUTSIDE_LAYER` (spec D5, D6): every difference outside the layer the round was for, parts that appeared
 *    included. FAIL when there is one. A round without a layer (answers, added photos) may change anything; it gets the
 *    row at OK with the count of what changed. Part 9: a PARTS round that changes the frame (its metal legs and bars,
 *    `framePartIds`) changed outside its layer too: the frame is the FRAME layer's. Neither row reverts or keeps anything
 *    by itself: the vendor confirms the change ("the product is like this") or corrects it in the next round.
 *
 * A row lists part ids and field paths (never a sentence); the vendor's projection keeps code, layer, level and flags only.
 */
import { vendorBand, type CheckDetail, type CheckLevel, type CheckRow, type CheckTable } from '@keyif/photo-model';
import { draftDiff, type DraftDifference, type DraftLayer } from './draft-diff';
import { framePartIds } from './frame';
import type { PhotoModelLayer } from './run-state';

export const ROUND_CHANGE_CODES = ['PARTS_REMOVED', 'CHANGED_OUTSIDE_LAYER'] as const;
/** Entries listed in a row; the counts are always whole. */
const LISTED = 20;
/** The lists of a draft whose entries are parts of the product. A material is not a part. */
const PART_LISTS = ['boxes', 'cylinders', 'fronts', 'rings', 'panels'] as const;

/**
 * Which layers of a draft (`DRAFT_FIELD_LAYERS`) a round of each kind is for. SURFACE: colour, material, pattern. PARTS:
 * shape, number, place, and the detail on them. FRAME: structure, and only of the frame's own parts (`replacedParts`).
 * `other` (the summary, the model's questions) belongs to no layer and is never held against a round.
 */
const ROUND_DRAFT_LAYERS: Readonly<Record<PhotoModelLayer, readonly DraftLayer[]>> = {
  SURFACE: ['materials'],
  PARTS: ['structure', 'detail'],
  FRAME: ['structure'],
};

/** `boxes[seat].min.x` -> `{ list: 'boxes', id: 'seat' }`; null for a path that is not inside a part. */
function partOf(path: string): { list: (typeof PART_LISTS)[number]; id: string } | null {
  const match = /^([a-z]+)\[([^\]]*)\]/.exec(path);
  const list = PART_LISTS.find((name) => name === match?.[1]);
  return list && match ? { list, id: match[2]! } : null;
}
const whole = (difference: DraftDifference): boolean => /^[a-z]+\[[^\]]*\]$/.test(difference.path);

export interface RoundChangeInput {
  /** The draft of the version the round started from (`round.baseVersionId`). */
  previous: unknown;
  /** The draft the round made. */
  next: unknown;
  /** The round's layer: set for a CORRECTION, null for answers and added photos. */
  layer: PhotoModelLayer | null;
  /**
   * FRAME rounds only: the ids of the frame's own parts in either draft (part 8 knows them: what `replaceFrame` removed and
   * what the bars became). Their removal and change is the round's work. Ignored for every other layer.
   */
  replacedParts?: readonly string[];
  /**
   * Review of part 8 (M1): a FRAME correction run as PARTS (no `replaceFrame` ran: the revise answer rewrote the draft). These
   * frame parts may CHANGE inside the round's layer, but one that is gone is still listed in PARTS_REMOVED. Ignored for every
   * other layer.
   */
  frameParts?: readonly string[];
}

/** The two rows of a round after the first; see the file's header. Both are always present, at OK when nothing was found. */
export function roundChangeRows(input: RoundChangeInput): CheckRow[] {
  const differences = draftDiff(input.previous, input.next).filter((difference) => difference.layer !== 'other' && difference.path !== 'questions' && !difference.path.startsWith('questions'));
  const replaced = new Set(input.layer === 'FRAME' ? input.replacedParts ?? [] : []);
  const changeable = new Set([...replaced, ...(input.layer === 'FRAME' ? input.frameParts ?? [] : [])]);
  const row = (code: (typeof ROUND_CHANGE_CODES)[number], level: CheckLevel, detail: CheckDetail): CheckRow =>
    ({ code, layer: 'structure', level, independent: 'yes', calibrated: true, question: false, reshoot: false, detail });

  // Parts that disappeared, whatever the round was for.
  const removed = differences
    .filter((difference) => difference.change === 'removed' && whole(difference))
    .map((difference) => partOf(difference.path))
    .filter((part): part is NonNullable<typeof part> => part !== null && !replaced.has(part.id));
  const removedRow = row('PARTS_REMOVED', removed.length > 0 ? 'FAIL' : 'OK', {
    count: removed.length, parts: removed.slice(0, LISTED).map((part) => part.id), lists: [...new Set(removed.map((part) => part.list))],
  });

  // Everything that changed outside the round's layer. Part 9: the frame (metal legs and bars, `framePartIds` of either
  // draft) is the FRAME layer's, so a PARTS round that touches it, adds to it or takes from it changed outside its layer.
  const allowed = input.layer === null ? null : ROUND_DRAFT_LAYERS[input.layer];
  const frame = new Set(input.layer === 'PARTS' ? [...framePartIds(input.previous), ...framePartIds(input.next)] : []);
  const onFrame = (difference: DraftDifference): boolean => {
    const part = partOf(difference.path);
    return part !== null && frame.has(part.id);
  };
  const inLayer = (difference: DraftDifference): boolean => {
    if (allowed === null) return true;
    if (!allowed.includes(difference.layer)) return false;
    if (input.layer === 'PARTS') return !onFrame(difference);
    if (input.layer !== 'FRAME') return true;
    const part = partOf(difference.path);
    return part !== null && changeable.has(part.id);
  };
  const outside = differences.filter((difference) => !inLayer(difference));
  const parts = [...new Set(outside.map((difference) => partOf(difference.path)?.id).filter((id): id is string => id !== undefined))];
  const added = outside.filter((difference) => difference.change === 'added' && whole(difference)).map((difference) => partOf(difference.path)?.id).filter((id): id is string => id !== undefined);
  const outsideRow = row('CHANGED_OUTSIDE_LAYER', outside.length > 0 ? 'FAIL' : 'OK', {
    roundLayer: input.layer, count: outside.length, changed: differences.length,
    fields: outside.slice(0, LISTED).map((difference) => difference.path),
    parts: parts.slice(0, LISTED), added: added.slice(0, LISTED),
    layers: [...new Set(outside.map((difference) => (onFrame(difference) ? 'frame' : difference.layer)))],
  });
  return [removedRow, outsideRow];
}

/**
 * A check table with rows added behind its own: the band, the counts and the unchecked layers are made again from all
 * rows, by the table's own rule (`vendorBand`). The table of `@keyif/photo-model` has no input for what a round changed;
 * this is where the API adds it.
 */
export function withCheckRows(table: CheckTable, rows: readonly CheckRow[]): CheckTable {
  if (rows.length === 0) return table;
  return tableOfRows([...table.rows, ...rows]);
}

/** A check table made from its rows, by the table's own rule: the band, the counts and the unchecked layers. */
export function tableOfRows(all: readonly CheckRow[]): CheckTable {
  const counts: Record<CheckLevel, number> = { FAIL: 0, FLAG: 0, OK: 0, NOT_CHECKED: 0 };
  for (const each of all) counts[each.level] += 1;
  return { rows: [...all], band: vendorBand(all), uncheckedLayers: [...new Set(all.filter((each) => each.level === 'NOT_CHECKED').map((each) => each.layer))], counts };
}
