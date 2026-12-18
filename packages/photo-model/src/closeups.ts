/**
 * OC-01c step A: close-up renders. A close-up is a rectangle on the front, the left side or the back of the product,
 * given in the draft's own millimetres (see `CLOSEUP_VIEWS`), rendered orthographically from straight in front of
 * that side. This file holds the pure parts: reading the list and turning a rectangle into a camera.
 *
 * Where a blueprint coordinate lies in the render scene:
 *  - `blueprintFromDraft` and `buildBlueprint` put the floor centre of the DECLARED box at the origin, in metres:
 *    X = x / 1000 - W / 2, Y = y / 1000, Z = z / 1000 - D / 2.
 *  - `normalizeGlb` then moves the model so that the centre of its BOUNDS is on the vertical axis and its lowest
 *    point on the floor. The bounds include what stands proud of the box (handles in front of the doors), so the
 *    declared box is no longer centred: every position has `normaliseShift(bounds)` subtracted.
 *  - `render.py` imports that model as it is: glTF (X, Y, Z) is Blender (X, -Z, Y).
 * A front view does not care about the shift along Z, only about those along X and Y.
 */
import { z } from 'zod';
import type { BlueprintSize } from '@keyif/scene-engine/blueprint';

export const MAX_CLOSEUPS = 8;
/** Pixels on the long side of a close-up. */
export const CLOSEUP_PX = 640;
/** Added on every side, as a share of the rectangle's own extent in that direction. */
export const CLOSEUP_MARGIN = 0.1;
/** A region is at least this large in both directions. */
export const MIN_REGION_MM = 20;
/**
 * The short side of a close-up is never fewer pixels than this: a band that is 20 mm high and a door wide would
 * otherwise be a strip a few pixels high. Such a region gets more of its surroundings on its short side instead.
 */
export const MIN_SHORT_PX = 160;
/** Coordinates within this of a face of the box count as on it (a file may say 2064.0001). */
const FACE_SLACK_MM = 0.5;

const span = z.object({ min: z.number(), max: z.number() }).strict();
/**
 * The side a close-up looks at, always straight on and level. `y` is millimetres above the floor in every view; `x` is
 * millimetres along the view's own left-to-right: from the box's left face for `front`, from its back face for `left`
 * (seen from the left, the front is on the right) and from its right face for `back` (seen from behind, the right face
 * is on the left).
 */
export const CLOSEUP_VIEWS = ['front', 'left', 'back'] as const;
export type CloseupView = (typeof CLOSEUP_VIEWS)[number];
/** A rectangle on one view of the model. */
export const regionSchema = z.object({ view: z.enum(CLOSEUP_VIEWS), x: span, y: span }).strict();
export type Region = z.infer<typeof regionSchema>;

export const ID_PATTERN = /^[a-z0-9_-]{1,24}$/;
const closeupSchema = regionSchema.extend({ id: z.string().regex(ID_PATTERN) }).strict();
export type Closeup = z.infer<typeof closeupSchema>;

