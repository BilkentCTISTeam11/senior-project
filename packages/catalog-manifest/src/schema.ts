import { z } from 'zod';
import { FIXTURE_EXCLUSIONS } from './fixture-policy';

export const SourceSchema = z.enum(['abo', 'renoda-fixture', 'renoda-sam3d']);
export type Source = z.infer<typeof SourceSchema>;
export const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const TextSchema = z.string().min(1).max(4096);
export const IdSchema = z.string().min(1).max(256);
export const ArtifactSchema = z.strictObject({
  path: TextSchema,
  sha256: HashSchema,
  kind: z
    .enum([
      'source_list',
      'handoff',
      'approved_nominal',
      'generator_params',
      'processed_facts',
      'taxonomy',
      'selection',
    ])
    .optional(),
});
export const DimensionsSchema = z.strictObject({
  width: z.number().positive().finite(),
  depth: z.number().positive().finite(),
  height: z.number().positive().finite(),
});
export type Dimensions = z.infer<typeof DimensionsSchema>;
const VectorSchema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const BoundsSchema = z
  .strictObject({ min: VectorSchema, max: VectorSchema })
  .refine((b) => b.max.every((n, i) => n >= b.min[i]!), 'Inverted bounds');
export const MountSchema = z.enum(['floor', 'wall', 'ceiling', 'surface']);
export const RoleSchema = z.enum(['object', 'opening', 'material', 'other']);
export const OriginRuleSchema = z.enum([
  'bottom-centre',
  'back-centre',
  'back-bottom',
  'opening-bottom-centre',
]);
export const CategoryRolesSchema = z.record(
  z.string(),
  z
    .strictObject({
      role: RoleSchema,
      carriesItems: z.boolean().optional(),
      mounts: z.array(MountSchema).min(1),
      defaultMount: MountSchema,
      originRules: z.partialRecord(
        MountSchema,
        z
          .strictObject({
            abo: OriginRuleSchema.nullable(),
            'renoda-fixture': OriginRuleSchema.nullable(),
            'renoda-sam3d': OriginRuleSchema.nullable(),
          })
          .optional(),
      ),
    })
    .refine((row) => row.mounts.includes(row.defaultMount), 'Default mount must be allowed')
    .refine(
      (row) =>
        Object.keys(row.originRules).every((key) => row.mounts.some((mount) => mount === key)),
      'Origin rules must use allowed mounts',
    ),
);
export type CategoryRoles = z.infer<typeof CategoryRolesSchema>;
export const LicenceSchema = z.strictObject({
  id: TextSchema,
  termsUrl: z.url(),
  attribution: TextSchema,
  changes: TextSchema,
  author: TextSchema,
  sourceUrl: z.url(),
});
export const AttestationSchema = z.strictObject({ value: TextSchema, artifactSha256: HashSchema });
export const ModelProvenanceSchema = z.strictObject({
  licence: LicenceSchema,
  appearance: AttestationSchema.optional(),
  generator: z
    .strictObject({ name: TextSchema, endpoint: TextSchema.optional(), termsUrl: z.url() })
    .optional(),
});
export const ScaleBasisSchema = z.strictObject({
  kind: z.enum(['source_model_extent', 'generator_params', 'approved_nominal']),
  values: DimensionsSchema,
  axisOrder: z.literal('glTF:x=width,y=height,z=depth'),
  evidenceSha256: HashSchema,
});
export const AssetFactsSchema = z.strictObject({
  path: TextSchema,
  sha256: HashSchema,
  bytes: z.number().int().positive().safe(),
  triangles: z.number().int().nonnegative().safe(),
  maxTexturePx: z.number().int().nonnegative().safe(),
  unreadableTexture: z.boolean(),
  pbr: z.strictObject({
    everyPrimitiveHasMaterial: z.boolean(),
    unlit: z.boolean(),
    materialCount: z.number().int().nonnegative(),
    primitiveCount: z.number().int().nonnegative(),
  }),
  bounds: BoundsSchema,
  origin: z.literal('measured_bounds'),
  front: AttestationSchema.optional(),
});
export type AssetFacts = z.infer<typeof AssetFactsSchema>;
export const WorkerMobileSchema = z.strictObject({ derivation: z.literal('worker') });
export const ImageFactsSchema = z.strictObject({
  path: TextSchema,
  sha256: HashSchema,
  bytes: z.number().int().positive().safe(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  role: z.enum(['source_photo', 'catalogue_photo', 'studio_render', 'room_render']),
  licence: LicenceSchema.optional(),
});
export type ImageFacts = z.infer<typeof ImageFactsSchema>;
export const RecordSchema = z.strictObject({
  source: SourceSchema,
  familyKey: z.string().regex(/^(abo|renoda-fixture|renoda-sam3d):family:[a-f0-9]{32}$/),
  modelId: IdSchema,
  upstreamItemId: IdSchema.optional(),
  selectedSeed: z.boolean(),
  status: z.enum(['ok', 'review', 'budget_failed', 'unknown']),
  categorySlug: IdSchema,
  role: RoleSchema,
  mount: MountSchema,
  privateSourceName: TextSchema,
  publicName: z.string().max(4096).optional(),
  information: z
    .array(
      z.strictObject({ code: z.literal('mount_overridden'), from: MountSchema, to: MountSchema }),
    )
    .max(1)
    .optional(),
  selectionExclusion: z.strictObject({ revision: z.literal(2), reason: TextSchema }).optional(),
  sourcePhotos: z
    .array(
      z.strictObject({
        sourceUrl: z.url(),
        licenceId: TextSchema,
        author: TextSchema,
        changes: TextSchema.optional(),
      }),
    )
    .optional(),
  nameTr: TextSchema.optional(),
  descriptionTr: z.string().max(4096).optional(),
  indicativePrice: z.number().nonnegative().finite().optional(),
  dimensions: DimensionsSchema.optional(),
  axisMapping: z.literal('glTF:x=width,y=height,z=depth').optional(),
  scaleBasis: ScaleBasisSchema.optional(),
  /** Source-declared processing metadata, never an approved physical scale basis. */
  sourceMetadata: z
    .strictObject({
      targetM: z
        .union([
          z.number().positive().finite(),
          z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
          DimensionsSchema,
        ])
        .optional(),
      mount: z.enum(['floor', 'wall', 'ceiling', 'surface', 'opening']).optional(),
      fixtureKind: IdSchema.optional(),
      fixtureExclusion: z.enum(FIXTURE_EXCLUSIONS).optional(),
      /** Axes whose scale basis is A's declared size only (generator defaults / outer size). */
      scaleDeclaredAxes: z
        .array(z.enum(['width', 'depth', 'height']))
        .min(1)
        .max(3)
        .refine((axes) => new Set(axes).size === axes.length, 'Duplicate axis')
        .optional(),
    })
    .optional(),
  errors: z
    .array(z.strictObject({ path: TextSchema, error: z.string().regex(/^[a-z][a-z0-9_]*$/) }))
    .optional(),
  facts: z.enum(['missing', 'inspected']),
  primary: AssetFactsSchema.optional(),
  mobile: z.union([AssetFactsSchema, WorkerMobileSchema]).optional(),
  images: z.array(ImageFactsSchema).max(100),
  modelProvenance: ModelProvenanceSchema.optional(),
});
export type CatalogRecord = z.infer<typeof RecordSchema>;
export const ManifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    sourceSet: SourceSchema,
    revision: TextSchema,
    sourceArtifacts: z.array(ArtifactSchema).min(1),
    records: z.array(RecordSchema),
  })
  .superRefine((manifest, ctx) => {
    const ids = new Set<string>();
    for (const [i, row] of manifest.records.entries()) {
      if (
        row.source !== manifest.sourceSet ||
        !row.familyKey.startsWith(`${row.source}:family:`) ||
        ids.has(row.modelId)
      )
        ctx.addIssue({
          code: 'custom',
          path: ['records', i],
          message: 'Source mismatch or duplicate model id',
        });
      ids.add(row.modelId);
    }
  });
