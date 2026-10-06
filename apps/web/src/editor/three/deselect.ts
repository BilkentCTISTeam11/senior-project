/**
 * When a click outside every item clears the selection (ClickUp "Ürün dışında herhangi bir yere
 * tıklayınca seçim kalksın"). Pure, so the rule is unit-tested once and shared by the floor meshes
 * and the canvas-level onPointerMissed.
 */
import { type CameraMode } from '../editor.store';

/**
 * How far (px) the pointer may travel between press and release and still be a click rather than
 * an orbit/pan drag. Matches R3F's own threshold for onPointerMissed, so a click on the floor and a
 * click on a wall / the background agree.
 */
export const CLICK_SLOP_PX = 2;

export interface DeselectClick {
  button: number;
  altKey: boolean;
  /** Pointer travel since the press, in px (R3F's `event.delta`); omit when R3F already filtered drags. */
  delta?: number;
}

export interface DeselectContext {
  wallPick: boolean;
  cameraMode: CameraMode;
}

export function clickClearsSelection(click: DeselectClick, ctx: DeselectContext): boolean {
  if (ctx.wallPick || ctx.cameraMode === 'WALKTHROUGH') return false;
  if (click.button !== 0 || click.altKey) return false;
  return click.delta === undefined || click.delta <= CLICK_SLOP_PX;
}
