import {
  CORRECTION_COUNT_KEYS, CORRECTION_COUNT_MAX, CORRECTION_POINTS_MAX, CORRECTION_TEXT_MAX, type CorrectionCountKey, type CorrectionCounts,
  type CorrectionPointInput, type CorrectionRoundInput, type MarkRect, type PhotoModelRoundPoint, type PhotoModelView,
} from '../../../vendor/photoModel.api';

/**
 * OC-10a part 12: a correction round while the vendor writes it, pure. The page keeps one `RoundDraft`; the compare view
 * reads the marks of the point being written, the form everything else. A render mark keeps the version it was drawn
 * on; the page drops marks of another version whenever the version on screen changes (`dropRenderMarks`), and
 * `roundInput` refuses one that is not on the base.
 */

/** A point as written: its sentence, its marks, and counts as the fields hold them (text, so a half-typed field is kept). */
export interface DraftPoint {
  text: string;
  /**
   * A mark on a photo, with the photo set it was drawn on (review of f25b24c6, m1): a photo's number names another picture
   * in another set, so the page drops the mark when the set changes (`dropPhotoMarks`). `setId` stays on the page: it is
   * never sent (`roundInput`). Left out (undefined) only by a caller that does not know the set; such a mark is kept.
   */
  photo: { index: number; rect: MarkRect; setId?: string | null } | null;
  /** A mark on a render, with the version it was drawn on (review major 1). */
  render: { versionId: string; view: PhotoModelView; rect: MarkRect } | null;
  counts: Partial<Record<CorrectionCountKey, string>>;
}
export interface RoundDraft {
  open: boolean;
  layer: string | null;
  points: DraftPoint[];
  /** The point being written: an index of `points`, `'new'`, or null for none. */
  editing: number | 'new' | null;
  draft: DraftPoint;
  /** A one-line note about the last change the page made by itself (a failed round put back, marks dropped). */
  notes: ('refilled' | 'marksDropped' | 'photoMarksDropped')[];
}

export const emptyPoint = (): DraftPoint => ({ text: '', photo: null, render: null, counts: {} });
export const emptyRound = (): RoundDraft => ({ open: false, layer: null, points: [], editing: null, draft: emptyPoint(), notes: [] });

/** The draft holds something the vendor wrote (a point, or a point being written): "send again" asks before replacing it. */
export const draftInProgress = (draft: RoundDraft): boolean =>
  draft.points.length > 0 || (draft.editing !== null && (draft.draft.text.trim() !== '' || draft.draft.photo !== null || draft.draft.render !== null));

/**
 * Which counts code checks in a round, whatever its layer. Part 8: the stated LEGS are counted against the frame's bars
 * (COUNT_DIFFERS) exactly when the version's frame was measured: built from the scan in a FRAME round, or kept unchanged
 * from a measured base by any later round. The page cannot know before the round runs whether it will be (a FRAME
 * correction without a usable scan, or without a thin metal frame, runs as PARTS), so LEGS says "when the frame is
 * measured"; every other key is never counted and says "not checked automatically" (the API's COUNTS_UNCHECKED row).
 */
export const COUNTED_IF_FRAME_MEASURED: readonly CorrectionCountKey[] = ['LEGS'];

/**
 * A sentence as the API stores it (`apps/api/src/photo-model/correction.ts` `cleanSentence`, mirrored): control
 * characters, the line and paragraph separators and the direction overrides become spaces; every other invisible format
 * character (`\p{Cf}`) is taken out, except U+200D (emoji sequences); white space is folded and the ends trimmed. A
 * sentence of invisible characters only is empty, and the counter counts what is left. (The characters are built from
 * their code points: a literal line separator inside a regular expression would end the line.)
 */
