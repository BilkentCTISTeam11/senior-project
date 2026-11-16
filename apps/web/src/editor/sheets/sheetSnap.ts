import type { Sheet } from '../editor.store';
import type { VisibleWindow } from '../three/sunHandleFrame';

/**
 * Task 60-A: on a phone every editor panel is a bottom sheet with three heights. Pure helpers only: the store keeps the
 * current snap, `Sheet.tsx` renders it, `CameraRig` frames the lighting view into what it leaves visible.
 */
export type SheetSnap = 'small' | 'half' | 'full';
export const SNAP_ORDER: readonly SheetSnap[] = ['small', 'half', 'full'];

/** Handle (20) + 44 px header row + 16 px breathing room; the safe-area inset is added in CSS (N4). */
export const SMALL_SHEET_PX = 104;
/** A full sheet stops this far below the top so the save pill and the running total stay visible. */
export const FULL_SHEET_TOP_GAP_PX = 72;
/** The phone bottom row (camera menu, undo/redo: a 48 px FAB + its 12 px offset) lifted above a small sheet (B2). */
export const LIFTED_BOTTOM_ROW_PX = 60;
/** How far a release's velocity projects the sheet, in ms of travel. */
const FLING_MS = 150;
/** Release velocity is measured over the last this many ms before the finger lifts. */
export const VELOCITY_WINDOW_MS = 100;

/**
 * Velocity (px/ms, > 0 = moving down) of a drag released at `releaseT`, from the samples of the last
 * `VELOCITY_WINDOW_MS` (the release point included). A finger that paused before lifting leaves one sample in the
 * window: no fling.
 */
export function releaseVelocity(samples: readonly { y: number; t: number }[], releaseT: number): number {
  const recent = samples.filter((sample) => releaseT - sample.t <= VELOCITY_WINDOW_MS);
  if (recent.length < 2) return 0;
  const first = recent[0]!;
  const last = recent[recent.length - 1]!;
  return last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0;
}

/**
 * The share of the editor a panel's "half" stop covers. A review panel that points at objects in the 3D view (the scan review sheet,
 * M9-5) stays under half so the room stays visible above it; every other panel keeps half.
 */
export const SHEET_HALF_RATIO: Readonly<Partial<Record<NonNullable<Sheet>, number>>> = { match: 0.33 };
export const halfRatioOf = (sheet: Sheet): number => (sheet ? (SHEET_HALF_RATIO[sheet] ?? 0.5) : 0.5);
/**
 * The share of the editor a panel's "full" stop covers; none = the usual (all but `FULL_SHEET_TOP_GAP_PX`). The scan review sheet never goes
 * past 70 %: its point is the plan above it, so the view stays visible even when the list is dragged taller.
 */
export const SHEET_FULL_RATIO: Readonly<Partial<Record<NonNullable<Sheet>, number>>> = { match: 0.7 };
export const fullRatioOf = (sheet: Sheet): number | undefined => (sheet ? SHEET_FULL_RATIO[sheet] : undefined);

/** Snap heights in px for an editor of layout height `vh` (the editor root, not the visual viewport: B1). */
export function snapHeights(vh: number, halfRatio = 0.5, fullRatio?: number): Record<SheetSnap, number> {
  const height = Math.max(vh, 0);
  return {
    small: SMALL_SHEET_PX,
    half: Math.round(height * halfRatio),
    full: Math.max(SMALL_SHEET_PX, fullRatio === undefined ? height - FULL_SHEET_TOP_GAP_PX : Math.round(height * fullRatio)),
  };
}

/**
 * The snap a drag released at `heightPx` settles on. `velocityPxPerMs > 0` means the finger was moving down (the sheet
 * shrinking); the release point is projected along it so a fling carries past the nearest stop. `heights` overrides
 * the nominal heights (the sheet caps half/full at its natural height and measures its real small height).
 */
export function resolveSnap(
  heightPx: number,
  velocityPxPerMs: number,
  vh: number,
  heights: Record<SheetSnap, number> = snapHeights(vh),
): SheetSnap {
  const projected = heightPx - velocityPxPerMs * FLING_MS;
  let best: SheetSnap = 'small';
  let bestDistance = Infinity;
  for (const snap of SNAP_ORDER) {
    const distance = Math.abs(heights[snap] - projected);
    // Ties (half and full capped to the same natural height) go to the lower stop.
    if (distance < bestDistance) {
      best = snap;
      bestDistance = distance;
    }
  }
  return best;
}

/** Q5: the catalogue and the cost summary open full (a short one stops at its natural height); the rest half. */
export function defaultSnap(sheet: Sheet): SheetSnap {
  return sheet === 'catalog' || sheet === 'cost' ? 'full' : 'half';
}

/**
 * S1: the one rule for the snap every store action that writes `sheet` uses. A different panel, or a new catalogue
 * session, opens at its default; re-opening the panel that is already open keeps a half/full sheet where the user put
 * it, but lifts a collapsed one back to its default.
 */
export function nextSheetSnap({
  prevSheet,
  prevSnap,
  nextSheet,
  newSession = false,
}: {
  prevSheet: Sheet;
  prevSnap: SheetSnap;
  nextSheet: Sheet;
  newSession?: boolean;
}): SheetSnap {
  if (nextSheet === null) return prevSnap;
  if (prevSheet !== nextSheet || newSession) return defaultSnap(nextSheet);
  return prevSnap === 'small' ? defaultSnap(nextSheet) : prevSnap;
}

/**
 * 54-F / 60-C: the part of the viewport the open panel leaves visible, for the lighting frame. Desktop: the 420 px card
 * 108 px from the right edge. Phone: everything above the bottom sheet at `snap` (and, at small, above the bottom row
 * lifted over it); with no snap (no phone sheet), the old 78 % sheet assumption. Below the top bar on both.
 * The nominal snap heights are intended: the lighting panel is long, so its half/full are never capped at a natural
 * height, and small's measured header and safe area differ from the nominal 104 px by a few px only.
 */
export function lightingVisibleWindow(w: number, h: number, snap: SheetSnap | null, halfRatio = 0.5, fullRatio?: number): VisibleWindow {
  const width = Math.max(w, 1);
  const height = Math.max(h, 1);
  const top = Math.min(0.3, 90 / height);
  if (width >= 768) return { left: 0, right: Math.max(0.3, (width - 528) / width), top, bottom: 1 };
  const covered =
    snap === null ? 0 : snapHeights(height, halfRatio, fullRatio)[snap] + (snap === 'small' ? LIFTED_BOTTOM_ROW_PX : 0);
  const bottom = snap === null ? 0.22 : (height - covered) / height;
  return { left: 0, right: 1, top, bottom: Math.max(top + 0.1, bottom) };
}
