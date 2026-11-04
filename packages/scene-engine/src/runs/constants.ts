/**
 * CV3-03 §5.7 — run engine constants (metres unless noted). `RUN_MAX_M` lives in the scene schema (it bounds `inset`
 * and `runOffset`) and is re-exported here.
 */
import { FRONT_GAP, FRONT_T, HANDLE_OVERHANG_MAX } from '../carcass/constants';

export { RUN_MAX_M } from '@keyif/scene-schema';

/** Interval tolerance: overlaps, overflows and gaps below this are ignored. */
export const RUN_EPS = 0.001;
/** A corner is `ok` (L, blind and plain corners) within this many degrees of 90°. */
export const CORNER_ANGLE_TOL = 5;
/** A corner offset more than this above its minimum is a `CORNER_GAP`. */
export const CORNER_GAP_TOL = 0.003;
/** Two unlinked runs of one kind with a member within this distance of a shared vertex form an implicit corner. */
export const IMPLICIT_CORNER_REACH = 1.5;
/** Snap distance of the along-run editing operations. */
export const RUN_SNAP = 0.05;
/** A gap in this range is a filler; above it a module, below it a shift. */
export const FILLER_RANGE: readonly [number, number] = [0.03, 0.15];
/**
 * m11: the clearance a blind corner door needs beyond the joiner's front plane (its envelope already includes the
 * fronts): the joiner's handle tips plus the blind door's own leaf opened 90° on a corner-side hinge.
 */
export const BLIND_PULL_MIN = HANDLE_OVERHANG_MAX + FRONT_T + FRONT_GAP;
/** A window over a base module needs its sill at least this far above the module top (the worktop and splash). */
export const WINDOW_WORKTOP_CLEARANCE = 0.02;
/** `suggestReattach`: the members' back faces must be within this distance of the candidate wall. */
export const REATTACH_BAND = 0.3;
/** `suggestReattach`: the candidate wall's normal must be within this many degrees of the members' facing. */
export const REATTACH_ANGLE_TOL = 5;
/** A pose that moves less than this is kept as cached (`applyRunPoses` identity). */
export const POSE_EPS = 1e-4;
/** Half-extent of the "infinite" planes the corner sweeps use. */
export const SWEEP_FAR = 100;
