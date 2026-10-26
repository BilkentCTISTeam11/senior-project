/**
 * CV2-05a5 B-side, hash-pinned review inputs for the A-09 adapter: the frozen category override list
 * (K1, C6) and the owner-approved SAM equivalents (K8, CV2-05a6). Bytes must match a reviewed pin.
 */
import { z } from 'zod';
import { byteCompare, sha256 } from './identity';
import { DimensionsSchema, HashSchema, IdSchema, TextSchema, WebUrlSchema } from './schema';
import { parseStrictJson } from './strict-json';

function pinned(bytes: Uint8Array, expectedSha256: string, code: string): unknown {
  if (!HashSchema.safeParse(expectedSha256).success || sha256(bytes) !== expectedSha256)
    throw new Error(code);
  return parseStrictJson(Buffer.from(bytes).toString('utf8'));
}

/** K1: A's reviewed leaf replaces B's mapping only for these frozen ids. */
export const CategoryOverridesSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    revision: TextSchema,
    overrides: z
      .array(z.strictObject({ sourceId: IdSchema, categorySlug: IdSchema, reason: TextSchema }))
      .max(1000),
  })
  .refine(
    (input) => new Set(input.overrides.map((o) => o.sourceId)).size === input.overrides.length,
    'Duplicate override identity',
  );
export interface CategoryOverrides {
  sha256: string;
  revision: string;
  bySourceId: ReadonlyMap<string, { categorySlug: string; reason: string }>;
}
export function loadCategoryOverrides(
  bytes: Uint8Array,
  expectedSha256: string,
): CategoryOverrides {
  const parsed = CategoryOverridesSchema.parse(
    pinned(bytes, expectedSha256, 'category_overrides_pin_mismatch'),
  );
  return {
    sha256: expectedSha256,
    revision: parsed.revision,
    bySourceId: new Map(
      [...parsed.overrides]
        .sort((a, b) => byteCompare(a.sourceId, b.sourceId))
        .map((o) => [o.sourceId, { categorySlug: o.categorySlug, reason: o.reason }]),
    ),
  };
}

const Metres = z.number().positive().finite().max(10);
const SignedFraction = z.number().finite();
/** K8: the committed `CV2-05a6-sam-equivalents.json` shape (metres). */
export const SamEquivalentsSchema = z
  .strictObject({
    spec: z.literal('CV2-05a6'),
    date: TextSchema,
    units: z.literal('metres'),
    axes: TextSchema,
    scaleRule: TextSchema,
    residualRule: TextSchema,
    items: z
      .array(
        z.strictObject({
          id: IdSchema,
          equivalent: z.strictObject({
            name: TextSchema,
            url: WebUrlSchema,
            width: Metres,
            depth: Metres,
            height: Metres,
            sourceKind: TextSchema,
          }),
          modelDims: DimensionsSchema,
          scale: z.number().positive().finite(),
          finalDims: DimensionsSchema,
          residual: z.strictObject({
            width: SignedFraction,
            depth: SignedFraction,
            height: SignedFraction,
          }),
          maxAbsResidual: z.number().nonnegative().finite(),
          notes: z.string().max(4096).optional(),
        }),
      )
      .max(1000),
  })
  .refine(
    (input) => new Set(input.items.map((item) => item.id)).size === input.items.length,
    'Duplicate equivalent identity',
  );
export interface SamEquivalent {
  name: string;
  url: string;
  sourceKind: string;
  dimensions: { width: number; depth: number; height: number };
  finalDims: { width: number; depth: number; height: number };
}
export interface SamEquivalents {
  sha256: string;
  byModelId: ReadonlyMap<string, SamEquivalent>;
}
export function loadSamEquivalents(bytes: Uint8Array, expectedSha256: string): SamEquivalents {
  const parsed = SamEquivalentsSchema.parse(
    pinned(bytes, expectedSha256, 'sam_equivalents_pin_mismatch'),
  );
  return {
    sha256: expectedSha256,
    byModelId: new Map(
      parsed.items.map((item) => [
        item.id,
        {
          name: item.equivalent.name,
          url: item.equivalent.url,
          sourceKind: item.equivalent.sourceKind,
          dimensions: {
            width: item.equivalent.width,
            depth: item.equivalent.depth,
            height: item.equivalent.height,
          },
          finalDims: item.finalDims,
        },
      ]),
    ),
  };
}
