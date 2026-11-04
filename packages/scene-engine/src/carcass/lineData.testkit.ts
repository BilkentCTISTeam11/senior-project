/**
 * Test-only: the frozen Renoda standard line (`packages/catalog-manifest/data/renoda-standard-line.v1.json`, CV3-02 §11)
 * read the way 02c will store it. The JSON names appliance categories by slug; here each becomes the placeholder id
 * `slug:<slug>` (02c resolves the real ids), so the payloads parse with the revision schema.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ConfigLineCarcassDefaultsSchema,
  ConfigLineOptionsSchema,
  ConfigModuleTypeSchema,
  ConfigRevisionPayloadSchema,
  type ConfigLineOptions,
  type ConfigModuleType,
  type ConfigRevisionPayload,
} from '@keyif/scene-schema';
import { lineCarcassOf, type LineCarcass } from './constants';

export const RENODA_LINE_PATH = join(__dirname, '../../../catalog-manifest/data/renoda-standard-line.v1.json');

export interface LineTemplate {
  seedKey: string;
  name: string;
  moduleType: ConfigModuleType;
  width: number;
  height: number;
  depth: number;
  payload: ConfigRevisionPayload;
}

export interface RawTemplate {
  seedKey: string;
  name: string;
  moduleType: string;
  width: number;
  height: number;
  depth: number;
  payload: { slots?: { key: string; kind: string; acceptsCategorySlugs: string[] }[] } & Record<string, unknown>;
}

export function loadRenodaLine(): {
  raw: { version: number; line: { slug: string; kind: string; carcassDefaults: unknown; options: unknown }; templates: RawTemplate[] };
  carcassDefaults: ReturnType<typeof ConfigLineCarcassDefaultsSchema.parse>;
  line: LineCarcass;
  options: ConfigLineOptions;
  templates: LineTemplate[];
} {
  const raw = JSON.parse(readFileSync(RENODA_LINE_PATH, 'utf8'));
  const carcassDefaults = ConfigLineCarcassDefaultsSchema.parse(raw.line.carcassDefaults);
  const templates = (raw.templates as RawTemplate[]).map((t) => {
    const { slots, ...rest } = t.payload;
    const payload = ConfigRevisionPayloadSchema.parse({
      ...rest,
      ...(slots ? { slots: slots.map((s) => ({ key: s.key, kind: s.kind, acceptsCategoryIds: s.acceptsCategorySlugs.map((slug) => `slug:${slug}`) })) } : {}),
    });
    return { seedKey: t.seedKey, name: t.name, moduleType: ConfigModuleTypeSchema.parse(t.moduleType), width: t.width, height: t.height, depth: t.depth, payload };
  });
  return { raw, carcassDefaults, line: lineCarcassOf(carcassDefaults), options: ConfigLineOptionsSchema.parse(raw.line.options), templates };
}

/** The declared default value of every option of a payload. */
export const defaultOptions = (payload: ConfigRevisionPayload): Record<string, string | number | boolean> =>
  Object.fromEntries(Object.entries(payload.options).flatMap(([key, d]) => (d.default === undefined ? [] : [[key, d.default]])));

/** Min, standard sizes and max of a range, ascending, deduplicated. */
export const sizesOf = (range: ConfigRevisionPayload['params']['width']): number[] =>
  [...new Set([range.min, ...(range.standard ?? []), range.max])].sort((a, b) => a - b);

/** Every value of a declaration (a numeric range gives min, default and max). */
export const valuesOf = (d: ConfigRevisionPayload['options'][string]): (string | number | boolean)[] =>
  'values' in d ? [...d.values] : [...new Set([d.min, ...(d.default === undefined ? [] : [d.default]), d.max])];

/** The full cross-product of declared option values. */
export function optionCombos(payload: ConfigRevisionPayload): Record<string, string | number | boolean>[] {
  let combos: Record<string, string | number | boolean>[] = [{}];
  for (const [key, d] of Object.entries(payload.options)) combos = combos.flatMap((c) => valuesOf(d).map((v) => ({ ...c, [key]: v })));
  return combos;
}
