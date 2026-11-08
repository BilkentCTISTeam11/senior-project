/**
 * CV2-16d1: the pure file schemas of the opening delta (the `fix_openings.py` receipts and the freeze report). Kept apart from
 * `opening-delta.ts` (importer-only, embeds the seed data) so the inspector-side loader (`apps/worker/src/catalog`) can write
 * them without importing the importer.
 */
import { z } from 'zod';
import { HashSchema } from './schema';
import { HeightMapSchema } from './height-map';
import { sha256, stableJson } from './identity';

/* -------------------------------------------------------------- receipts */

/** One `fix_openings.py` receipt per asset (the `ObjectReceiptSchema` pattern; spec section 2.0). */
export const OpeningReceiptSchema = z.strictObject({
  assetId: z.string().min(1),
  /** `null` = a generated asset (CV2-16g1a: Blender builds it from `paramsSha256` alone, there is no input GLB). */
  inputGlbSha256: HashSchema.nullable(),
  outputGlbSha256: HashSchema,
  scriptSha256: HashSchema,
  paramsSha256: HashSchema,
  image: z.string().min(1),
  imageDigest: z.string().min(1),
  blender: z.string().min(1),
  transform: z.string().min(1),
  /** `sha256(stableJson(receipt without this field))`. */
  receiptSha256: HashSchema,
});
export type OpeningReceipt = z.infer<typeof OpeningReceiptSchema>;
export const OpeningReceiptsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  receipts: z.array(OpeningReceiptSchema),
});
export function openingReceiptSha256(receipt: Omit<OpeningReceipt, 'receiptSha256'>): string {
  return sha256(stableJson(receipt));
}

/* ----------------------------------------------------------- freeze report */

const BoundsSchema = z.strictObject({
  min: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  max: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
});
/** The frozen facts only the loader can measure: the gate report, image formats, height maps and the per-record z table. */
export const OpeningFreezeReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  gate: z.unknown(),
  /** image sha256 -> `jpeg|png|webp` (magic bytes, cross-checked by the loader). */
  imageFormats: z.record(HashSchema, z.enum(['jpeg', 'png', 'webp'])),
  /** modelId -> the stage facts `apply` needs (height map and the concrete mobile file). */
  stage: z.record(
    z.string(),
    z.strictObject({
      heightMap: HeightMapSchema,
      mobile: z.strictObject({ sha256: HashSchema, bytes: z.number().int().positive() }),
    }),
  ),
  /** Printed by the loader for the owner review (min/max z, x centre, y min per record); also bound by the report sha. */
  measured: z.array(
    z.strictObject({
      modelId: z.string(),
      bounds: BoundsSchema,
      zMin: z.number().finite(),
      zMax: z.number().finite(),
      xCentre: z.number().finite(),
      yMin: z.number().finite(),
    }),
  ),
  uploadBytes: z.number().int().nonnegative(),
});
export type OpeningFreezeReport = z.infer<typeof OpeningFreezeReportSchema>;
