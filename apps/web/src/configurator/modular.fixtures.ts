import { defaultConnectors } from '@keyif/scene-engine';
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

/**
 * MOD-9c: a STORAGE system (Iris-CX-like): three 40 × 29 cm units in a run. `white` products are 1.2 m tall, `oak` 0.9 m;
 * the `oak` mapping of `cx-2` has no height (0), so its preview box falls back to 0.8 m.
 */
export const storageView = (): ModularPublicView => {
  const unit = (key: string) => ({ ...mod(key, 'UNIT', 0.4, 0.29), connectors: defaultConnectors('UNIT', { w: 0.4, d: 0.29 }) });
  const row = (moduleKey: string, finishKey: string, height: number) => {
    const base = mappingRow(moduleKey, finishKey);
    return { ...base, product: { ...base.product, width: 0.4, depth: 0.29, height } };
  };
  return {
    system: { id: SYSTEM_ID, slug: 'iris-cx', name: 'Iris CX', kind: 'STORAGE', currentRev: 1 },
    payload: {
      payloadVersion: 1,
      modules: [unit('cx-1'), unit('cx-2'), unit('cx-3')],
      finishes: [
        { key: 'white', labelTr: 'Beyaz', labelEn: 'White', colourHex: '#ffffff' },
        { key: 'oak', labelTr: 'Meşe', labelEn: 'Oak', colourHex: '#b08a5a' },
      ],
      presets: [{ key: 'run', labelTr: 'Üçlü', shape: 'STRAIGHT', chain: ['cx-1', 'cx-2', 'cx-3'] }],
      rules: { maxModules: 8, openEnd: 'ALLOW' },
    },
    mapping: [
      row('cx-1', 'white', 1.2),
      row('cx-2', 'white', 1.2),
      row('cx-3', 'white', 1.2),
      row('cx-1', 'oak', 0.9),
      row('cx-2', 'oak', 0),
      row('cx-3', 'oak', 0.9),
    ],
  };
};
