import { effectiveProduct, geometricSize } from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { computeReplacement, newIssuesWhere, validateEditorScene, type EditorState } from './editor.store';

/** Same gate the confirmed replacement applies: a placeable single object with a validated 3D model and a real size. */
export const isReplaceableProduct = (product: EditorProduct | undefined): product is EditorProduct =>
  Boolean(product && product.kind === 'OBJECT' && !product.isBundle && product.currentValidatedAsset?.glbUrl
    && [product.width, product.depth, product.height].every((n) => Number.isFinite(n) && n > 0));

/** What the new product does at the current item's pose, from the live scene. `reason` is an editor i18n key (the replace's own refusal). */
export type ReplaceFit =
  | { kind: 'fits'; widthDeltaCm: number }
  | { kind: 'walkway' }
  | { kind: 'collides' }
  | { kind: 'outside' }
  | { kind: 'refused'; reason: string };

const WALKWAY = new Set(['WALKWAY_CLEARANCE', 'DOOR_CLEARANCE', 'DOOR_SWING', 'DOOR_SLIDE_CLEARANCE']);
const COLLIDES = new Set(['ITEM_OVERLAP', 'CAPTURED_OVERLAP', 'STRUCTURE_COLLISION', 'OPENING_FRAME_COLLISION']);
const OUTSIDE = new Set(['ROOM_BOUNDARY', 'VERTICAL_BOUNDARY', 'WALL_PENETRATION', 'TOO_TALL_FOR_ROOM', 'CEILING_ITEM_LOW', 'WALL_TOO_SHORT']);

type LiveScene = Pick<EditorState, 'room' | 'scene' | 'products' | 'validation' | 'validationBaseline' | 'surfaceValidationBaseline' | 'customFurnitureBaseline'>;

/**
 * The replace card's fit verdict. No new geometry rule: the item is swapped with the editor's own `computeReplacement` (the pure core
 * `replaceItem` applies), and the result is judged by the editor validation, counting only issues the swap newly causes for that item
 * (the same comparison the family swap uses). Null when the item or room is missing.
 */
export function replaceFitFor(state: LiveScene, itemId: string, product: EditorProduct): ReplaceFit | null {
  const { room, scene, products } = state;
  const item = scene?.items.find((candidate) => candidate.id === itemId);
  if (!room || !scene || !item) return null;
  const swapped = computeReplacement(room, scene, products, itemId, product, state);
  if (!swapped.ok) return { kind: 'refused', reason: swapped.reason };
  const before = state.validation
    ?? validateEditorScene(room, scene, products, state.validationBaseline, state.surfaceValidationBaseline, state.customFurnitureBaseline);
  const after = validateEditorScene(room, swapped.value, { ...products, [product.id]: product }, state.validationBaseline, state.surfaceValidationBaseline, state.customFurnitureBaseline);
  const count = (matches: Parameters<typeof newIssuesWhere>[3]) => newIssuesWhere(before, after, itemId, matches);
  if (count((issue) => issue.severity === 'BLOCK' && OUTSIDE.has(issue.code)) > 0) return { kind: 'outside' };
  if (count((issue) => issue.severity === 'BLOCK' || COLLIDES.has(issue.code)) > 0) return { kind: 'collides' };
  if (count((issue) => WALKWAY.has(issue.code)) > 0) return { kind: 'walkway' };
  const current = effectiveProduct(item, products[item.productId]);
  const widthDeltaCm = current ? Math.round((geometricSize(product).width - geometricSize(current).width) * 100) : 0;
  return { kind: 'fits', widthDeltaCm };
}
