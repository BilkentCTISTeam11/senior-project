import { type RoomDocument, type RoomOpening, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';

/** Door leaf shapes (FR-DSN-07 spirit: a small curated set, no free-form geometry). */
export const DOOR_STYLES = ['FLAT', 'PANEL', 'GLAZED', 'DOUBLE'] as const;
export type DoorStyle = (typeof DOOR_STYLES)[number];
/** Window frame layouts. */
export const WINDOW_STYLES = ['SINGLE', 'DOUBLE', 'GRID', 'TRANSOM'] as const;
export type WindowStyle = (typeof WINDOW_STYLES)[number];

export interface OpeningColor {
  key: string;
  hex: string;
}
/** Frame / leaf colours shared by doors and windows. */
export const OPENING_COLORS: OpeningColor[] = [
  { key: 'white', hex: '#f4f1ec' },
  { key: 'cream', hex: '#e6dcc6' },
  { key: 'oak', hex: '#c69a5c' },
  { key: 'walnut', hex: '#6b4a33' },
  { key: 'anthracite', hex: '#3a3a3c' },
  { key: 'sage', hex: '#8a9a7b' },
  { key: 'navy', hex: '#2f3f5c' },
];

export const DEFAULT_DOOR_STYLE: DoorStyle = 'PANEL';
export const DEFAULT_WINDOW_STYLE: WindowStyle = 'DOUBLE';
export const DEFAULT_OPENING_COLOR = 'white';

/** Starting size for a newly added opening, before the user drags it into position. */
export const DEFAULT_DOOR_SIZE = { width: 0.9, height: 2.1, sillHeight: 0 };
export const DEFAULT_WINDOW_SIZE = { width: 1.2, height: 1.2, sillHeight: 0.9 };

export interface ResolvedOpeningFinish {
  style: DoorStyle | WindowStyle;
  colorKey: string;
  hex: string;
}

/** Style + colour for an opening, falling back to the defaults for its type. */
export function resolveOpeningFinish(
  scene: Pick<SceneDocument, 'openings'>,
  opening: Pick<RoomOpening, 'id' | 'type'>,
): ResolvedOpeningFinish {
  // Scenes saved before this field existed arrive without it until they are re-parsed.
  const finish = (scene.openings ?? []).find((o) => o.openingId === opening.id);
  const fallback = opening.type === 'DOOR' ? DEFAULT_DOOR_STYLE : DEFAULT_WINDOW_STYLE;
  const allowed: readonly string[] = opening.type === 'DOOR' ? DOOR_STYLES : WINDOW_STYLES;
  const style = (finish?.style && allowed.includes(finish.style) ? finish.style : fallback) as
    DoorStyle | WindowStyle;
  const colorKey =
    OPENING_COLORS.find((c) => c.key === finish?.color)?.key ?? DEFAULT_OPENING_COLOR;
  const hex = OPENING_COLORS.find((c) => c.key === colorKey)!.hex;
  return { style, colorKey, hex };
}

/**
 * Task 50-A: the door/window product fitted into an opening, when it is still a usable product of
 * the opening's own type, with its model URL. Otherwise null, and the opening keeps its procedural
 * style and colour. A delisted product falls back the same way, so the room never shows a hole.
 */
export function resolveOpeningProduct(
  scene: Pick<SceneDocument, 'openings'>,
  opening: Pick<RoomOpening, 'id' | 'type'>,
  products: Record<string, EditorProduct>,
): { product: EditorProduct; glbUrl: string | null; variantId: string | null } | null {
  const finish = (scene.openings ?? []).find((o) => o.openingId === opening.id);
  const product = finish?.productId ? products[finish.productId] : undefined;
  if (!product?.available || product.opening?.openingType !== opening.type) return null;
  return { product, glbUrl: product.asset?.glbUrl ?? null, variantId: finish?.variantId ?? null };
}

/**
 * CV2-16g1b-0, CV2-16g1b-1a-ii: true when the product fitted into a door (an outer wall's or, from 1a-ii, an interior wall's, there only with a
 * `slideMode`) slides and has a clearance zone (`slideDepth` > 0). Such a door has no swing arc (INWARD_LEFT/RIGHT only say which side the panel stacks to), so the 3D
 * overlay and the plan skip it, as `validateScene` skips its DOOR_SWING block (`slidingDoorIds`).
 */
export function isSlidingDoor(
  scene: Pick<SceneDocument, 'openings'>,
  opening: Pick<RoomOpening, 'id' | 'type'> & { structureId?: string },
  products: Record<string, EditorProduct>,
): boolean {
  if (opening.type !== 'DOOR') return false;
  const spec = resolveOpeningProduct(scene, opening, products)?.product.opening;
  // An interior-wall door drops its arc only with a slide mode; a NULL-mode sliding product keeps the legacy arc there (as `slidingDoorSpecs`).
  return spec?.operation === 'SLIDING' && (spec.slideDepth ?? 0) > 0 && (opening.structureId === undefined || !!spec.slideMode);
}

/**
 * Task 57: openings (outer and interior-wall) that draw a fitted door/window product's model, so the
 * render's daylight (`windowFillFacts`; S1-03a retired the live sun stand-in and window fill) follows the product, not the
 * procedural style. The opening being placed (`draftId`) draws its procedural preview, so it is left
 * out. Callers further keep only the ids whose model has loaded (`useOpeningGlass`): until then, or if
 * it fails, the procedural fallback is on screen and its finish style decides both.
 */
export function fittedOpeningIds(
  room: Pick<RoomDocument, 'openings' | 'structureOpenings'>,
  scene: Pick<SceneDocument, 'openings'>,
  products: Record<string, EditorProduct>,
  draftId: string | null,
): Set<string> {
  const ids = new Set<string>();
  for (const opening of [...room.openings, ...(room.structureOpenings ?? [])])
    if (opening.id !== draftId && resolveOpeningProduct(scene, opening, products)?.glbUrl) ids.add(opening.id);
  return ids;
}

/** Slightly darker shade of a hex colour (for recessed panels / frame edges). */
export function shade(hex: string, factor: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * factor)))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(n >> 16)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}
