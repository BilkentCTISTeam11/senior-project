import { defaultConnectors } from '@keyif/scene-engine';
import type { ModularModule, ModularModuleType } from '@keyif/scene-schema';
import type { ModularMappingRow, ModularSystemDetail } from './modular.api';
import type { RevDraft } from './modular.logic';

/** Test fixtures of the MOD-2 web tests: a small valid revision (a straight preset a–b–c) and a system detail around it. */
export const mod = (key: string, moduleType: ModularModuleType, w: number, d: number): ModularModule => ({
  key,
  moduleType,
  labelTr: key,
  labelEn: key,
  footprint: { w, d },
  connectors: defaultConnectors(moduleType, { w, d }, 'seat'),
});

export const validDraft = (): RevDraft => ({
  payloadVersion: 1,
  modules: [mod('a', 'ARM_LEFT', 1.4, 1), mod('b', 'ARMLESS', 0.7, 1), mod('c', 'ARM_RIGHT', 1.4, 1)],
  finishes: [
    { key: 'dove', labelTr: 'Dove', labelEn: 'Dove' },
    { key: 'linen', labelTr: 'Linen', labelEn: 'Linen' },
  ],
  presets: [{ key: 'straight', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['a', 'b', 'c'] }],
  rules: { maxModules: 8, openEnd: 'WARN' },
});

/** MOD-9c: a valid STORAGE revision (three units in a run, storage profile, open ends allowed). */
export const storageDraft = (): RevDraft => ({
  payloadVersion: 1,
  modules: ['a', 'b', 'c'].map((key) => ({ ...mod(key, 'UNIT', 0.4, 0.29), connectors: defaultConnectors('UNIT', { w: 0.4, d: 0.29 }) })),
  finishes: [{ key: 'white', labelTr: 'Beyaz', labelEn: 'White' }],
  presets: [{ key: 'run', labelTr: 'Üçlü', shape: 'STRAIGHT', chain: ['a', 'b', 'c'] }],
  rules: { maxModules: 8, openEnd: 'ALLOW' },
});

export const row = (moduleKey: string, finishKey: string, productId: string, width: number, depth: number, extra: Partial<ModularMappingRow> = {}): ModularMappingRow => ({
  moduleKey,
  finishKey,
  productId,
  variantId: null,
  variant: null,
  product: { id: productId, name: `Ürün ${productId}`, width, depth, height: 0.9, status: 'ACTIVE', price: 1000, thumbnailUrl: null, glbUrl: null, mobileGlbUrl: null },
  ...extra,
});

export const detail = (extra: Partial<ModularSystemDetail> = {}): ModularSystemDetail => ({
  id: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d',
  vendorId: 'vendor-1',
  slug: 'bagley',
  name: 'Bagley',
  kind: 'SOFA',
  categoryId: 'cat-1',
  status: 'DRAFT',
  currentRev: 1,
  publishedRev: null,
  contentVersion: 3,
  moderatedVersion: 3,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-02T10:00:00.000Z',
  currentRevision: { rev: 1, payloadVersion: 1, payload: validDraft() as unknown as Record<string, unknown>, createdAt: '2026-11-02T10:00:00.000Z', createdById: 'u1' },
  revisions: [{ rev: 1, createdAt: '2026-11-02T10:00:00.000Z' }],
  mapping: [],
  ...extra,
});
