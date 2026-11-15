import {
  CORRECTION_COUNT_KEYS, CORRECTION_COUNT_MAX, CORRECTION_POINTS_MAX, CORRECTION_TEXT_MAX, type CorrectionCountKey, type CorrectionCounts,
  type CorrectionPointInput, type CorrectionRoundInput, type MarkRect, type PhotoModelRoundPoint, type PhotoModelView,
} from '../../../vendor/photoModel.api';

/**
 * OC-10a part 12: a correction round while the vendor writes it, pure. The page keeps one `RoundDraft`; the compare view
 * reads the marks of the point being written, the form everything else. Render marks are kept without a version: the
 * round corrects the version on screen, and they become `{ versionId: base }` only when the round is sent.
 */

/** A point as written: its sentence, its marks, and counts as the fields hold them (text, so a half-typed field is kept). */
export interface DraftPoint {
  text: string;
  photo: { index: number; rect: MarkRect } | null;
  render: { view: PhotoModelView; rect: MarkRect } | null;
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
  notes: ('refilled' | 'marksDropped')[];
}

export const emptyPoint = (): DraftPoint => ({ text: '', photo: null, render: null, counts: {} });
export const emptyRound = (): RoundDraft => ({ open: false, layer: null, points: [], editing: null, draft: emptyPoint(), notes: [] });

/**
 * Which counts code checks in a round of each layer. None in this slice: the API counts nothing in a PARTS or SURFACE
 * round (part 9) and FRAME rounds are not offered yet, so every key is labelled "not checked automatically".
 */
export const COUNTED_BY_CODE: Readonly<Record<string, readonly CorrectionCountKey[]>> = {};

/**
 * A sentence as the API stores it (`cleanSentence`): control characters, the line and paragraph separators and the
 * direction overrides become spaces, white space is folded and the ends trimmed.
 */
const CONTROL = new RegExp(
  `[\\p{Cc}${[0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].map((code) => String.fromCharCode(code)).join('')}]`,
  'gu',
);
export function cleanSentence(value: string): string {
  return value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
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

/** The body of `POST …/corrections`: exactly the documented fields, render marks on the base version. */
export function roundInput(draft: Pick<RoundDraft, 'layer' | 'points'>, baseVersionId: string): CorrectionRoundInput | null {
  if (!draft.layer || draft.points.length < 1 || draft.points.length > CORRECTION_POINTS_MAX) return null;
  const points: CorrectionPointInput[] = [];
  for (const point of draft.points) {
    if (pointProblem(point)) return null;
    points.push({
      text: cleanSentence(point.text),
      photo: point.photo ? { index: point.photo.index, rect: { ...point.photo.rect } } : null,
      render: point.render ? { versionId: baseVersionId, view: point.render.view, rect: { ...point.render.rect } } : null,
      counts: countsOfDraft(point),
    });
  }
  return { layer: draft.layer, baseVersionId, points };
}

/**
 * A failed round's points back in the form ("send again"). A render mark on another version than the one now corrected
 * cannot be carried (the API takes render marks on the base only): it is dropped, and the form says so.
 */
export function refillFrom(points: readonly PhotoModelRoundPoint[], layer: string | null, baseVersionId: string): RoundDraft {
  let dropped = false;
  const refilled = points.slice(0, CORRECTION_POINTS_MAX).map((point): DraftPoint => {
    const keep = point.render !== null && point.render.versionId === baseVersionId;
    if (point.render && !keep) dropped = true;
    const counts: DraftPoint['counts'] = {};
    for (const key of CORRECTION_COUNT_KEYS) if (point.counts?.[key] !== undefined) counts[key] = String(point.counts[key]);
    // BARS_AT_MARK needs a mark: without the dropped one it would be refused, so it goes with it (and the note says so).
    if (counts.BARS_AT_MARK !== undefined && !point.photo && !keep) delete counts.BARS_AT_MARK;
    return { text: point.text, photo: point.photo, render: keep && point.render ? { view: point.render.view, rect: point.render.rect } : null, counts };
  });
  return { open: true, layer, points: refilled, editing: null, draft: emptyPoint(), notes: dropped ? ['refilled', 'marksDropped'] : ['refilled'] };
}

/** The version on screen changed: render marks were made on the old one and cannot stay. */
export function dropRenderMarks(draft: RoundDraft): RoundDraft {
  const had = draft.points.some((point) => point.render) || draft.draft.render !== null;
  if (!had) return draft;
  const strip = (point: DraftPoint): DraftPoint => {
    const counts = { ...point.counts };
    if (!point.photo) delete counts.BARS_AT_MARK;
    return { ...point, render: null, counts };
  };
  return { ...draft, points: draft.points.map(strip), draft: strip(draft.draft), notes: [...new Set([...draft.notes, 'marksDropped' as const])] };
}

/** Correction layers of the check rows' layers: a row of the structure leads to PARTS, of the materials to SURFACE. */
export function layerOfCheck(checkLayer: string, offered: readonly string[]): string | null {
  const layer = checkLayer === 'structure' ? 'PARTS' : checkLayer === 'materials' ? 'SURFACE' : checkLayer === 'frame' ? (offered.includes('FRAME') ? 'FRAME' : 'PARTS') : null;
  return layer && offered.includes(layer) ? layer : null;
}
