import type { ModularPublicMapping, ModularPublicView } from './modular.api';
import { mod } from '../admin/modular.fixtures';

/** Test fixtures of the configurator: a Bagley-like system (survey footprints) with partial finish coverage. */
export const SYSTEM_ID = '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d';

const MODULES: [string, Parameters<typeof mod>[1], number, number, string[]][] = [
  ['laf-loveseat', 'ARM_LEFT', 1.388, 0.991, ['dove', 'linen']],
  ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991, ['dove', 'linen']],
  ['laf-sofa', 'ARM_LEFT', 1.962, 1.034, ['dove', 'linen']],
  ['armless-chair', 'ARMLESS', 0.674, 1.02, ['dove', 'stone']],
  ['corner', 'CORNER', 1.084, 1.146, ['dove', 'stone']],
];

export const payload = (extra: Record<string, unknown> = {}) => ({
  payloadVersion: 1,
  modules: MODULES.map(([key, type, w, d]) => mod(key, type, w, d)),
  finishes: [
    { key: 'dove', labelTr: 'Dove', labelEn: 'Dove', colourHex: '#d9d2c5' },
    { key: 'linen', labelTr: 'Keten', labelEn: 'Linen', colourHex: '#c8b89a' },
    { key: 'stone', labelTr: 'Taş', labelEn: 'Stone', colourHex: '#8c8f91' },
  ],
  presets: [
    { key: 'straight', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['laf-loveseat', 'armless-chair', 'raf-loveseat'] },
    { key: 'l-right', labelTr: 'L sağ', shape: 'L_RIGHT', chain: ['laf-sofa', 'corner', 'raf-loveseat'] },
  ],
  rules: { maxModules: 8, openEnd: 'WARN' },
  ...extra,
});

export const productId = (moduleKey: string, finishKey: string) => `p-${moduleKey}-${finishKey}`;

export const mappingRow = (moduleKey: string, finishKey: string, extra: Partial<ModularPublicMapping> = {}): ModularPublicMapping => ({
  moduleKey,
  finishKey,
  variant: null,
  product: {
    id: productId(moduleKey, finishKey),
    name: `${moduleKey} ${finishKey}`,
    price: 1000,
    width: 1,
    depth: 1,
    height: 0.8,
    thumbnail: null,
    glb: `/${moduleKey}-${finishKey}.glb`,
    mobileGlb: `/${moduleKey}-${finishKey}-m.glb`,
  },
  ...extra,
});

export const view = (extra: Partial<ModularPublicView> = {}): ModularPublicView => ({
  system: { id: SYSTEM_ID, slug: 'bagley', name: 'Bagley', kind: 'SOFA', currentRev: 1 },
  payload: payload(),
  mapping: MODULES.flatMap(([key, , , , finishes]) => finishes.map((f) => mappingRow(key, f))),
  ...extra,
});

/** MOD-7 7b: the same system with a free `footrest` ottoman (0.93 × 0.93 m) mapped in dove and linen. */
export const ottomanView = (): ModularPublicView =>
  view({
    payload: payload({ modules: [...payload().modules, { ...mod('footrest', 'OTTOMAN', 0.93, 0.93), labelTr: 'Puf', labelEn: 'Footrest', free: true as const }] }),
    mapping: [...view().mapping, mappingRow('footrest', 'dove'), mappingRow('footrest', 'linen')],
  });
