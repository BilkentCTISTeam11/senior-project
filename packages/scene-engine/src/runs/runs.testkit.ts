/** Test-only fixtures for the CV3-03 run engine: rooms with wall ids, a synthetic template catalogue, members, runs. */
import {
  CONFIG_MODULE_ANCHOR,
  emptyScene,
  type ConfigModuleType,
  type KitchenRun,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { CARCASS_DEFAULTS } from '../carcass/constants';
import type { TemplateCatalog, TemplateCatalogEntry } from '../templateCatalog';
import type { ProductDims } from '../validation';
import { resolveWall } from '../wallIds';

export function roomOf(polygon: Vec2[], extra: Partial<RoomDocument> = {}): RoomDocument {
  return {
    schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', floorPolygon: polygon, ceilingHeight: 2.7,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    walls: polygon.map((_, i) => ({ id: `w${i}` })),
    ...extra,
  };
}

export const rectRoom = (width = 4, depth = 3, extra: Partial<RoomDocument> = {}) =>
  roomOf([[0, 0], [width, 0], [width, depth], [0, depth]], extra);

/**
 * A room whose vertex 1 has interior angle `deg`: wall 0 (P) arrives at the origin from `(4cos θ, 4sin θ)`, wall 1 (Q)
 * leaves it along +x.
 */
export function cornerRoom(deg: number): RoomDocument {
  const t = (deg * Math.PI) / 180;
  return roomOf([[4 * Math.cos(t), 4 * Math.sin(t)], [0, 0], [4, 0], [4, 4]]);
}

/** Product ids → module types of the synthetic line `line` (and `other` for one product of a second line). */
export const MODULES: Record<string, ConfigModuleType> = {
  base: 'BASE', sink: 'BASE_SINK', drawer: 'BASE_DRAWER', cornerL: 'BASE_CORNER_L', blind: 'BASE_CORNER_BLIND',
  wall: 'WALL', wallCorner: 'WALL_CORNER', tall: 'TALL', filler: 'FILLER', endPanel: 'END_PANEL', other: 'BASE',
};

export function templates(extra: Partial<TemplateCatalogEntry> = {}): TemplateCatalog {
  return new Map(
    Object.entries(MODULES).map(([id, moduleType]) => [id, {
      lineId: id === 'other' ? 'line-2' : 'line', lineStatus: 'ACTIVE', moduleType, currentRev: 1, available: true,
      revisions: new Map(), lineOptions: { frontFinish: [{ id: 'oak', labelTr: 'Meşe', labelEn: 'Oak' }], handle: [], carcass: [], worktop: [] },
      lineCarcass: { ...CARCASS_DEFAULTS }, lineCarcassKnown: true, ...extra,
    } satisfies TemplateCatalogEntry]),
  );
}

export const dims: ReadonlyMap<string, ProductDims> = new Map([
  ...Object.entries(MODULES).map(([id, moduleType]) => [id, {
    productId: id, width: 0.6, depth: 0.6, height: 0.86, anchorType: CONFIG_MODULE_ANCHOR[moduleType],
  }] as const),
  ['unknown', { productId: 'unknown', width: 0.6, depth: 0.6, height: 0.86, anchorType: 'FLOOR' }],
  ['oven', { productId: 'oven', width: 0.6, depth: 0.55, height: 0.6, anchorType: 'FLOOR' }],
  ['shelf', { productId: 'shelf', width: 0.8, depth: 0.25, height: 0.3, anchorType: 'WALL' }],
  ['vase', { productId: 'vase', width: 0.1, depth: 0.1, height: 0.3, anchorType: 'SURFACE' }],
  ['sofa', { productId: 'sofa', width: 2, depth: 0.9, height: 0.8, anchorType: 'FLOOR' }],
]);

const SIZES: Partial<Record<ConfigModuleType, { width: number; height: number; depth: number }>> = {
  WALL: { width: 0.6, height: 0.72, depth: 0.35 },
  WALL_CORNER: { width: 0.65, height: 0.72, depth: 0.65 },
  TALL: { width: 0.6, height: 2.1, depth: 0.6 },
  BASE_CORNER_L: { width: 0.9, height: 0.86, depth: 0.9 },
  BASE_CORNER_BLIND: { width: 1.0, height: 0.86, depth: 0.6 },
};

/** A run member: product `productId`, at `runOffset`, with the default size of its module type unless overridden. */
export function member(
  id: string,
  runId: string,
  runOffset: number | undefined,
  productId = 'base',
  extra: Partial<PlacedItem> & { size?: Partial<{ width: number; height: number; depth: number }>; options?: Record<string, string | number | boolean> } = {},
): PlacedItem {
  const { size, options, ...rest } = extra;
  const moduleType = MODULES[productId] ?? 'BASE';
  const base = SIZES[moduleType] ?? { width: 0.6, height: 0.86, depth: 0.6 };
  return {
    id, productId, variantId: null, assetVersion: 1, position: { x: 0, y: 0, z: 0 }, rotationY: 0,
    anchor: CONFIG_MODULE_ANCHOR[moduleType], origin: 'MANUAL', runId,
    ...(runOffset !== undefined ? { runOffset } : {}),
    config: { templateRev: 1, ...base, ...size, options: options ?? {} },
    ...rest,
  };
}

export function item(id: string, productId: string, extra: Partial<PlacedItem> = {}): PlacedItem {
  return {
    id, productId, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0,
    anchor: dims.get(productId)?.anchorType ?? 'FLOOR', origin: 'MANUAL', ...extra,
  };
}

export function run(id: string, wallId: string, extra: Partial<KitchenRun> = {}): KitchenRun {
  return { id, kind: 'BASE', wall: { wallId }, fixedEnd: 'START', inset: 0, ...extra };
}

export function sceneOf(items: PlacedItem[], kitchenRuns: KitchenRun[]): SceneDocument {
  return { ...emptyScene('room'), items, kitchenRuns };
}

/** The rotation a member on a wall with inward normal `n` has (I5). */
export const facing = (n: Vec2) => Math.atan2(n[0], n[1]) + 0;

/** Deterministic PRNG for the property tests. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The scene as a previous normalisation left it: every member faces its run's wall (I5 rotation), so the `face-swapped`
 * check sees the cached facing a real stored scene has. Positions are left as they are.
 */
export function faced(room: RoomDocument, scene: SceneDocument): SceneDocument {
  const normals = new Map<string, Vec2>();
  for (const r of scene.kitchenRuns ?? []) {
    const wall = resolveWall(room, r.wall);
    if (wall) normals.set(r.id, wall.segment.inwardNormal);
  }
  return {
    ...scene,
    items: scene.items.map((i) => (i.runId !== undefined && normals.has(i.runId) ? { ...i, rotationY: facing(normals.get(i.runId)!) } : i)),
  };
}
