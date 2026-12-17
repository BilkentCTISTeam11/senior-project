/**
 * OC-12 S6: what the vendor sees of a measured-skeleton model (§10.5, §13.1 S6 targets): the progress line, the result
 * card and at most one concrete request. Pure logic over the server's `SkeletonResult` contract (its endpoint comes in
 * S7); the component is `SkeletonResultCard.tsx`. Its sentences are held: `SKELETON_RESULT_SENTENCES_RELEASED`.
 */

export const SKELETON_STAGES = ['measured', 'parts', 'material', 'check', 'done', 'failed'] as const;
export type SkeletonStage = (typeof SKELETON_STAGES)[number];
export const SKELETON_STEPS = ['measured', 'parts', 'material', 'check'] as const;
export type SkeletonStep = (typeof SKELETON_STEPS)[number];
export const SKELETON_SIDES = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type SkeletonSide = (typeof SKELETON_SIDES)[number];
export type SkeletonSize = { width: number; depth: number; height: number };

/** OC-12 §23 P1.9: why a run failed, a closed code (only with `stage: 'failed'`). */
export const SKELETON_FAILED_REASONS = ['too_few_aligned', 'no_depth', 'template_mismatch', 'other'] as const;
export type SkeletonFailedReason = (typeof SKELETON_FAILED_REASONS)[number];

/** The server's answer (S7). Sizes in metres. */
export interface SkeletonResult {
  stage: SkeletonStage;
  /** The step the run was on when it failed (with `stage: 'failed'`). */
  failedAt?: SkeletonStep;
  /** §23 P1.9, optional: why it failed (only with `stage: 'failed'`). */
  failedReason?: SkeletonFailedReason;
  fitted: SkeletonSize | null;
  declared: SkeletonSize | null;
  /** Sides no point was seen on (the fit's `unseen`). */
  unseen: SkeletonSide[];
  /** Sides the vendor declared unseen (against a wall: the back). */
  declaredUnseen: SkeletonSide[];
  /** The vendor said the bottom can be seen (it is then requestable). */
  bottomVisible: boolean;
  declaredDisagrees: boolean;
  /** False when the fit reports a parameter on its bound or the judge's check failed (OC-12 §12.4). */
  templateMatch: boolean;
  /**
   * OC-12 §21.4, only after the server's fusion (a v3 phone's manifest): the view frames that aligned and that were left
   * out, and the sides the cloud is too thin on that a sharp still's AI face shows ("seen, geometry estimated"; never the
   * bottom, never also in `unseen`).
   */
  alignedFrames?: number;
  droppedFrames?: number;
  estimatedSides?: SkeletonSide[];
  /**
   * OC-12 §22.3 W1.5: sides in `unseen` that a dropped view frame's AI face names with confidence ≥ 0.9 (shot, but left out
   * of the measure). Never top or bottom; disjoint from `estimatedSides`. Wave 1's server sends only front and back.
   */
  droppedSides?: SkeletonSide[];
}

export type StepState = 'done' | 'current' | 'waiting' | 'failed';

/** P1: the four steps in order, each done / current / waiting, or failed where the run failed. */
export function progressLine(result: Pick<SkeletonResult, 'stage' | 'failedAt'>): { step: SkeletonStep; state: StepState }[] {
  const at = result.stage === 'done' ? SKELETON_STEPS.length : result.stage === 'failed'
    ? SKELETON_STEPS.indexOf(result.failedAt ?? 'measured') : SKELETON_STEPS.indexOf(result.stage);
  return SKELETON_STEPS.map((step, i) => ({
    step,
    state: i < at ? 'done' : i === at ? (result.stage === 'failed' ? 'failed' : 'current') : 'waiting',
  }));
}

/** A size is "off" when it differs from the declared one by more than this share. */
export const SIZE_OFF_SHARE = 0.03;
export type SizeRow = { axis: keyof SkeletonSize; fittedCm: string; declaredCm: string | null; off: boolean };

const cm = (metres: number) => (Math.round(metres * 1000) / 10).toFixed(1);

