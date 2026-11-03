/**
 * CV2-15 Part B: product viewers (product page modal, /embed/product) open on the 1024 derivative and only fetch the
 * 2048 primary on a close-up (desktop) or the HD button. Pure helpers so the tier and trigger maths are unit-tested.
 */

export interface TierAsset {
  glbUrl: string | null;
  mobileGlbUrl?: string | null;
}

export interface ViewerTierUrls {
  /** The model shown first: the 1024 derivative when there is one. */
  initial: string | null;
  /** The 2048 primary loaded on demand; null when embedded or when there is nothing better to load. */
  upgrade: string | null;
}

export function viewerTierUrls(
  asset: TierAsset | null | undefined,
  { embedded }: { embedded: boolean },
): ViewerTierUrls {
  const mobile = asset?.mobileGlbUrl || null;
  const primary = asset?.glbUrl || null;
  return {
    initial: mobile || primary || null,
    upgrade: !embedded && mobile && primary && primary !== mobile ? primary : null,
  };
}

/** Upgrade once the camera is closer than this fraction of the settled fitted distance. */
export const UPGRADE_K = 0.6;
/** ...but never require zooming past 1.2 × the controls' minimum distance, so the threshold is always reachable. */
export const MIN_DISTANCE_FACTOR = 1.2;

export function upgradeThreshold(
  fitted: number,
  minDistance: number,
  k: number = UPGRADE_K,
): number {
  return Math.max(k * fitted, MIN_DISTANCE_FACTOR * minDistance);
}

/** Strictly closer than the threshold upgrades; exactly at it does not. */
export function shouldUpgrade(distance: number, threshold: number): boolean {
  return distance < threshold;
}

/**
 * Camera-to-target distance drei `Bounds` fits a box of `size` to (mirrors `getSize()` in drei 10.7, perspective
 * camera, including its `atan`): the larger of the height- and width-limited distances, times the margin.
 */
export function boundsFitDistance(
  size: readonly [number, number, number],
  fovDeg: number,
  aspect: number,
  margin: number,
): number {
  const maxSize = Math.max(size[0], size[1], size[2]);
  const fitHeight = maxSize / (2 * Math.atan((Math.PI * fovDeg) / 360));
  const fitWidth = fitHeight / aspect;
  return margin * Math.max(fitHeight, fitWidth);
}

/** A refit has to be at least this old before its distance counts as settled (Bounds animates for 0.3 s). */
export const SETTLE_DELAY_S = 0.35;
/** ...and the distance must have moved less than this fraction since the previous frame. */
export const SETTLE_EPSILON = 0.001;

/** Mutable per-viewer measurement of the settled fitted distance (updated in place every frame). */
export interface FitMeasure {
  /** Time (s) of the last fit/refit; null until the first one. */
  since: number | null;
  prev: number | null;
  fitted: number | null;
}

export function createFitMeasure(): FitMeasure {
  return { since: null, prev: null, fitted: null };
}

/** Starts a new measurement after the initial fit (first ready frame) or a resize refit. */
export function restartFitMeasure(m: FitMeasure, now: number): void {
  m.since = now;
  m.prev = null;
  m.fitted = null;
}

/** Feeds one frame; latches `fitted` on the first settled frame ≥ SETTLE_DELAY_S after the fit. */
export function stepFitMeasure(m: FitMeasure, now: number, distance: number): void {
  if (m.since === null || m.fitted !== null) return;
  const prev = m.prev;
  m.prev = distance;
  if (now - m.since < SETTLE_DELAY_S || prev === null || !(prev > 0)) return;
  if (Math.abs(distance - prev) / prev < SETTLE_EPSILON) m.fitted = distance;
}

/**
 * CV2-15c: the HD preference. 'auto' follows the desktop close-up; once the user presses the HD toggle their choice
 * ('user-on' / 'user-off') wins and zooming never changes it again.
 */
export type HdMode = 'auto' | 'user-on' | 'user-off';

export interface HdState {
  mode: HdMode;
  /** A close-up was seen while in 'auto'. */
  closeUp: boolean;
}

export type HdEvent = 'closeUp' | 'toggle';

export const INITIAL_HD_STATE: HdState = { mode: 'auto', closeUp: false };

export function wantsHd(state: HdState): boolean {
  return state.mode === 'user-on' || (state.mode === 'auto' && state.closeUp);
}

/** The close-up trigger only acts until the user has pressed the toggle. */
export function autoUpgradeArmed(state: HdState): boolean {
  return state.mode === 'auto';
}

export function hdReducer(state: HdState, event: HdEvent): HdState {
  if (event === 'closeUp') {
    return state.mode === 'auto' && !state.closeUp ? { ...state, closeUp: true } : state;
  }
  return { ...state, mode: wantsHd(state) ? 'user-off' : 'user-on' };
}
