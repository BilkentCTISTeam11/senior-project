/**
 * CV3-09m feedback 4 — where the camera looks while the wardrobe editor or one of its pickers is open: the whole run, or the selected
 * bölüm, from the front, inside the part of the canvas the sheets leave free. The pure half (`runFrameOf`, `visibleWindowOf`) is here; the
 * rig answers `frameCamera` (`kitchenCamera.visibleFramePose`) and `StorageEditor` asks (`useStorageFraming`).
 */
import type { PlacedItem } from '@keyif/scene-schema';
import type { FrameRequest } from './kitchenCamera';

type FrameItem = Pick<PlacedItem, 'position' | 'rotationY'> & { config?: { width: number; depth: number; height: number } | undefined };
export type VisibleWindow = NonNullable<FrameRequest['visible']>;

/**
 * The front view of `items` (a run's members, or one bölüm): the target is the centre of their front face at half the height, the normal the
 * front of the first one, `span` the width along that front and `height` the tallest. A corner run is held by its bounding box in that frame.
 */
export function runFrameOf(items: readonly FrameItem[]): Omit<FrameRequest, 'visible'> | null {
  const list = items.filter((i) => i.config);
  const first = list[0];
  if (!first) return null;
  const n: [number, number] = [Math.sin(first.rotationY), Math.cos(first.rotationY)];
  const right: [number, number] = [n[1], -n[0]];
  let r0 = Infinity;
  let r1 = -Infinity;
  let front = -Infinity;
  let height = 0;
  for (const item of list) {
    const { width, depth, height: h } = item.config!;
    const [sin, cos] = [Math.sin(item.rotationY), Math.cos(item.rotationY)];
    for (const lx of [-width / 2, width / 2])
      for (const lz of [-depth / 2, depth / 2]) {
        const x = item.position.x + lx * cos + lz * sin;
        const z = item.position.z - lx * sin + lz * cos;
        const along = x * right[0] + z * right[1];
        r0 = Math.min(r0, along);
        r1 = Math.max(r1, along);
        front = Math.max(front, x * n[0] + z * n[1]);
      }
    height = Math.max(height, h);
  }
  const rc = (r0 + r1) / 2;
  return { target: [right[0] * rc + n[0] * front, height / 2, right[1] * rc + n[1] * front], normal: n, span: r1 - r0, height };
}

const TOP_BAR_PX = 88;
const BOTTOM_ROW_PX = 84;
const SIDE_GAP_PX = 16;

/**
 * The free part of a canvas of `canvas` px for the sheets in `covers` (their rects, px in the same frame): on a desktop the sheet is a card on
 * the right, so the free part is to its left; on a phone it is the part above the highest sheet (at least 30 % of the height, the editor sheet being full height there). Below the top buttons, above the bottom row.
 */
export function visibleWindowOf(canvas: { width: number; height: number }, covers: readonly { left: number; top: number }[], phone: boolean): VisibleWindow {
  const w = Math.max(canvas.width, 1);
  const h = Math.max(canvas.height, 1);
  const top = Math.min(0.3, TOP_BAR_PX / h);
  if (!phone) {
    const left = covers.length ? Math.min(...covers.map((c) => c.left)) : w;
    return { left: 0, right: Math.min(1, Math.max(0.3, (left - SIDE_GAP_PX) / w)), top, bottom: Math.max(top + 0.3, 1 - BOTTOM_ROW_PX / h) };
  }
  const sheetTop = covers.length ? Math.min(...covers.map((c) => c.top)) : h;
  return { left: 0, right: 1, top, bottom: Math.max(top + 0.3, (sheetTop - 8) / h) };
}
