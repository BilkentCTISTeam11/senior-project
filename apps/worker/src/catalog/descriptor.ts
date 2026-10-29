/** Normalized offline inspection input, shared by the converter and inspector. */
import { z } from 'zod';
import {
  HashSchema,
  ProcessedFactsSchema,
  RecordSchema,
  SourceSchema,
  WorkerMobileSchema,
} from '@keyif/catalog-manifest';
export const Descriptor = z
  .strictObject({
    source: SourceSchema,
    modelId: ProcessedFactsSchema.shape.modelId,
    status: z.string(),
    metadata: RecordSchema.pick({
      mount: true,
      dimensions: true,
      axisMapping: true,
      scaleBasis: true,
      sourceMetadata: true,
      sourcePhotos: true,
      modelProvenance: true,
      nameTr: true,
      descriptionTr: true,
      indicativePrice: true,
    }).partial(),
    primary: z.strictObject({
      path: z.string(),
      front: z
        .strictObject({ value: z.string().min(1).max(4096), artifactSha256: HashSchema })
        .optional(),
    }),
    mobile: z.union([
      WorkerMobileSchema,
      z.strictObject({
        path: z.string(),
        front: z
          .strictObject({ value: z.string().min(1).max(4096), artifactSha256: HashSchema })
          .optional(),
      }),
    ]),
    images: z.array(
      z.strictObject({
        path: z.string(),
        role: z.enum(['source_photo', 'catalogue_photo', 'studio_render', 'room_render']),
        licence: RecordSchema.shape.images.element.shape.licence,
      }),
    ),
  })
  // CV2-05a3 §6: only fixtures and SAM may defer the mobile role to the worker (ABO files exist).
  .refine(
    (row) => !('derivation' in row.mobile) || row.source !== 'abo',
    'mobile_derivation_not_allowed',
  );
export type InspectionDescriptor = z.infer<typeof Descriptor>;
