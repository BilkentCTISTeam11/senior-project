import { z } from 'zod';
import { providerSchema } from '../provider-schema';
import { ENRICH_CAPS, ENRICH_COLOURS, ENRICH_MATERIALS, ENRICH_STYLES } from './vocab';

const categorySuspect = z.object({ suggestedSlug: z.string().min(1).max(120), reason: z.string().min(1).max(250) }).strict().nullable();
const cleanNameTr = z.string().transform((value) => value.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()).pipe(z.string().min(1).max(60));
const rawEnrichmentSchema = z.object({
  colours: z.array(z.string()), materials: z.array(z.string()), styleTags: z.array(z.string()),
  nameTr: cleanNameTr, categorySuspect, confidence: z.enum(['low', 'medium', 'high']),
}).strict();
export interface EnrichmentOutput {
  colours: string[]; materials: string[]; styleTags: string[]; nameTr: string;
  categorySuspect: { suggestedSlug: string; reason: string } | null;
  confidence: 'low' | 'medium' | 'high';
}
export interface ParsedEnrichment {
  output: EnrichmentOutput;
  dropped: { colours: number; materials: number; styleTags: number; categorySuspect: number; total: number };
  offeredValues: number;
}
/** Provider vocabulary restrictions complement the parser; size caps remain enforced locally too. */
export function enrichmentJsonSchema(leafSlugs: readonly string[]): Record<string, unknown> {
  const leaves = [...new Set(leafSlugs)].sort();
  const suggestion = leaves.length
    ? z.object({ suggestedSlug: z.enum(leaves as [string, ...string[]]), reason: z.string().min(1).max(250) }).strict().nullable()
    : z.null();
  return providerSchema(z.object({
    colours: z.array(z.enum(ENRICH_COLOURS)).max(ENRICH_CAPS.colours),
    materials: z.array(z.enum(ENRICH_MATERIALS)).max(ENRICH_CAPS.materials),
    styleTags: z.array(z.enum(ENRICH_STYLES)).max(ENRICH_CAPS.styleTags),
    nameTr: z.string().min(1).max(60), categorySuspect: suggestion, confidence: z.enum(['low', 'medium', 'high']),
  }).strict()).schema;
}
function filterValues(values: string[], vocabulary: readonly string[], cap: number): string[] {
  return [...new Set(values.filter((value) => vocabulary.includes(value)))].slice(0, cap);
}
/** Drop unrecognised, duplicate and over-cap values and unknown category suggestions; clean then validate the name. */
export function parseEnrichment(json: unknown, leafSlugs: readonly string[]): ParsedEnrichment {
  const parsed = rawEnrichmentSchema.parse(json);
  const output: EnrichmentOutput = {
    ...parsed,
    categorySuspect: parsed.categorySuspect && leafSlugs.includes(parsed.categorySuspect.suggestedSlug) ? parsed.categorySuspect : null,
    colours: filterValues(parsed.colours, ENRICH_COLOURS, ENRICH_CAPS.colours),
    materials: filterValues(parsed.materials, ENRICH_MATERIALS, ENRICH_CAPS.materials),
    styleTags: filterValues(parsed.styleTags, ENRICH_STYLES, ENRICH_CAPS.styleTags),
  };
  const dropped = {
    colours: parsed.colours.length - output.colours.length,
    materials: parsed.materials.length - output.materials.length,
    styleTags: parsed.styleTags.length - output.styleTags.length,
    categorySuspect: parsed.categorySuspect !== null && output.categorySuspect === null ? 1 : 0,
  };
  return { output, dropped: { ...dropped, total: dropped.colours + dropped.materials + dropped.styleTags + dropped.categorySuspect }, offeredValues: parsed.colours.length + parsed.materials.length + parsed.styleTags.length + (parsed.categorySuspect === null ? 0 : 1) };
}
