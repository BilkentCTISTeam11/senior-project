/**
 * CV2-16g1b-1b-render (spec `CV2-16g1b-sliding-doors.md` rev 2, sections 2.1, 2.5, 9.1, 9.2): the pure numbers of a sliding product's render.
 * The ONE source of the engine-drawn barn rail and of the travel of a sliding leaf; the web renderer (`SlideRail`, `slidePose`) reads from here,
 * and the generator part G1b-2 ties `params-16g-g1b.json` to it through the drift test (`slidingTrack.test.ts`). Leaf only: it imports
 * `slidingDoors.ts` and nothing else.
 *
 * Model space is the product GLB's own frame: x along the wall (centred on the hole), y up from the sill, z toward the room, origin on the wall
 * centre of a 0.10 m reference wall. Every g1b model is authored stack-LEFT, so the open leaf travels toward -x; a RIGHT stack mirrors the whole
 * model about x = 0 (the renderer's mirror group), which flips the rail with it.
 */
import { POCKET_PULL_KEEP, SLIDE_RUN_MARGIN, SURFACE_RAIL_TOP, type SlideMode } from './slidingDoors';

/** The wall thickness the GLBs are authored for (the gate's z reference, `opening.ts`): half of it is the wall face's model z. */
export const SLIDE_REFERENCE_WALL_THICKNESS = 0.1;
/** The wall face in model space (z, toward the room): `SLIDE_REFERENCE_WALL_THICKNESS / 2`. */
export const SURFACE_FACE_Z = SLIDE_REFERENCE_WALL_THICKNESS / 2;
/**
 * A SURFACE model's group z, relative to the room wall face, for ANY wall thickness (spec section 9.2): the leaf then stands the same distance from
 * the face on a 0.05..0.50 m interior wall. POCKET and IN_FRAME stay centred on the wall.
 */
export const SURFACE_GROUP_Z = -SURFACE_FACE_Z;

/** The rail's constants; `params-16g-g1b.json` mirrors them under the key `slidingTrack` (drift test). */
export const SLIDING_TRACK = {
  /** Bar height (y, m): the bar's underside is `outer.height`, its top `outer.height + barThickness` (`SURFACE_RAIL_TOP`). */
  barThickness: SURFACE_RAIL_TOP,
  /** Bar depth (z, m). */
  barDepth: 0.04,
  /**
   * The bar (and with it the end stop, which sits inside the bar's end) runs this far (m) past the open leaf's far edge and past the shut leaf's
   * edge on the other side. It is `SLIDE_RUN_MARGIN`, the free wall `effectiveFit` keeps beyond a stacked leaf (`W + SLIDE_RUN_MARGIN`), so a barn
   * fitted into a corner at the minimum run never pushes its rail into the adjoining wall.
   */
  overshoot: SLIDE_RUN_MARGIN,
  /** The two wall standoffs: square section (m) and distance from each bar end (m). */
  standoffSize: 0.03,
  standoffInset: 0.1,
  /** The end stops: width along the bar, height and depth (m); they reach below the bar by `endStopDrop`. */
  endStopWidth: 0.015,
  endStopHeight: 0.03,
  endStopDrop: 0.012,
  /** Black steel. */
  color: '#1a1a1c',
  roughness: 0.45,
} as const;

/**
 * How far (m, toward the stack side) the open leaf moves from its shut place (spec section 2.1 and 9.9):
 * SURFACE `(W + C) / 2` (the leaf clears the hole and stands beside it), POCKET `W - POCKET_PULL_KEEP` (its pull edge stays), IN_FRAME `W / 2`;
 * W = the outer width, C = the hole (the spec's clear width for SURFACE).
 */
export function slideTravel(mode: SlideMode, outerWidth: number, holeWidth: number): number {
  if (mode === 'SURFACE') return (outerWidth + holeWidth) / 2;
  if (mode === 'POCKET') return Math.max(0, outerWidth - POCKET_PULL_KEEP);
  return outerWidth / 2;
}

/** The bar's x range (model space, stack-left): `-(C/2 + W + overshoot)` to `+(W/2 + overshoot)` (spec section 9.1, overshoot = `SLIDE_RUN_MARGIN`). */
export function barnRailSpan(holeWidth: number, outerWidth: number): { minX: number; maxX: number } {
  return {
    minX: -(holeWidth / 2 + outerWidth + SLIDING_TRACK.overshoot),
    maxX: outerWidth / 2 + SLIDING_TRACK.overshoot,
  };
}

/** The bar's top (m above the sill): the leaf's top plus `SURFACE_RAIL_TOP`. */
export function barnRailTop(outerHeight: number): number {
  return outerHeight + SLIDING_TRACK.barThickness;
}

export interface RailBox {
  name: 'rail-bar' | 'rail-standoff' | 'rail-stop';
  center: [number, number, number];
  size: [number, number, number];
}

/**
 * The boxes of a barn rail in model space, stack-left: the bar (front face at the wall face + `slideDepth`), two standoffs from the wall face to
 * the bar's back and an end stop at each end. A `slideDepth` too small to leave room for a standoff drops them.
 */
export function barnRailBoxes(input: {
  holeWidth: number;
  outerWidth: number;
  outerHeight: number;
  slideDepth: number;
}): RailBox[] {
  const t = SLIDING_TRACK;
  const { minX, maxX } = barnRailSpan(input.holeWidth, input.outerWidth);
  const length = maxX - minX;
  const front = SURFACE_FACE_Z + input.slideDepth;
  const back = front - t.barDepth;
  const barY = input.outerHeight + t.barThickness / 2;
  const boxes: RailBox[] = [
    { name: 'rail-bar', center: [(minX + maxX) / 2, barY, (front + back) / 2], size: [length, t.barThickness, t.barDepth] },
  ];
  const standoffDepth = back - SURFACE_FACE_Z;
  if (standoffDepth > 1e-4) {
    const inset = Math.min(t.standoffInset, length / 4);
    for (const x of [minX + inset, maxX - inset])
      boxes.push({
        name: 'rail-standoff',
        center: [x, barY, SURFACE_FACE_Z + standoffDepth / 2],
        size: [t.standoffSize, t.standoffSize, standoffDepth],
      });
  }
  // An end stop reaches `endStopDrop` below the bar's underside (the leaf's top) and `endStopHeight` in all.
  const stopY = input.outerHeight - t.endStopDrop + t.endStopHeight / 2;
  for (const x of [minX + t.endStopWidth / 2, maxX - t.endStopWidth / 2])
    boxes.push({
      name: 'rail-stop',
      center: [x, stopY, (front + back) / 2],
      size: [t.endStopWidth, t.endStopHeight, t.barDepth],
    });
  return boxes;
}

/**
 * The glazed share (0..1) of an OPEN sliding door that keeps a fixed pane (a sürme), for the daylight scale. The moving pane slides over the fixed one
 * and leaves a clear strip `travel` wide: that strip lets the full light through, the rest keeps its shut glazed share. So
 * `open = shut * (1 - cleared) + cleared` with `cleared = travel / width` clamped to 0..1, and opening never lowers the fill (`open >= shut`).
 */
export function openGlazedShare(shutShare: number, travel: number, openingWidth: number): number {
  const shut = Math.min(1, Math.max(0, shutShare));
  const cleared = openingWidth > 0 ? Math.min(1, Math.max(0, travel / openingWidth)) : 0;
  return shut * (1 - cleared) + cleared;
}
