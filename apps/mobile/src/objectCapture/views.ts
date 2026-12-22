import { missingPhotoSlots, type CapturePhotoSlot } from '@keyif/scene-schema';
import { AI_FACE_MIN_CONFIDENCE, AI_FACE_SURE_CONFIDENCE, BOTTOM_MAX_ELEVATION_DEG, topOf, type CoveragePose, type CoverageStill } from './coverage';
import type { ProductCaptureFace, ProductCaptureTarget } from './depthCapture';
import type { DialSide } from './guidedCapture';
import { angleDelta } from './shotPlan';

/**
 * OC-40 (docs/tasks/capture/OC-40-free-capture.md §3-4): which of the photo labels a still shows, and the checklist of
 * views on the capture screen. Pure. A view is named only from evidence:
 * - the vendor's own answer stands over everything;
 * - the phone's pose in the product's frame, only while the product's turn is known;
 * - the AI's face of the photo (the test build), only for the front, the back, the top and the bottom: its left and right
 *   were at chance level (OC-14 Finding A).
 * The two disagreeing, or neither knowing, gives null: the vendor is asked, or the photo stays unlabelled for the grid.
 * Left and right are those of a person standing in front of the product, facing it (azimuth +90 is the right side).
 */
export type ViewSlot = Exclude<CapturePhotoSlot, 'SIDE'>;

