/**
 * MOD-1a test fixtures: modules with the MOD-00 §3.2 default connector table, the Bagley revision from the MOD-0 survey
 * footprints (`docs/tasks/catalog/MOD-0-survey.json`, Dove rows), and helpers that put a laid-out composition into a
 * scene. Test-only; not exported from the package.
 */
import {
  ModularSystemRevPayloadSchema,
  emptyScene,
  type Composition,
  type CompositionModule,
  type ModularConnector,
  type ModularModule,
  type ModularModuleType,
  type ModularSystemRevPayload,
  type PlacedItem,
  type SceneDocument,
} from '@keyif/scene-schema';
import {
  effectiveFinish,
  layoutComposition,
  modularCatalogOf,
  modularMappingKey,
  type ModularCatalog,
  type ModularMapping,
  type ModularSystemStatus,
} from './compositions';
import type { ProductDims } from './validation';

/** MOD-00 §3.2 default connectors (side connectors on the back edge). */
export function defaultConnectors(type: ModularModuleType, w: number, d: number, profile = 'seat'): ModularConnector[] {
  const left: ModularConnector = { key: 'l', x: -w / 2, z: -d / 2, side: 'LEFT', profile };
  const right: ModularConnector = { key: 'r', x: w / 2, z: -d / 2, side: 'RIGHT', profile };
  switch (type) {
    case 'ARM_LEFT': return [right];
    case 'ARM_RIGHT': return [left];
    case 'ARMLESS':
    case 'CHAISE': return [left, right];
    case 'CORNER': return [left, { key: 'f', x: w / 2, z: d / 2, side: 'FRONT', profile, mates: 'LEFT' }];
    case 'CORNER_SOFA_LEFT': return [{ key: 'f', x: w / 2, z: d / 2, side: 'FRONT', profile, mates: 'LEFT' }];
    case 'CORNER_SOFA_RIGHT': return [{ key: 'f', x: -w / 2, z: d / 2, side: 'FRONT', profile, mates: 'RIGHT' }];
    case 'OTTOMAN': return [];
  }
}

export const moduleDef = (key: string, moduleType: ModularModuleType, w: number, d: number, profile?: string): ModularModule => ({
  key, moduleType, labelTr: key, labelEn: key, footprint: { w, d }, connectors: defaultConnectors(moduleType, w, d, profile),
  ...(moduleType === 'OTTOMAN' ? { free: true as const } : {}),
});

export const revisionOf = (modules: ModularModule[], extra: Partial<ModularSystemRevPayload> = {}): ModularSystemRevPayload =>
  ModularSystemRevPayloadSchema.parse({
    payloadVersion: 1,
    modules,
    finishes: [{ key: 'dove', labelTr: 'Dove', labelEn: 'Dove' }, { key: 'linen', labelTr: 'Linen', labelEn: 'Linen' }, { key: 'stone', labelTr: 'Stone', labelEn: 'Stone' }],
    presets: [],
    rules: { maxModules: 8, openEnd: 'WARN' },
    ...extra,
  });

/** The 13 Bagley module types (MOD-0 survey, Dove footprints) and the finishes each is sold in. */
export const BAGLEY_MODULES: [string, ModularModuleType, number, number, string[]][] = [
  ['laf-loveseat', 'ARM_LEFT', 1.388, 0.991, ['dove', 'linen']],
  ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991, ['dove', 'linen']],
  ['laf-sofa', 'ARM_LEFT', 1.962, 1.034, ['dove', 'linen']],
  ['raf-sofa', 'ARM_RIGHT', 1.962, 1.034, ['dove', 'stone']],
  ['laf-sofa-chaise', 'ARM_RIGHT', 2.238, 1.11, ['dove', 'stone']],
  ['raf-sofa-chaise', 'ARM_LEFT', 2.238, 1.11, ['dove', 'linen']],
  ['armless-chair', 'ARMLESS', 0.674, 1.02, ['dove', 'stone']],
  ['armless-loveseat', 'ARMLESS', 1.232, 0.978, ['dove', 'linen']],
  ['armless-sofa', 'ARMLESS', 2.092, 1.127, ['dove', 'linen']],
  ['corner', 'CORNER', 1.084, 1.146, ['dove', 'stone']],
  ['wedge', 'CORNER', 1.05, 1.042, ['dove', 'linen']],
  ['laf-corner-sofa', 'CORNER_SOFA_LEFT', 2.317, 1.061, ['dove', 'stone']],
  ['raf-corner-sofa', 'CORNER_SOFA_RIGHT', 2.323, 1.053, ['dove', 'linen']],
];

