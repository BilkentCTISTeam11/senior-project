/**
 * AI-33 Phase 2, agent C: small fixture kit for bind / graph / adapter tests (not a test file itself). Conventions as in
 * functionalQuality.test.ts: an item faces (sin r, cos r); wall 0 is north (z = 0); rooms are 6 x 5 m unless a test says otherwise.
 */
import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import type { LayoutRelation } from '../relations';
import type { ProductDims } from '../../validation';
import { buildRelationGraph } from './graph';
import type { BuildRelationGraphArgs, GraphEntity, GraphIntent, GraphOptions, RelationGraph } from './types';

export const PI = Math.PI;
export const dims = (productId: string, width: number, depth: number, height: number, categorySlug: string,
  anchorType: ProductDims['anchorType'] = 'FLOOR', extra: Partial<ProductDims> = {}): ProductDims =>
  ({ productId, width, depth, height, anchorType, allowedAnchors: [anchorType], categorySlug, ...extra });

export const PRODUCTS = new Map<string, ProductDims>([
  ['sofa', dims('sofa', 2.0, 0.9, 0.85, 'kanepe')], ['armchair', dims('armchair', 0.8, 0.8, 0.8, 'koltuk')],
  ['berjer', dims('berjer', 0.86, 0.98, 1.0, 'berjer')], ['coffee', dims('coffee', 1.0, 0.6, 0.4, 'sehpa')],
  ['side', dims('side', 0.45, 0.45, 0.55, 'yan-sehpa')], ['lamp', dims('lamp', 0.52, 0.52, 1.72, 'lambader')],
  ['unit', dims('unit', 1.6, 0.4, 0.5, 'tv-unitesi', 'FLOOR', { carriesItems: true })], ['tv', dims('tv', 1.2, 0.08, 0.7, 'televizyon', 'SURFACE')],
  ['table', dims('table', 1.6, 0.9, 0.75, 'yemek-masasi')], ['bigTable', dims('bigTable', 1.8, 0.9, 0.75, 'yemek-masasi')],
  ['chair', dims('chair', 0.45, 0.5, 0.9, 'sandalye')], ['desk', dims('desk', 1.4, 0.7, 0.75, 'calisma-masasi')],
  ['deskChair', dims('deskChair', 0.6, 0.6, 0.95, 'calisma-koltugu')], ['shelf', dims('shelf', 0.92, 0.32, 1.85, 'kitaplik')],
  ['bed', dims('bed', 1.72, 2.14, 1.05, 'yatak')], ['ns', dims('ns', 0.48, 0.4, 0.55, 'komodin')],
  ['wardrobe', dims('wardrobe', 2.2, 0.62, 2.18, 'gardirop')], ['rug', dims('rug', 2.4, 1.7, 0.01, 'hali')],
  ['kids', dims('kids', 0.6, 0.6, 0.6, 'cocuk-mobilyasi')], ['unknownTall', dims('unknownTall', 0.8, 0.3, 1.6, 'bilinmeyen-urun')],
  ['unknownFlat', dims('unknownFlat', 1.0, 1.0, 0.02, 'bilinmeyen-urun-2')],
]);

export const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1, ...extra });
export const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('00000000-0000-4000-8000-000000000001'), items });
export const entityOf = (i: PlacedItem): GraphEntity => ({
  id: i.id, productId: i.productId, anchor: i.anchor, ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}) });

export const fullIntent = (ids: Iterable<string>, o: Partial<GraphIntent> = {}): GraphIntent =>
  ({ mode: 'full', scopeIds: new Set(ids), lockedIds: new Set(), ...o });

/** Builds a graph from placed items: baseline = the items themselves (unless `noBaseline`), entities = the items. */
export function build(items: PlacedItem[], o: { relations?: LayoutRelation[]; intent?: Partial<GraphIntent>; options?: Partial<GraphOptions>;
  noBaseline?: boolean; products?: ReadonlyMap<string, ProductDims> } = {}): RelationGraph {
  return buildRelationGraph(argsOf(items, o));
}
export function argsOf(items: PlacedItem[], o: { relations?: LayoutRelation[]; intent?: Partial<GraphIntent>; options?: Partial<GraphOptions>;
  noBaseline?: boolean; products?: ReadonlyMap<string, ProductDims> } = {}): BuildRelationGraphArgs {
  return {
    entities: items.map(entityOf), products: o.products ?? PRODUCTS, baseline: scene(o.noBaseline ? [] : items),
    relations: o.relations ?? [], intent: fullIntent(items.map((i) => i.id), o.intent), ...(o.options ? { options: o.options } : {}),
  };
}

/** Living fixture: sofa at (3, 4.4) facing north, TV unit at z 0.4 facing south with a TV on it, coffee at (3, 3.2). */
export const living = (o: { sofaRot?: number; coffee?: boolean } = {}): PlacedItem[] => [
  item('sofa', 'sofa', 3, 4.4, o.sofaRot ?? PI),
  item('unit', 'unit', 3, 0.4, 0),
  item('tv', 'tv', 3, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.4 } }),
  ...(o.coffee === false ? [] : [item('coffee', 'coffee', 3, 3.2)]),
];

/** A 1.6 x 0.9 table at (x, z) (long side along x) with `n` chairs (2 per long side, then ends). */
export const diningAt = (prefix: string, x: number, z: number, n = 4, productId = 'table'): PlacedItem[] => {
  const spots: [number, number, number][] = [[-0.4, -0.7, 0], [0.4, -0.7, 0], [-0.4, 0.7, PI], [0.4, 0.7, PI], [-1.05, 0, PI / 2], [1.05, 0, -PI / 2]];
  return [item(`${prefix}table`, productId, x, z), ...spots.slice(0, n).map(([dx, dz, r], i) => item(`${prefix}chair${i + 1}`, 'chair', x + dx, z + dz, r))];
};

export const groupOf = (g: RelationGraph, nodeId: string) => g.groups.find((x) => x.anchorIds.includes(nodeId) || x.members.some((m) => m.nodeId === nodeId));
export const roleOf = (g: RelationGraph, nodeId: string) => g.roles.find((r) => r.nodeId === nodeId);
export const edgesOf = (g: RelationGraph, templateId: string) => g.edges.filter((e) => e.templateId === templateId);
