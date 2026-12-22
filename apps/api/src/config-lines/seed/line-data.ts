import {
  ConfigLineCarcassDefaultsSchema,
  ConfigLineOptionsSchema,
  ConfigModuleTypeSchema,
  configPayloadVersionFor,
  configRevisionPayloadSchemaFor,
  lineKindOfModuleType,
  type ConfigLineCarcassDefaults,
  type ConfigLineOptions,
  type ConfigModuleType,
  type ConfigRevisionPayloadAny,
} from '@keyif/scene-schema';
import { z } from 'zod';
import { Refusal } from '../../bootstrap/refusal';
import { CONFIG_LINE_KINDS } from '../config-lines.dto';
// CV3-02 §11: the frozen line data lives in the shared package (the engine tests read the same file). It is required at
// run time from the installed package (`files: ["dist", "data"]`), so the compiled `dist` entry carries no copy of it.
import RENODA_STANDARD_LINE_V1 from '@keyif/catalog-manifest/data/renoda-standard-line.v1.json';
// CV3-09f §8: the Renoda Dolap storage line (payload version 2 for the three carcass types).
import RENODA_STORAGE_LINE_V1 from '@keyif/catalog-manifest/data/renoda-storage-line.v1.json';

/** A template's revision payload as the data file holds it: slots name appliance categories by slug, not by id. */
const RawSlotSchema = z.object({ key: z.string().min(1), kind: z.string().min(1), acceptsCategorySlugs: z.array(z.string().min(1)).min(1) }).strict();
const RawTemplateSchema = z
  .object({
    seedKey: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    name: z.string().trim().min(1).max(120),
    moduleType: ConfigModuleTypeSchema,
    width: z.number().positive(),
    height: z.number().positive(),
    depth: z.number().positive(),
    payload: z.object({ slots: z.array(RawSlotSchema).optional() }).passthrough(),
  })
  .strict();
const RawLineDataSchema = z
  .object({
    note: z.string().optional(),
    version: z.number().int().positive(),
    line: z
      .object({
        slug: z.string().min(1),
        name: z.string().trim().min(1),
        kind: z.enum(CONFIG_LINE_KINDS),
        carcassDefaults: ConfigLineCarcassDefaultsSchema,
        options: ConfigLineOptionsSchema,
      })
      .strict(),
    templates: z.array(RawTemplateSchema).min(1),
  })
  .strict();

export interface SeedTemplate {
  seedKey: string;
  name: string;
  moduleType: ConfigModuleType;
  width: number;
  height: number;
  depth: number;
  /** The payload as stored in the data file (slots with `acceptsCategorySlugs`). */
  rawPayload: Record<string, unknown> & { slots?: { key: string; kind: string; acceptsCategorySlugs: string[] }[] };
}

export interface SeedLineData {
  version: number;
  line: { slug: string; name: string; kind: (typeof CONFIG_LINE_KINDS)[number]; carcassDefaults: ConfigLineCarcassDefaults; options: ConfigLineOptions };
  templates: SeedTemplate[];
}

/**
 * The payload with every slot's category slugs replaced by ids (`idOf`), parsed with the revision schema of the module type's
 * payload version (1 for kitchen, 2 for the storage carcass types) exactly as the service stores it, so two equal payloads
 * compare equal as stable JSON.
 */
export function resolvePayload(template: SeedTemplate, idOf: (slug: string) => string): ConfigRevisionPayloadAny {
  const { slots, ...rest } = template.rawPayload;
  return configRevisionPayloadSchemaFor(configPayloadVersionFor(template.moduleType))!.parse({
    ...rest,
    ...(slots ? { slots: slots.map((s) => ({ key: s.key, kind: s.kind, acceptsCategoryIds: s.acceptsCategorySlugs.map(idOf) })) } : {}),
  });
}

/** The category slugs the data's slots name (each must exist as a visible leaf before the seed writes anything). */
export const slotCategorySlugs = (data: SeedLineData): string[] =>
  [...new Set(data.templates.flatMap((t) => (t.rawPayload.slots ?? []).flatMap((s) => s.acceptsCategorySlugs)))].sort();

/**
 * Validates a line data document: its shape, unique seed keys, and every payload against the revision schema (slots
 * with placeholder ids `slug:<slug>`; the real ids are resolved against the database by the seed). Problems are
 * `Refusal`s, so the CLI prints them (they hold no secrets; review finding 10).
 */
export function parseLineData(value: unknown): SeedLineData {
  const parsed = RawLineDataSchema.safeParse(value);
  if (!parsed.success)
    throw new Refusal(`line data: ${parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
  const raw = parsed.data;
  const keys = raw.templates.map((t) => t.seedKey);
  const duplicate = keys.find((key, i) => keys.indexOf(key) !== i);
  if (duplicate) throw new Refusal(`line data: seed key "${duplicate}" appears twice`);
  const data: SeedLineData = {
    version: raw.version,
    line: raw.line,
    templates: raw.templates.map((t) => ({ ...t, rawPayload: t.payload as SeedTemplate['rawPayload'] })),
  };
  for (const t of data.templates) {
    // A line holds the module types of its kind only (the category leaf follows the line kind, CV3-09 R4).
    if (lineKindOfModuleType(t.moduleType) !== data.line.kind)
      throw new Refusal(`line data: template "${t.seedKey}" is ${t.moduleType}, which does not belong to a ${data.line.kind} line`);
    try {
      resolvePayload(t, (slug) => `slug:${slug}`);
    } catch (error) {
      const detail = error instanceof z.ZodError ? error.issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : (error as Error).message;
      throw new Refusal(`line data: template "${t.seedKey}" has an invalid payload (${detail})`);
    }
  }
  return data;
}

/** The frozen Renoda standard line, version 1 (CV3-02 §11). */
export const loadRenodaStandardLine = (): SeedLineData => parseLineData(RENODA_STANDARD_LINE_V1);

/** The frozen Renoda Dolap storage line, version 1 (CV3-09f §8). */
export const loadRenodaStorageLine = (): SeedLineData => parseLineData(RENODA_STORAGE_LINE_V1);

/** The lines the seed CLI knows (`--line <slug>`); the kitchen line is the default. */
export const SEED_LINES = {
  'renoda-standart': loadRenodaStandardLine,
  'renoda-dolap': loadRenodaStorageLine,
} as const satisfies Record<string, () => SeedLineData>;
export type SeedLineSlug = keyof typeof SEED_LINES;
export const DEFAULT_SEED_LINE: SeedLineSlug = 'renoda-standart';
export const isSeedLineSlug = (slug: string): slug is SeedLineSlug => Object.hasOwn(SEED_LINES, slug);