export type CatalogManifest = z.infer<typeof ManifestSchema>;
export const SelectionSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    revision: TextSchema,
    sourceArtifacts: z.array(ArtifactSchema).min(1),
    records: z.array(z.strictObject({ source: SourceSchema, modelId: IdSchema })),
    policy: z
      .strictObject({
        revision: z.literal(2),
        reason: TextSchema,
        excluded: z.array(
          z.strictObject({
            source: SourceSchema,
            modelId: IdSchema,
            reason: TextSchema.optional(),
          }),
        ),
      })
      .optional(),
  })
  .refine(
    (s) => new Set(s.records.map((r) => `${r.source}:${r.modelId}`)).size === s.records.length,
    'Duplicate selection identity',
  )
  .refine(
    (s) =>
      !s.policy?.excluded.some((e) =>
        s.records.some((r) => r.source === e.source && r.modelId === e.modelId),
      ),
    'Excluded identity is selected',
  )
  .refine(
    (s) =>
      !s.policy ||
      new Set(s.policy.excluded.map((r) => `${r.source}:${r.modelId}`)).size ===
        s.policy.excluded.length,
    'Duplicate excluded identity',
  );
export type Selection = z.infer<typeof SelectionSchema>;
export const GENERATOR_DEFAULTS_PROVENANCE = 'gen_fixture.py defaults';
/** Radiator body parameters exclude valves/brackets; the outer size comes from declared dims. */
export const GENERATOR_OUTER_SIZE_PROVENANCE =
  'gen_fixture.py outer size (body param excludes fittings)';