const CONTROL = new RegExp(
  `[\\p{Cc}${[0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].map((code) => String.fromCharCode(code)).join('')}]`,
  'gu',
);
const ZWJ = String.fromCharCode(0x200d);
const INVISIBLE = new RegExp(`(?!${ZWJ})\\p{Cf}`, 'gu');
export function cleanSentence(value: string): string {
  return value.replace(CONTROL, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
}
/** Its length as the API counts it: code points of the cleaned sentence (an emoji is one, not two). */
export const sentenceLength = (value: string): number => [...cleanSentence(value)].length;

export type PointProblem = 'empty' | 'tooLong' | 'countInvalid' | 'countNeedsMark';

/** What stops a point from being added, or null. */
export function pointProblem(point: DraftPoint): { problem: PointProblem; key?: CorrectionCountKey } | null {
  const length = sentenceLength(point.text);
  if (length === 0) return { problem: 'empty' };
  if (length > CORRECTION_TEXT_MAX) return { problem: 'tooLong' };
  for (const key of CORRECTION_COUNT_KEYS) {
    const raw = (point.counts[key] ?? '').trim();
    if (raw === '') continue;
    if (!/^\d{1,2}$/.test(raw) || Number(raw) > CORRECTION_COUNT_MAX) return { problem: 'countInvalid', key };
    if (key === 'BARS_AT_MARK' && !point.photo && !point.render) return { problem: 'countNeedsMark', key };
  }
  return null;
}

export function countsOfDraft(point: DraftPoint): CorrectionCounts | null {
  const counts: CorrectionCounts = {};
  for (const key of CORRECTION_COUNT_KEYS) {
    const raw = (point.counts[key] ?? '').trim();
    if (/^\d{1,2}$/.test(raw)) counts[key] = Number(raw);
  }
  return Object.keys(counts).length > 0 ? counts : null;
}

/**
 * The body of `POST …/corrections`: exactly the documented fields. A render mark carries the version it was drawn on;
 * one drawn on another version than the base is refused here (null), never sent under the base's id (review major 1:
 * the server would crop the wrong render).
 */
export function roundInput(draft: Pick<RoundDraft, 'layer' | 'points'>, baseVersionId: string): CorrectionRoundInput | null {
  if (!draft.layer || draft.points.length < 1 || draft.points.length > CORRECTION_POINTS_MAX) return null;
  const points: CorrectionPointInput[] = [];
  for (const point of draft.points) {
    if (pointProblem(point)) return null;
    if (point.render && point.render.versionId !== baseVersionId) return null;
    points.push({
      text: cleanSentence(point.text),
      photo: point.photo ? { index: point.photo.index, rect: { ...point.photo.rect } } : null,
      render: point.render ? { versionId: point.render.versionId, view: point.render.view, rect: { ...point.render.rect } } : null,
      counts: countsOfDraft(point),
    });
  }
  return { layer: draft.layer, baseVersionId, points };
}

/**
 * A failed round's points back in the form ("send again"). A render mark on another version than the one now corrected
 * cannot be carried (the API takes render marks on the base only): it is dropped, and the form says so. A layer the API
 * no longer offers (`offered`) is not refilled: the vendor chooses again.
 */
export function refillFrom(points: readonly PhotoModelRoundPoint[], layer: string | null, baseVersionId: string, offered?: readonly string[], photoSetId?: string | null): RoundDraft {
  let dropped = false;
  const refilled = points.slice(0, CORRECTION_POINTS_MAX).map((point): DraftPoint => {
    const keep = point.render !== null && point.render.versionId === baseVersionId;
    if (point.render && !keep) dropped = true;
    const counts: DraftPoint['counts'] = {};
    for (const key of CORRECTION_COUNT_KEYS) if (point.counts?.[key] !== undefined) counts[key] = String(point.counts[key]);
    // BARS_AT_MARK needs a mark: without the dropped one it would be refused, so it goes with it (and the note says so).
    if (counts.BARS_AT_MARK !== undefined && !point.photo && !keep) delete counts.BARS_AT_MARK;
    // A failed round's photo marks are on the run's set, which is the set on the page (a replaced set ends the run).
    const photo = point.photo ? { index: point.photo.index, rect: point.photo.rect, ...(photoSetId !== undefined ? { setId: photoSetId } : {}) } : null;
    return { text: point.text, photo, render: keep && point.render ? { versionId: point.render.versionId, view: point.render.view, rect: point.render.rect } : null, counts };
  });
  const keptLayer = layer !== null && (offered === undefined || offered.includes(layer)) ? layer : null;
  return { open: true, layer: keptLayer, points: refilled, editing: null, draft: emptyPoint(), notes: dropped ? ['refilled', 'marksDropped'] : ['refilled'] };
}

/**
 * The version on screen is `versionId` (null: none): render marks drawn on any other version cannot stay. Returns the
 * same draft when nothing is dropped, so the page can call it on every change of the version shown (a poll that brings
 * a newer version included) without a render loop.
 */
export function dropRenderMarks(draft: RoundDraft, versionId: string | null = null): RoundDraft {
  const off = (point: DraftPoint) => point.render !== null && point.render.versionId !== versionId;
  const had = draft.points.some(off) || off(draft.draft);
  if (!had) return draft;
  const strip = (point: DraftPoint): DraftPoint => {
    if (!off(point)) return point;
    const counts = { ...point.counts };
    if (!point.photo) delete counts.BARS_AT_MARK;
    return { ...point, render: null, counts };
  };
  return { ...draft, points: draft.points.map(strip), draft: strip(draft.draft), notes: [...new Set([...draft.notes, 'marksDropped' as const])] };
}

/**
 * The photo set on the page is `setId` (null: none): photo marks drawn on another set cannot stay, since a photo's number
 * names another picture there (review of f25b24c6, m1). Same contract as `dropRenderMarks`: the same draft when nothing is
 * dropped; otherwise the marks go (BARS_AT_MARK with them when no render mark is left) and the form says so
 * (`photoMarksDropped`).
 */
export function dropPhotoMarks(draft: RoundDraft, setId: string | null): RoundDraft {
  const off = (point: DraftPoint) => point.photo !== null && point.photo.setId !== undefined && point.photo.setId !== setId;
  const had = draft.points.some(off) || off(draft.draft);
  if (!had) return draft;
  const strip = (point: DraftPoint): DraftPoint => {
    if (!off(point)) return point;
    const counts = { ...point.counts };
    if (!point.render) delete counts.BARS_AT_MARK;
    return { ...point, photo: null, counts };
  };
  // Its own note: `marksDropped` speaks of the model's image and another version.
  return { ...draft, points: draft.points.map(strip), draft: strip(draft.draft), notes: [...new Set([...draft.notes, 'photoMarksDropped' as const])] };
}

/**
 * Correction layers of the check rows' layers: a row of the structure leads to PARTS, of the materials to SURFACE, of the
 * frame to FRAME. A row of the counts leads to FRAME too: the one count a code checks is the legs against the frame's bars
 * (COUNT_DIFFERS, part 8). Review of bee8df2b (m8): where FRAME is not offered, a frame or counts row chooses no layer (the
 * vendor does): a PARTS round that changes the frame changed outside its layer (part 9, CHANGED_OUTSIDE_LAYER).
 */
export function layerOfCheck(checkLayer: string, offered: readonly string[]): string | null {
  const layer = checkLayer === 'structure' ? 'PARTS' : checkLayer === 'materials' ? 'SURFACE' : checkLayer === 'frame' || checkLayer === 'counts' ? 'FRAME' : null;
  return layer && offered.includes(layer) ? layer : null;
}