/** Half of a view's sector: eight views round the product, 45 degrees each. */
const HALF_SECTOR_DEG = 22.5;
const ROUND: readonly ViewSlot[] = ['FRONT', 'DIAGONAL_RIGHT', 'SIDE_RIGHT', 'BACK_DIAGONAL_RIGHT', 'BACK', 'BACK_DIAGONAL_LEFT', 'SIDE_LEFT', 'DIAGONAL_LEFT'];
/** The eight views round the product. */
export const ROUND_VIEWS: readonly ViewSlot[] = ['FRONT', 'BACK', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE_LEFT', 'SIDE_RIGHT', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT'];
const BEHIND: ReadonlySet<ViewSlot> = new Set<ViewSlot>(['BACK', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT']);

/** The view round the product at an azimuth (degrees), and the azimuth of such a view (null for the others). */
export function roundViewAt(azimuth: number): ViewSlot {
  const turned = (angleDelta(azimuth, 0) + 360) % 360;
  return ROUND[Math.floor((turned + HALF_SECTOR_DEG) / (2 * HALF_SECTOR_DEG)) % ROUND.length]!;
}
export function azimuthOfView(view: ViewSlot): number | null {
  const at = ROUND.indexOf(view);
  return at < 0 ? null : at * 2 * HALF_SECTOR_DEG;
}

/**
 * The view a camera pose shows; null for a horizontal view whose azimuth is not known, and while it may be the top or a side.
 * Never the bottom: a phone held low in front of a tall product shows its front.
 */
export function viewOfPose(pose: CoveragePose | null | undefined, azimuthKnown = true): ViewSlot | null {
  if (!pose || !Number.isFinite(pose.elevation)) return null;
  const top = topOf(pose);
  if (top !== 'no') return top === 'main' ? 'TOP' : null;
  return azimuthKnown && Number.isFinite(pose.azimuth) ? roundViewAt(pose.azimuth) : null;
}

/** The phone's views an AI face fits: a diagonal shows its two sides, so either name fits it. */
const FITS: Readonly<Record<Exclude<ProductCaptureFace, 'unknown'>, readonly ViewSlot[]>> = {
  front: ['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT'],
  back: ['BACK', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT'],
  // The AI's left and right say only that a side shows, not which.
  left: ['SIDE_LEFT', 'SIDE_RIGHT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT'],
  right: ['SIDE_LEFT', 'SIDE_RIGHT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT'],
  // A photo from above also shows a side: the phone's pose says which of the two it is.
  top: ['TOP', ...ROUND],
  bottom: ['BOTTOM', ...ROUND],
};
const FACE_VIEW: Readonly<Partial<Record<ProductCaptureFace, ViewSlot>>> = { front: 'FRONT', back: 'BACK', top: 'TOP', bottom: 'BOTTOM' };

/** What a view is read from: the still's pose and AI face, and what was decided for it before. */
export type ViewEvidence = Pick<CoverageStill, 'role' | 'pose' | 'azimuthKnown' | 'framed' | 'aiFace'> & {
  /** The vendor's answer; it stands over everything. */
  vendorView?: ViewSlot | null;
  /** A resumed still's view as an earlier session decided it (null: it could not tell); absent when nothing was kept. */
  keptView?: ViewSlot | null;
};

export function viewOfStill(still: ViewEvidence): ViewSlot | null {
  if (still.vendorView) return still.vendorView;
  // A kept view may be the vendor's own: it stands over the close detail too.
  if (still.keptView !== undefined) return still.keptView;
  if (still.role === 'closeup') return 'CLOSEUP';
  const phone = still.framed === false ? null : viewOfPose(still.pose, still.azimuthKnown !== false);
  const ai = still.aiFace && still.aiFace.face !== 'unknown' && still.aiFace.confidence >= AI_FACE_MIN_CONFIDENCE ? still.aiFace : null;
  if (!ai || ai.face === 'unknown') return phone;
  const sure = ai.confidence >= AI_FACE_SURE_CONFIDENCE;
  if (sure && ai.face === 'bottom' && still.pose && still.pose.elevation <= BOTTOM_MAX_ELEVATION_DEG) return 'BOTTOM';
  if (phone) return !sure || FITS[ai.face].includes(phone) ? phone : null;
  return sure ? FACE_VIEW[ai.face] ?? null : null;
}

/** A frame's view when no session kept one (an older build's capture): only what its label or its target says for certain. */
export function viewOfFrame(frame: { role?: string; target: string; face?: string; faceConfidence?: number | null; turnUnresolved?: boolean; azimuth?: number | null; turned?: boolean }): ViewSlot | null {
  if (frame.role === 'closeup' || frame.target.startsWith('closeup_')) return 'CLOSEUP';
  if (frame.target === 'three_quarter') {
    // The camera's place about the box names the diagonal only when the product was not turned.
    if (frame.turned || frame.turnUnresolved || typeof frame.azimuth !== 'number' || !Number.isFinite(frame.azimuth)) return null;
    const view = viewOfPose({ azimuth: frame.azimuth, elevation: 0, distance: 1 });
    return view === 'DIAGONAL_LEFT' || view === 'DIAGONAL_RIGHT' ? view : null;
  }
  if (!frame.face || frame.face === 'unknown') return null;
  // The AI's face as in `viewOfStill`: a sure one, never its left or right.
  if (typeof frame.faceConfidence === 'number') return frame.faceConfidence >= AI_FACE_SURE_CONFIDENCE ? FACE_VIEW[frame.face as ProductCaptureFace] ?? null : null;
  // The phone's face is a quarter of the way round, so it says no more than the target the photo was taken for: `side` was
  // also a back diagonal's, `manual` nobody's.
  if (frame.face === 'front' && frame.target === 'front') return 'FRONT';
  return frame.face === 'top' && frame.target === 'top' ? 'TOP' : null;
}

/** The manifest face of a view; null for a diagonal (the manifest has no name for it: the phone's estimate stays). */
export function faceOfView(view: ViewSlot): Exclude<ProductCaptureFace, 'unknown'> | null {
  switch (view) {
    case 'FRONT': return 'front';
    case 'BACK': return 'back';
    case 'SIDE_LEFT': return 'left';
    case 'SIDE_RIGHT': return 'right';
    case 'TOP': return 'top';
    case 'BOTTOM': return 'bottom';
    default: return null;
  }
}

/** The manifest's target for a view (its closed vocabulary has no back, bottom or back diagonal: `side`, as before). */
export function targetOfView(view: ViewSlot | null): ProductCaptureTarget {
  switch (view) {
    case null: return 'manual';
    case 'FRONT': return 'front';
    case 'DIAGONAL_LEFT': case 'DIAGONAL_RIGHT': return 'three_quarter';
    case 'TOP': return 'top';
    case 'CLOSEUP': return 'closeup_detail';
    default: return 'side';
  }
}

export type ChecklistOptions = {
  /** The product stays where it is: only what its front half shows. */
  fixed: boolean;
  /** It stands against a wall: nothing from behind. */
  againstWall: boolean;
};

/** The checklist, in the order it is shown. */
export function checklistViews(options: ChecklistOptions): ViewSlot[] {
  const all: ViewSlot[] = ['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE_LEFT', 'SIDE_RIGHT', 'BACK', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT', 'TOP', 'BOTTOM', 'CLOSEUP'];
  return all.filter((view) => !(BEHIND.has(view) && (options.fixed || options.againstWall)) && !(view === 'BOTTOM' && options.fixed));
}

/** What helps the model most, first. */
const USEFUL: readonly ViewSlot[] = ['FRONT', 'DIAGONAL_LEFT', 'SIDE_LEFT', 'BACK', 'SIDE_RIGHT', 'DIAGONAL_RIGHT', 'TOP', 'CLOSEUP', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT', 'BOTTOM'];

/**
 * One quiet suggestion: `asked` (the one side a finished capture's card asks for) first, then a view the server needs
 * (any one of its group), then the most useful missing one. Null when the list is complete.
 */
export function suggestedView(list: readonly ViewSlot[], taken: ReadonlySet<ViewSlot>, asked: ViewSlot | null = null): ViewSlot | null {
  if (asked && !taken.has(asked)) return asked;
  const missing = USEFUL.filter((view) => list.includes(view) && !taken.has(view));
  const required = missingPhotoSlots([...taken]).flat();
  return missing.find((view) => required.includes(view)) ?? missing[0] ?? null;
}

/** The dial of the five sides from the views taken: a side is seen by its own view. */
export const DIAL_VIEWS: Readonly<Record<DialSide, ViewSlot>> = { front: 'FRONT', right: 'SIDE_RIGHT', back: 'BACK', left: 'SIDE_LEFT', top: 'TOP' };
