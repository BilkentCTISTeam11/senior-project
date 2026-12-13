/**
 * CV3-09f §8: the seeded Renoda Dolap line (`packages/catalog-manifest/data/renoda-storage-line.v1.json`) as data. Every template passes the
 * write-time rules, the option registry, full feasibility (every declared size x option) and resolves its default configuration.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ConfigLineCarcassDefaultsSchema,
  ConfigLineOptionsSchema,
  ConfigModuleTypeSchema,
  PlacedItemConfigSchema,
  configPayloadVersionFor,
  configRevisionPayloadIssues,
  configRevisionPayloadSchemaFor,
  isStorageModuleType,
  lineOptionsPriceIssues,
  RENODA_REFERENCE_CARD_V1,
  type ConfigRevisionPayloadAny,
} from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { CABINET_MATERIAL_KEYS, lineCarcassIssues, lineCarcassOf } from '../carcass/constants';
import { carcassFeasibility } from '../carcass/feasibility';
import { wellKnownOptionIssues } from '../carcass/options';
import { resolveConfig } from '../config';

const PATH = join(__dirname, '../../../catalog-manifest/data/renoda-storage-line.v1.json');
const raw = JSON.parse(readFileSync(PATH, 'utf8')) as {
  version: number;
  line: { slug: string; name: string; kind: string; carcassDefaults: unknown; options: unknown };
  templates: { seedKey: string; name: string; moduleType: string; width: number; height: number; depth: number; payload: unknown }[];
};
const carcassDefaults = ConfigLineCarcassDefaultsSchema.parse(raw.line.carcassDefaults);
const line = lineCarcassOf(carcassDefaults);
const options = ConfigLineOptionsSchema.parse(raw.line.options);
const templates = raw.templates.map((t) => {
  const moduleType = ConfigModuleTypeSchema.parse(t.moduleType);
  const payload: ConfigRevisionPayloadAny = configRevisionPayloadSchemaFor(configPayloadVersionFor(moduleType))!.parse(t.payload);
  return { ...t, moduleType, payload };
});

describe('Renoda Dolap line data (CV3-09f)', () => {
  it('is the STORAGE line renoda-dolap with the six carcass keys of the spec', () => {
    expect(raw.line).toMatchObject({ slug: 'renoda-dolap', name: 'Renoda Dolap', kind: 'STORAGE' });
    expect(carcassDefaults).toEqual({ panelT: 0.018, backT: 0.008, plinthH: 0.08, worktopT: 0, toeRecess: 0.02, wallUnitBottom: 1.45 });
    expect(lineCarcassIssues(carcassDefaults)).toEqual([]);
  });

  it('holds the nine templates of the spec table plus the wide sliding one with unique seed keys', () => {
    expect(templates.map((t) => `${t.seedKey}:${t.moduleType}`)).toEqual([
      'gardirop-kapakli:STORAGE',
      'gardirop-surgulu:STORAGE_SLIDING',
      'gardirop-surgulu-genis:STORAGE_SLIDING',
      'gardirop-acik:STORAGE',
      'gardirop-kose:STORAGE_CORNER',
      'kitaplik:STORAGE',
      'tv-unitesi:STORAGE',
      'vestiyer:STORAGE',
      'dolap-dolgu:STORAGE_FILLER',
      'dolap-yan-panel:STORAGE_END_PANEL',
    ]);
  });

  it('the option catalogue names engine material keys, is add-or-hide-shaped and passes the price shape', () => {
    const keys = [...CABINET_MATERIAL_KEYS.front, ...CABINET_MATERIAL_KEYS.carcass, ...CABINET_MATERIAL_KEYS.handle] as string[];
    for (const kind of ['frontFinish', 'handle', 'carcass'] as const) for (const o of options[kind]) expect(keys, `${kind}.${o.id}`).toContain(o.materialKey);
    expect(options.worktop).toEqual([]);
    expect(options.carcass.map((o) => o.labelTr)).toEqual(['Beyaz', 'Parlak krem', 'Kum beji', 'Açık meşe', 'Ceviz', 'Antrasit', 'Vizon', 'Kaşmir']);
    expect(options.handle.find((o) => o.id === 'push-open')?.tier).toBe(0);
    expect(options.handle.some((o) => o.materialKey === 'handle.gola')).toBe(false);
    expect(lineOptionsPriceIssues(options, RENODA_REFERENCE_CARD_V1)).toEqual([]);
    expect(options.frontFinish.map((o) => o.tier)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3]);
  });

  it.each(templates.map((t) => [t.seedKey, t] as const))('%s passes the write-time rules, the registry, feasibility and its default size', (_key, t) => {
    expect(configRevisionPayloadIssues(t.payload, t.moduleType)).toEqual([]);
    expect(wellKnownOptionIssues(t.moduleType, t.payload)).toEqual([]);
    expect(carcassFeasibility(t.moduleType, t.payload, line, t)).toBeNull();
    const config = PlacedItemConfigSchema.parse({ templateRev: 1, width: t.width, height: t.height, depth: t.depth, options: {} });
    const resolved = resolveConfig({ productId: 'p', rev: 1, payload: t.payload, finishes: {}, carcass: { moduleType: t.moduleType, line } }, config, 'p');
    expect(resolved, JSON.stringify(resolved)).toMatchObject({ ok: true });
    expect(configPayloadVersionFor(t.moduleType) === 2).toBe('interior' in t.payload);
    expect(isStorageModuleType(t.moduleType)).toBe(true);
  });

  it('every carcass type declares its interior (version 2); filler and end panel stay version 1 without it', () => {
    for (const t of templates) {
      const carcass = ['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER'].includes(t.moduleType);
      expect('interior' in t.payload, t.seedKey).toBe(carcass);
    }
  });
});