const problems = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join('.') || 'file'}: ${issue.message}`).join('; ');

/** Why a region cannot be rendered on a product of `size`, or null when it can. */
export function regionProblem(region: Region, size: BlueprintSize): string | null {
  const limits = { x: (region.view === 'left' ? size.depth : size.width) * 1000, y: size.height * 1000 } as const;
  for (const axis of ['x', 'y'] as const) {
    const { min, max } = region[axis];
    if (!Number.isFinite(min) || !Number.isFinite(max)) return `${axis} is not a number`;
    if (max - min < MIN_REGION_MM) return `${axis} spans ${(max - min).toFixed(0)} mm; at least ${MIN_REGION_MM} mm is needed`;
    if (min < -FACE_SLACK_MM || max > limits[axis] + FACE_SLACK_MM) return `${axis} ${min}..${max} mm leaves the declared box (0..${Math.round(limits[axis])} mm)`;
  }
  return null;
}

/** Ids must be unique; returns the first one that is not. */
export const repeatedId = (items: readonly { id: string }[]): string | null => {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) return id;
    seen.add(id);
  }
  return null;
};

/** Reads a `--closeups` file. Throws with every reason when it is not a list of at most six regions inside the box. */
export function parseCloseups(json: unknown, size: BlueprintSize): Closeup[] {
  const parsed = z.array(closeupSchema).max(MAX_CLOSEUPS).safeParse(json);
  if (!parsed.success) throw new Error(`Invalid close-ups: ${problems(parsed.error)}`);
  const twice = repeatedId(parsed.data);
  if (twice !== null) throw new Error(`Invalid close-ups: the id "${twice}" is used twice`);
  for (const closeup of parsed.data) {
    const problem = regionProblem(closeup, size);
    if (problem) throw new Error(`Invalid close-ups: "${closeup.id}": ${problem}`);
  }
  return parsed.data;
}

export type Shift = readonly [number, number, number];
export const NO_SHIFT: Shift = [0, 0, 0];

/**
 * What `normalizeGlb` subtracts from every position of a model with these bounds (metres): the centre of the bounds
 * along X and Z and their lowest point along Y. It leaves a model alone that is already there within a micrometre.
 */
export function normaliseShift(bounds: { min: readonly number[]; max: readonly number[] }): Shift {
  const cx = (bounds.min[0]! + bounds.max[0]!) / 2;
  const cz = (bounds.min[2]! + bounds.max[2]!) / 2;
  const dy = bounds.min[1]!;
  if (![cx, cz, dy].every(Number.isFinite)) return NO_SHIFT;
  return Math.abs(cx) > 1e-6 || Math.abs(cz) > 1e-6 || Math.abs(dy) > 1e-6 ? [cx, dy, cz] : NO_SHIFT;
}

export interface CloseupFrame {
  view: CloseupView;
  /**
   * Where the camera looks, in the render scene (the normalised model), in metres: along the scene's X axis (front and
   * back) or Y axis (left), and above the floor.
   */
  centre: [number, number];
  /** Metres that the longer side of the image covers (Blender's `ortho_scale`). */
  orthoScale: number;
  widthPx: number;
  heightPx: number;
  /** What the image shows, in the draft's millimetres: the region, its margin, and what a thin region gained. */
  shown: { x: { min: number; max: number }; y: { min: number; max: number } };
}

/**
 * The camera of one close-up: an orthographic view from straight in front, framed on the region plus its margin, with
 * `px` pixels on the long side. `shift` is what normalising the model subtracted (`normaliseShift`).
 */
export function closeupFrame(region: Region, size: BlueprintSize, shift: Shift = NO_SHIFT, px = CLOSEUP_PX): CloseupFrame {
  const midX = (region.x.min + region.x.max) / 2;
  const midY = (region.y.min + region.y.max) / 2;
  let wide = (region.x.max - region.x.min) * (1 + 2 * CLOSEUP_MARGIN);
  let high = (region.y.max - region.y.min) * (1 + 2 * CLOSEUP_MARGIN);
  const shortest = (Math.max(wide, high) * Math.min(MIN_SHORT_PX, px)) / px;
  wide = Math.max(wide, shortest);
  high = Math.max(high, shortest);
  const long = Math.max(wide, high);
  const widthPx = wide >= high ? px : Math.max(1, Math.round((px * wide) / high));
  const heightPx = high > wide ? px : Math.max(1, Math.round((px * high) / wide));
  // The long side is exact. The short side is a whole number of pixels, so what it shows follows from that number.
  const shownWide = (long * widthPx) / Math.max(widthPx, heightPx);
  const shownHigh = (long * heightPx) / Math.max(widthPx, heightPx);
  // glTF (X, Y, Z) is Blender (X, -Z, Y). Seen from the left the camera's right is Blender -Y (the front); seen from
  // behind it is Blender -X (the left face).
  const across =
    region.view === 'left' ? -(midX / 1000 - size.depth / 2 - shift[2]) : region.view === 'back' ? size.width / 2 - midX / 1000 - shift[0] : midX / 1000 - size.width / 2 - shift[0];
  return {
    view: region.view,
    centre: [across, midY / 1000 - shift[1]],
    orthoScale: long / 1000,
    widthPx,
    heightPx,
    shown: { x: { min: midX - shownWide / 2, max: midX + shownWide / 2 }, y: { min: midY - shownHigh / 2, max: midY + shownHigh / 2 } },
  };
}

/** Where a point of the draft (millimetres) lands in a close-up, in pixels from its top-left corner. */
export function closeupPixel(frame: CloseupFrame, xMm: number, yMm: number): [number, number] {
  const { x, y } = frame.shown;
  return [((xMm - x.min) / (x.max - x.min)) * frame.widthPx, ((y.max - yMm) / (y.max - y.min)) * frame.heightPx];
}

/**
 * The frames as `render.py` reads them: `x,y,scale,width,height` per close-up, then `,left` or `,back` for a close-up
 * that is not of the front, separated by `;`.
 */
export const closeupArgument = (frames: readonly CloseupFrame[]): string =>
  frames
    .map((frame) => [frame.centre[0].toFixed(6), frame.centre[1].toFixed(6), frame.orthoScale.toFixed(6), frame.widthPx, frame.heightPx, ...(frame.view === 'front' ? [] : [frame.view])].join(','))
    .join(';');
