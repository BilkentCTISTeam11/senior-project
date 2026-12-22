import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import type { ProductDims } from '../../validation';
import type { LayoutContext, LayoutInput } from '../types';
import { createRuleCaches, type RuleContext } from './types';

/** Test and sweep helpers for the serving-path rule: a rectangular room, a handful of products, plain-object inputs. Not production code. */
const dims = (productId: string, categorySlug: string, width: number, depth: number, height: number) =>
  ({ productId, categorySlug, width, depth, height, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] });
export const PRODUCTS = new Map<string, ProductDims>([
  ['table', dims('table', 'yemek-masasi', 1.6, 0.9, 0.75)], ['chair', dims('chair', 'sandalye', 0.45, 0.5, 0.9)],
  ['cab', dims('cab', 'mutfak-dolabi', 0.6, 0.6, 0.9)], ['fridge', dims('fridge', 'buzdolabi', 0.7, 0.7, 1.8)],
  ['sofa', dims('sofa', 'kanepe', 2.0, 0.95, 0.85)], ['coffee', dims('coffee', 'sehpa', 1.0, 0.5, 0.4)],
  ['unit', dims('unit', 'tv-unitesi', 1.4, 0.42, 0.5)], ['rug', dims('rug', 'hali', 2.0, 1.4, 0.01)],
  ['desk', dims('desk', 'calisma-masasi', 1.2, 0.6, 0.75)], ['bed', dims('bed', 'yatak', 1.6, 2.0, 0.5)],
] as unknown as [string, ProductDims][]);

export const item = (id: string, productId: string, x: number, z: number, rotationY = 0, over: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'AI', ...over }) as unknown as PlacedItem;

export const rectangle = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
export const door = (id: string, wallIndex: number, offset: number, width = 0.9) =>
  ({ id, type: 'DOOR', wallIndex, offset, width, height: 2.05, sillHeight: 0, swing: 'NONE' });

export interface KitOptions { polygon?: Vec2[]; openings?: unknown[]; capturedObjects?: unknown[]; context?: LayoutContext }

export function inputOf(items: PlacedItem[], opts: KitOptions = {}): LayoutInput {
  return {
    room: { floorPolygon: opts.polygon ?? rectangle(3.6, 4.2), openings: opts.openings ?? [], capturedObjects: opts.capturedObjects ?? [], structures: [] },
    scene: { items, capturedEdits: [] }, products: PRODUCTS, fixtures: new Map(), requests: [], relations: [],
    ...(opts.context ? { context: opts.context } : {}),
  } as unknown as LayoutInput;
}

export const ctxOf = (items: PlacedItem[], opts: KitOptions = {}): RuleContext => ({ input: inputOf(items, opts), items, caches: createRuleCaches() });

/** Table (1.6 x 0.9) at (x, z), long side along the room's z axis (rotationY = PI/2), with chairs 6 cm off the long edges. */
export function diningSet(x: number, z: number, perSide = 2, ends: 0 | 1 | 2 = 0, theta = Math.PI / 2): PlacedItem[] {
  const out = [item('table', 'table', x, z, theta)];
  const toWorld = (u: number, v: number): Vec2 => [x + u * Math.cos(theta) + v * Math.sin(theta), z - u * Math.sin(theta) + v * Math.cos(theta)];
  const reach = 0.06 + 0.25, a = 0.8, b = 0.45;
  let k = 0;
  const put = (u: number, v: number, turn: number) => { const p = toWorld(u, v); out.push(item(`chair${k++}`, 'chair', p[0], p[1], theta + turn)); };
  const spacing = Math.max(1.6 / perSide, 0.53);
  for (let i = 0; i < perSide; i++) put((i - (perSide - 1) / 2) * spacing, -(b + reach), 0);
  for (let i = 0; i < perSide; i++) put((i - (perSide - 1) / 2) * spacing, b + reach, Math.PI);
  if (ends >= 1) put(-(a + reach), 0, Math.PI / 2);
  if (ends === 2) put(a + reach, 0, -Math.PI / 2);
  return out;
}