/** R1: the three sizes in cm (one decimal), each with the declared value and flagged beyond 3 %. */
export function sizeRows(result: Pick<SkeletonResult, 'fitted' | 'declared'>): SizeRow[] {
  if (!result.fitted) return [];
  return (['width', 'depth', 'height'] as const).map((axis) => {
    const fitted = result.fitted![axis];
    const declared = result.declared?.[axis] ?? null;
    return { axis, fittedCm: cm(fitted), declaredCm: declared === null ? null : cm(declared),
      off: declared !== null && declared > 0 && Math.abs(fitted - declared) / declared > SIZE_OFF_SHARE };
  });
}

export type SideLabel = { side: SkeletonSide; kind: 'notShot' | 'againstWall' | 'estimated' | 'dropped' };
/** The sides a `dropped` label can name (the parser refuses top and bottom in `droppedSides`). */
export const DROPPED_SIDES = ['front', 'back', 'left', 'right'] as const;

/**
 * R1: one label per side nobody shot; a side declared unseen against a wall says it was closed flat. OC-12 §21.5: a side
 * whose geometry is estimated from a labelled still (`estimatedSides`) says "tahmini", never "çekilmedi". OC-12 §22.3
 * W1.5: a side that was shot but whose still was left out of the measure (`droppedSides`) says "çekildi, ölçüye
 * katılamadı", never "çekilmedi"; it wins over "against a wall" (the vendor did shoot it).
 */
export function sideLabels(result: Pick<SkeletonResult, 'unseen' | 'declaredUnseen' | 'estimatedSides' | 'droppedSides'>): SideLabel[] {
  const estimated = result.estimatedSides ?? [];
  const dropped = result.droppedSides ?? [];
  const sides = SKELETON_SIDES.filter((side) => result.unseen.includes(side) || result.declaredUnseen.includes(side) || estimated.includes(side));
  return sides.map((side) => ({ side, kind: dropped.includes(side) && result.unseen.includes(side) ? 'dropped'
    : result.declaredUnseen.includes(side) ? 'againstWall' : estimated.includes(side) && !result.unseen.includes(side) ? 'estimated' : 'notShot' }));
}

/**
 * OC-12 §22.3 W1.5: "Ölçüme giren N görünüm karesinin M'si katıldı" (N = aligned + dropped view frames, M = aligned;
 * not the capture's every still), only when the server sent both counts and there was at least one frame.
 */
export function framesUsed(result: Pick<SkeletonResult, 'alignedFrames' | 'droppedFrames'>): { used: number; total: number } | null {
  if (typeof result.alignedFrames !== 'number' || typeof result.droppedFrames !== 'number') return null;
  const total = result.alignedFrames + result.droppedFrames;
  return total > 0 ? { used: result.alignedFrames, total } : null;
}

/**
 * The Turkish third-person possessive suffix after a numeral, with its apostrophe ("6'sı", "3'ü", "10'u"): vowel harmony
 * and buffer consonant follow the last spoken word (the last non-zero digit's place: units, tens, hundreds, thousands).
 */
export function trPossessiveSuffix(n: number): string {
  const units = ["'ı", "'i", "'si", "'ü", "'ü", "'i", "'sı", "'si", "'i", "'u"];
  const tens = ["", "'u", "'si", "'u", "'ı", "'si", "'ı", "'i", "'i", "'ı"];
  const whole = Math.abs(Math.trunc(n));
  if (whole === 0) return units[0]!;
  if (whole % 10 !== 0) return units[whole % 10]!;
  if (whole % 100 !== 0) return tens[(whole % 100) / 10]!;
  if (whole % 1000 !== 0) return "'ü";
  if (whole % 1_000_000 !== 0) return "'i";
  return "'u";
}

/**
 * OC-12 §21.5: the preview button after a done result: always shown; enabled with the fitted model, else disabled with its
 * reason: too few stills aligned (`alignedFrames` under MIN_PREVIEW_ALIGNED_FRAMES; §22.3 W1.4: said before the
 * mismatch, it is the cause), the template did not fit the sizes (our team looks), or (flow v3 review, finding 8) a
 * neutral "not right now" for any other missing model. §12.4: a mismatch never opens a model, even if one came.
 */