export const ScaleEvidenceInputSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.enum(['approved_nominal', 'generator_params']),
    provenance: TextSchema.optional(),
    records: z.array(
      z.strictObject({
        source: SourceSchema,
        modelId: IdSchema,
        values: DimensionsSchema,
        params: z.record(z.string(), z.json()).optional(),
        declaredDimensions: DimensionsSchema.optional(),
        /** Axes whose basis is the generator's declared size (`dims_m`), with the reason. */
        defaults: z
          .array(
            z.strictObject({
              provenance: z.enum([GENERATOR_DEFAULTS_PROVENANCE, GENERATOR_OUTER_SIZE_PROVENANCE]),
              axes: z
                .array(z.enum(['width', 'depth', 'height']))
                .min(1)
                .max(3),
            }),
          )
          .min(1)
          .max(2)
          .optional(),
      }),
    ),
  })
  .refine(
    (input) =>
      new Set(input.records.map((r) => `${r.source}:${r.modelId}`)).size === input.records.length,
    'Duplicate evidence identity',
  )
  .refine(
    (input) =>
      input.kind === 'generator_params' ||
      input.records.every(
        (row) =>
          row.params === undefined &&
          row.declaredDimensions === undefined &&
          row.defaults === undefined,
      ),
    'Generator metadata requires generator_params evidence',
  )
  .refine(
    (input) =>
      input.records.every(
        (row) =>
          !row.defaults ||
          (row.declaredDimensions !== undefined &&
            new Set(row.defaults.map((group) => group.provenance)).size === row.defaults.length &&
            new Set(row.defaults.flatMap((group) => group.axes)).size ===
              row.defaults.flatMap((group) => group.axes).length &&
            row.defaults
              .flatMap((group) => group.axes)
              .every((axis) => row.values[axis] === row.declaredDimensions![axis])),
      ),
    'Generator defaults must equal the declared dimensions on the defaulted axes',
  );
export const ProcessedFactsSchema = z.strictObject({
  modelId: IdSchema,
  status: z.string(),
  facts: RecordSchema.pick({
    mount: true,
    errors: true,
    dimensions: true,
    axisMapping: true,
    scaleBasis: true,
    sourceMetadata: true,
    sourcePhotos: true,
    primary: true,
    mobile: true,
    images: true,
    modelProvenance: true,
    nameTr: true,
    descriptionTr: true,
    indicativePrice: true,
  }).partial(),
});
export type ProcessedFacts = z.infer<typeof ProcessedFactsSchema>;
export const AXIS_MAPPING = 'glTF:x=width,y=height,z=depth' as const;