export const bagley = revisionOf(BAGLEY_MODULES.map(([key, type, w, d]) => moduleDef(key, type, w, d, 'bagley')), {
  presets: [
    { key: 'straight', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['laf-loveseat', 'armless-chair', 'raf-loveseat'] },
    { key: 'l-right', labelTr: 'L sağ', shape: 'L_RIGHT', chain: ['laf-sofa', 'corner', 'raf-loveseat'] },
  ],
});

/** Product id of a module in a finish: `p-<module>-<finish>`. */
export const productOf = (moduleKey: string, finishKey: string) => `p-${moduleKey}-${finishKey}`;

export const bagleyMapping: ModularMapping = new Map(
  BAGLEY_MODULES.flatMap(([key, , , , finishes]) =>
    finishes.map((f) => [modularMappingKey(key, f), { productId: productOf(key, f), variantId: null }] as const),
  ),
);

export const SYSTEM_ID = '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d';

export function catalogOf(
  revisions: Record<number, ModularSystemRevPayload>,
  extra: { status?: ModularSystemStatus; currentRev?: number; mapping?: ModularMapping } = {},
): ModularCatalog {
  const mapping = extra.mapping ?? bagleyMapping;
  return modularCatalogOf({
    systems: [{ id: SYSTEM_ID, status: extra.status ?? 'ACTIVE', vendorId: 'vendor', currentRev: extra.currentRev ?? 1 }],
    revisions: Object.entries(revisions).map(([rev, payload]) => ({ systemId: SYSTEM_ID, rev: Number(rev), payload })),
    mapping: [...mapping].map(([key, target]) => {
      const [moduleKey, finishKey] = key.split('|') as [string, string];
      return { systemId: SYSTEM_ID, moduleKey, finishKey, ...target };
    }),
  });
}

/** A straight chain of module keys, head first, joined R→L (ids `<prefix>0`, `<prefix>1`, …). */
export function straightModules(keys: string[], prefix = 'm'): CompositionModule[] {
  return keys.map((moduleKey, i) => ({
    itemId: `${prefix}${i}`,
    moduleKey,
    ...(i > 0 ? { attach: { toItemId: `${prefix}${i - 1}`, toConnector: 'r', connector: 'l' } } : {}),
  }));
}

export const compositionOf = (modules: CompositionModule[], extra: Partial<Composition> = {}): Composition => ({
  id: 'c1', systemId: SYSTEM_ID, systemRev: 1, finishKey: 'dove', anchorItemId: modules[0]!.itemId,
  position: { x: 3, z: 3 }, rotationY: 0, modules, ...extra,
});

/** Member items at the composition's layout, each the mapped product of its effective finish. */
export function membersOf(comp: Composition, rev: ModularSystemRevPayload, mapping: ModularMapping = bagleyMapping): PlacedItem[] {
  const layout = layoutComposition(comp, rev);
  if (!layout.ok) throw new Error(`layout: ${layout.reasons.join(',')}`);
  return comp.modules.map((m) => {
    const t = layout.transforms.get(m.itemId)!;
    const target = mapping.get(modularMappingKey(m.moduleKey, effectiveFinish(comp, m)));
    return {
      id: m.itemId, productId: target?.productId ?? 'unmapped', variantId: target?.variantId ?? null, assetVersion: 1,
      position: { x: t.x, y: 0, z: t.z }, rotationY: t.rotationY, anchor: 'FLOOR', origin: 'MANUAL', compositionId: comp.id,
    };
  });
}

export const sceneOf = (items: PlacedItem[], compositions?: Composition[]): SceneDocument => ({
  ...emptyScene('room'), items, ...(compositions ? { compositions } : {}),
});

/** Product dims of every mapped Bagley product at its frozen footprint (`grow` metres wider, to force overlaps). */
export function bagleyProducts(grow = 0): Map<string, ProductDims> {
  return new Map(
    BAGLEY_MODULES.flatMap(([key, , w, d, finishes]) =>
      finishes.map((f) => [productOf(key, f), { productId: productOf(key, f), width: w + grow, depth: d, height: 0.9, anchorType: 'FLOOR' as const }] as const),
    ),
  );
}