export type PreviewState = { enabled: true } | { enabled: false; reasonKey: string };
/** Flow v3 review (finding 8): the fusion needs at least this many aligned stills (the server's rule). */
export const MIN_PREVIEW_ALIGNED_FRAMES = 3;
export function previewState(result: Pick<SkeletonResult, 'stage' | 'templateMatch' | 'alignedFrames'>, hasModel: boolean): PreviewState | null {
  if (result.stage !== 'done') return null;
  if (hasModel && result.templateMatch) return { enabled: true };
  const tooFew = typeof result.alignedFrames === 'number' && result.alignedFrames < MIN_PREVIEW_ALIGNED_FRAMES;
  if (tooFew) return { enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notAligned' };
  if (!result.templateMatch) return { enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.mismatch' };
  return { enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notReady' };
}

/** The order an unseen side is asked for (Q1). */
export const REQUEST_ORDER: readonly SkeletonSide[] = ['right', 'left', 'back', 'top', 'front', 'bottom'];

export type SkeletonRequest =
  | { kind: 'photo'; side: SkeletonSide }
  | { kind: 'checkSize' }
  | { kind: 'teamReview' }
  | null;

/**
 * Q1: at most one request.
 * - Priority 1: the first unseen side (right, left, back, top, front; the bottom only when the vendor said it is
 *   visible) that was not declared unseen and (§22.3 W1.5) not already shot and dropped (`droppedSides`): one more
 *   photo from it.
 * - Priority 2: else, a size disagreement: check the size.
 * - Priority 3: else, a template mismatch: our team reviews it (no request to the vendor).
 * - Otherwise nothing.
 */
export function singleRequest(result: Pick<SkeletonResult, 'unseen' | 'declaredUnseen' | 'bottomVisible' | 'declaredDisagrees' | 'templateMatch' | 'droppedSides'>): SkeletonRequest {
  const dropped = result.droppedSides ?? [];
  const side = REQUEST_ORDER.find((s) => result.unseen.includes(s) && !result.declaredUnseen.includes(s) && !dropped.includes(s)
    && (s !== 'bottom' || result.bottomVisible));
  if (side) return { kind: 'photo', side };
  if (result.declaredDisagrees) return { kind: 'checkSize' };
  if (!result.templateMatch) return { kind: 'teamReview' };
  return null;
}

/**
 * OC-12 S7a: the server's answer, strictly (the rules of `skeletonResultValue` in
 * packages/photo-model/src/fit/skeleton.ts; both are tested against `__fixtures__/skeleton-result.json` and its invalid
 * list; a change here is made there too). Null when it does not pass. Unknown keys are dropped. The optional v3 keys
 * (§21.4, §22.3 W1.5): `alignedFrames` and `droppedFrames` are counts; `estimatedSides` is a unique side list, never the
 * bottom, none unseen; `droppedSides` is a unique list of unseen sides, never top or bottom, none also estimated (wave 1's
 * server sends only front and back; front, back, left and right all pass). §23 P1.9: `failedReason`, optional, one of
 * SKELETON_FAILED_REASONS and only with `stage: 'failed'`.
 */
export function parseSkeletonResult(value: unknown): SkeletonResult | null {
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
  const keys = ['stage', 'fitted', 'declared', 'unseen', 'declaredUnseen', 'bottomVisible', 'declaredDisagrees', 'templateMatch'];
  if (!isRecord(value) || !keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))) return null;
  if (!oneOf(SKELETON_STAGES, value.stage)) return null;
  if (value.stage === 'failed' ? !oneOf(SKELETON_STEPS, value.failedAt) : value.failedAt !== undefined) return null;
  // §23 P1.9, optional: a closed code, only on a failed run (absent stays absent; null or another word is refused).
  const hasReason = Object.prototype.hasOwnProperty.call(value, 'failedReason');
  if (hasReason && (value.stage !== 'failed' || !oneOf(SKELETON_FAILED_REASONS, value.failedReason))) return null;
  const size = (v: unknown): SkeletonSize | null | undefined => {
    if (v === null) return null;
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 10;
    return isRecord(v) && ok(v.width) && ok(v.depth) && ok(v.height) ? { width: v.width, depth: v.depth, height: v.height } : undefined;
  };
  const sides = (v: unknown): SkeletonSide[] | null =>
    Array.isArray(v) && v.every((side) => oneOf(SKELETON_SIDES, side)) && new Set(v).size === v.length ? [...(v as SkeletonSide[])] : null;
  const fitted = size(value.fitted);
  const declared = size(value.declared);
  const unseen = sides(value.unseen);
  const declaredUnseen = sides(value.declaredUnseen);
  if (fitted === undefined || declared === undefined || !unseen || !declaredUnseen) return null;
  if (typeof value.bottomVisible !== 'boolean' || typeof value.declaredDisagrees !== 'boolean' || typeof value.templateMatch !== 'boolean') return null;
  // §12.4: the sizes of a non-matching template are never sent; a run that is not done has none.
  if (fitted !== null && (!value.templateMatch || value.stage !== 'done')) return null;
  // §21.4, optional: absent keys stay absent; a present key must be valid (null refused), as the server's reader.
  const has = (key: string) => Object.prototype.hasOwnProperty.call(value, key);
  const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
  if (has('alignedFrames') && !count(value.alignedFrames)) return null;
  if (has('droppedFrames') && !count(value.droppedFrames)) return null;
  let estimatedSides: SkeletonSide[] | undefined;
  if (has('estimatedSides')) {
    const list = sides(value.estimatedSides);
    if (!list || list.includes('bottom') || list.some((side) => unseen.includes(side))) return null;
    estimatedSides = list;
  }
  // §22.3 W1.5, optional: a unique list of the unseen sides, never top or bottom, none also estimated.
  let droppedSides: SkeletonSide[] | undefined;
  if (has('droppedSides')) {
    const list = sides(value.droppedSides);
    if (!list || list.some((side) => side === 'top' || side === 'bottom' || !unseen.includes(side) || (estimatedSides ?? []).includes(side))) return null;
    droppedSides = list;
  }
  return {
    stage: value.stage, ...(value.stage === 'failed' ? { failedAt: value.failedAt as SkeletonStep } : {}),
    ...(hasReason ? { failedReason: value.failedReason as SkeletonFailedReason } : {}), fitted, declared, unseen, declaredUnseen,
    bottomVisible: value.bottomVisible, declaredDisagrees: value.declaredDisagrees, templateMatch: value.templateMatch,
    ...(has('alignedFrames') ? { alignedFrames: value.alignedFrames as number } : {}),
    ...(has('droppedFrames') ? { droppedFrames: value.droppedFrames as number } : {}),
    ...(estimatedSides ? { estimatedSides } : {}),
    ...(droppedSides ? { droppedSides } : {}),
  };
}

/** The card while the request runs (the route is synchronous: it answers done or failed). */
export function runningSkeleton(stage: 'measured' | 'failed' = 'measured'): SkeletonResult {
  return {
    stage, ...(stage === 'failed' ? { failedAt: 'measured' as const } : {}), fitted: null, declared: null, unseen: [], declaredUnseen: [],
    bottomVisible: false, declaredDisagrees: false, templateMatch: true,
  };
}

/** The sentence key of a request (null: no line). */
export function requestKey(request: SkeletonRequest): string | null {
  if (!request) return null;
  return request.kind === 'photo' ? `objectCapture.skeleton.request.photo.${request.side}` : `objectCapture.skeleton.request.${request.kind}`;
}

/**
 * OC-12 §23 P1.6, §12 I4: a failed run's one sentence and its one action, from the server's `failedReason` (none, from an
 * older server, reads as `other`). Every reason has one action: too few stills aligned, no depth and any other reason ask
 * for more stills walked round the product (`append`: the card's append request in walk mode); a template mismatch sends
 * it to our team (`team`: "Ekibe gönder", the test stack's submit). Null unless failed.
 */
export type FailedCard = { reason: SkeletonFailedReason; sentenceKey: string; actionKey: string; append: boolean; team: boolean };
export function failedCard(result: Pick<SkeletonResult, 'stage' | 'failedReason'>): FailedCard | null {
  if (result.stage !== 'failed') return null;
  const reason = result.failedReason ?? 'other';
  const team = reason === 'template_mismatch';
  return { reason, sentenceKey: `objectCapture.skeleton.failed.${reason}`,
    actionKey: team ? 'objectCapture.skeleton.failed.action.template_mismatch' : 'objectCapture.skeleton.failed.action.more', append: !team, team };
}
