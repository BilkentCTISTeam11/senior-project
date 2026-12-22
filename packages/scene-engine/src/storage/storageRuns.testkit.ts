/**
 * Test-only (CV3-09d): a storage template catalogue (one line of kind `STORAGE`, on the Renoda line's carcass and finish
 * options), storage run members and a `partsOf`-style derivation, shared by the run, validation and plan tests. Not the seeded
 * storage line (09f): sizes and interiors are the test data of `storageLine.testkit`.
 */
import { ConfigRevisionPayloadV2Schema, ConfigRevisionPayloadV1Schema, type ConfigModuleType, type ConfigRevisionPayloadAny, type PlacedItem, type StorageInterior } from '@keyif/scene-schema';
import { loadRenodaLine } from '../carcass/lineData.testkit';
import type { TemplateCatalog, TemplateCatalogEntry } from '../templateCatalog';
import type { ProductDims } from '../validation';
import { CORNER_PRESET, SLIDING_PRESET, STORAGE_PRESETS } from './storageLine.testkit';

const LINE = loadRenodaLine();

type Zone = StorageInterior['bays'][number]['zones'][number];
const zone = (z: Zone): Zone => z;

const declared = (default_: StorageInterior, bays = { min: 1, max: 4 }, fronts: ('OPEN' | 'DOOR' | 'GLASS')[] = ['OPEN', 'DOOR', 'GLASS']) => ({
  bays, bayWidth: { min: 300, max: 1500 }, zonesMax: 4, zoneKinds: ['SHELVES', 'HANG', 'DRAWERS'] as ('SHELVES' | 'HANG' | 'DRAWERS')[], fronts, default: default_,
});

const frontOptions = { frontStyle: { values: ['flat', 'shaker', 'fluted', 'cane', 'arched'], default: 'flat' } };
const topBox = { topBox: { values: [0, 300, 400], default: 0 } };

interface StorageSpec { moduleType: ConfigModuleType; payload: ConfigRevisionPayloadAny }

const v2 = (params: { width: [number, number]; height: [number, number]; depth: [number, number] }, options: Record<string, unknown>, interior: ReturnType<typeof declared>) =>
  ConfigRevisionPayloadV2Schema.parse({
    params: {
      width: { min: params.width[0], max: params.width[1], step: 0.01 },
      height: { min: params.height[0], max: params.height[1], step: 0.01 },
      depth: { min: params.depth[0], max: params.depth[1], step: 0.01 },
    },
    options, finishKinds: ['frontFinish', 'carcass'], interior,
  });

const v1 = (params: { width: [number, number]; height: [number, number]; depth: [number, number] }) =>
  ConfigRevisionPayloadV1Schema.parse({
    params: {
      width: { min: params.width[0], max: params.width[1], step: 0.01 },
      height: { min: params.height[0], max: params.height[1], step: 0.01 },
      depth: { min: params.depth[0], max: params.depth[1], step: 0.01 },
    },
    options: {}, finishKinds: ['frontFinish', 'carcass'],
  });

/** Product id -> storage module type and revision. Widths follow the planner's rules (a hinged module up to 1.2 m, 2 bays above 0.6). */
export const STORAGE_SPECS: Record<string, StorageSpec> = {
  wardrobe: { moduleType: 'STORAGE', payload: v2({ width: [0.4, 1.2], height: [2.0, 2.6], depth: [0.5, 0.65] }, { ...frontOptions, ...topBox }, declared(STORAGE_PRESETS.wardrobe.interior)) },
  bookcase: { moduleType: 'STORAGE', payload: v2({ width: [0.4, 1.0], height: [0.8, 2.2], depth: [0.3, 0.4] }, { ...frontOptions, ...topBox }, declared(STORAGE_PRESETS.bookcase.interior)) },
  tv: { moduleType: 'STORAGE', payload: v2({ width: [0.8, 2.4], height: [0.4, 0.6], depth: [0.35, 0.45] }, { ...frontOptions }, declared(STORAGE_PRESETS.tv.interior)) },
  sliding: {
    moduleType: 'STORAGE_SLIDING',
    payload: v2({ width: [1.2, 3.6], height: [2.0, 2.8], depth: [0.6, 0.68] }, { ...frontOptions, ...topBox, panels: { values: [2, 3, 4], default: 3 }, panelMix: { values: ['same', 'alt-mirror', 'alt-glass'], default: 'same' } },
      declared(SLIDING_PRESET.interior as unknown as StorageInterior, { min: 1, max: 4 }, ['OPEN'])),
  },
  corner: {
    moduleType: 'STORAGE_CORNER',
    payload: v2({ width: [0.9, 1.2], height: [2.0, 2.6], depth: [0.9, 1.2] }, { ...frontOptions, ...topBox, legDepth: { values: [450, 580, 700], default: 580 } }, declared(CORNER_PRESET.door as unknown as StorageInterior, { min: 2, max: 2 }, ['OPEN', 'DOOR'])),
  },
  filler: { moduleType: 'STORAGE_FILLER', payload: v1({ width: [0.03, 0.15], height: [2.0, 2.6], depth: [0.5, 0.65] }) },
  endPanel: { moduleType: 'STORAGE_END_PANEL', payload: v1({ width: [0.018, 0.018], height: [0.4, 2.6], depth: [0.3, 0.65] }) },
};

export function storageCatalog(extra: Partial<TemplateCatalogEntry> = {}): TemplateCatalog {
  return new Map(
    Object.entries(STORAGE_SPECS).map(([id, spec]) => {
      const entry: TemplateCatalogEntry = {
        lineId: 'storage', lineKind: 'STORAGE', lineStatus: 'ACTIVE', moduleType: spec.moduleType, currentRev: 1, available: true,
        revisions: new Map([[1, spec.payload]]), lineOptions: LINE.options, lineCarcass: LINE.line, lineCarcassKnown: true, ...extra,
      };
      return [id, entry];
    }),
  );
}

export const STORAGE_CATALOG = storageCatalog();

/** Anchors only; members take their size from their config. */
export const storageDims: ReadonlyMap<string, ProductDims> = new Map(
  Object.keys(STORAGE_SPECS).map((id) => [id, { productId: id, width: 0.6, depth: 0.6, height: 2.4, anchorType: 'FLOOR' } as ProductDims]),
);

/** A storage run member of `productId` at `runOffset` with a size (default: the test preset of its kind). */
export function storageMember(
  id: string,
  runId: string,
  runOffset: number,
  productId = 'wardrobe',
  size: Partial<{ width: number; height: number; depth: number }> = {},
  extra: Partial<PlacedItem> & { options?: Record<string, string | number | boolean>; interior?: StorageInterior } = {},
): PlacedItem {
  const defaults: Record<string, { width: number; height: number; depth: number }> = {
    wardrobe: STORAGE_PRESETS.wardrobe.size, bookcase: STORAGE_PRESETS.bookcase.size, tv: STORAGE_PRESETS.tv.size, sliding: SLIDING_PRESET.size,
    corner: CORNER_PRESET.size, filler: { width: 0.05, height: 2.4, depth: 0.6 }, endPanel: { width: 0.018, height: 2.4, depth: 0.6 },
  };
  const { options, interior, ...rest } = extra;
  const own: Record<string, string | number | boolean> = productId === 'corner' ? { legDepth: 580 } : {};
  return {
    id, productId, variantId: null, assetVersion: 1, position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', runId, runOffset,
    config: { templateRev: 1, ...defaults[productId]!, ...size, options: { ...own, ...(options ?? {}) }, ...(interior ? { interior } : {}), },
    ...rest,
  };
}

export { zone };
