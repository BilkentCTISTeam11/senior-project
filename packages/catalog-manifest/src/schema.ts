import { z } from 'zod';
import { FIXTURE_EXCLUSIONS } from './fixture-policy';

/** CV2-05f1b: artifact kind of a bulk record's numeric front-screen receipt (never `render_receipt`). */
export const FRONT_SCREEN_RECEIPT_KIND = 'front_screen_receipt';
/** CV2-05f1b: the only front basis a record may declare besides A's reviewed render evidence. */
export const FRONT_SCREEN_BASIS = 'numeric_front_screen_v1';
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
      /** CV2-05a5: files bound by A's COMPLETED.json marker. */
      'a09_final',
      /** CV2-05a5: an A-09 receipt/evidence file re-hashed by the a09 CLI before use. */
      'a09_evidence',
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
export type OriginRule = z.infer<typeof OriginRuleSchema>;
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
/** S3: recorded web references are http(s) only. */
export const WebUrlSchema = z.url({ protocol: /^https?$/ });
export const LicenceSchema = z.strictObject({
  id: TextSchema,
  termsUrl: WebUrlSchema,
  attribution: TextSchema,
  changes: TextSchema,
  author: TextSchema,
  sourceUrl: WebUrlSchema,
});
export const AttestationSchema = z.strictObject({
  value: TextSchema,
  artifactSha256: HashSchema,
  /** CV2-05a5 C3: the A-04 receipt the attestation is bound to (front only). */
  lineageSha256: HashSchema.optional(),
  /**
   * CV2-05f1b: how a front attestation was reached when no human looked at it. Absent in every strict
   * record; only the `bulk-abo-1` gate profile accepts it, and then it is required.
   */
  basis: z.literal(FRONT_SCREEN_BASIS).optional(),
});
export const ModelProvenanceSchema = z.strictObject({
  licence: LicenceSchema,
  appearance: AttestationSchema.optional(),
  generator: z
    .strictObject({ name: TextSchema, endpoint: TextSchema.optional(), termsUrl: WebUrlSchema })
    .optional(),
});
export const ScaleBasisSchema = z.strictObject({
  kind: z.enum(['source_model_extent', 'generator_params', 'approved_nominal']),
  values: DimensionsSchema,
  axisOrder: z.literal('glTF:x=width,y=height,z=depth'),
  evidenceSha256: HashSchema,
  /** CV2-05a5 §1.2: owner-approved measured basis (A's verbatim note); not independent evidence. */
  basisNote: z
    .literal('owner-approved 2026-10-26: product dimensions = final model measured size')
    .optional(),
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
  /**
   * CV2-16d1: names measured from the GLB (sorted, de-duplicated). Optional so every pinned manifest written before this field
   * still parses; the worker inspector always sets all four. `primitiveMaterialNames` lists the material name of each primitive
   * (unnamed materials are omitted); a glass primitive is one whose material name starts with `Glass` (case-sensitive).
   */
  meshNames: z.array(z.string().max(256)).max(256).optional(),
  materialNames: z.array(z.string().max(256)).max(256).optional(),
  primitiveMaterialNames: z.array(z.string().max(256)).max(256).optional(),
  glassPrimitiveCount: z.number().int().nonnegative().safe().optional(),
  /**
   * CV2-16g1b: the glTF NODES of the file (real node names in file order, not de-duplicated mesh names), measured only when the loader asks for it (a set with a
   * node contract, g1b): `mesh` is the node's mesh name (`null` without one), `identity` is true when the node is a scene root with no translation, rotation
   * or scale, and `min`/`max` are the node's WORLD bounds. Optional, absent for every other set, so no pinned manifest changes.
   */
  nodeFacts: z
    .array(
      z.strictObject({
        name: z.string().max(256),
        mesh: z.string().max(256).nullable(),
        identity: z.boolean(),
        min: VectorSchema,
        max: VectorSchema,
      }),
    )
    .max(64)
    .optional(),
});
export type AssetFacts = z.infer<typeof AssetFactsSchema>;
/** CV2-05a5 C4: the only missing-mobile reasons that may defer the mobile role to the worker. */
export const WORKER_MOBILE_REASONS = ['BOUNDS_DRIFT', 'MOBILE_DERIVATIVE_FAILED'] as const;
export const WorkerMobileSchema = z.strictObject({
  derivation: z.literal('worker'),
  reason: z.enum(WORKER_MOBILE_REASONS).optional(),
});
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
const CodeSchema = z.string().regex(/^[a-z][a-z0-9_]{0,79}$/);
const PartialDimensionsSchema = DimensionsSchema.partial().refine(
  (d) => Object.keys(d).length > 0,
  'Empty dimensions',
);
/** CV2-05a5 C1: reference sizes (never the scale basis); deviation is reported, never blocking. */
export const ReferenceKindSchema = z.enum([
  'a02_target',
  'generator_params',
  /** Owner 2026-10-26: a real product chosen for SAM proportions; never gross, never dropped. */
  'equivalent_product',
  'retired_market_average',
]);
/** Non-blocking record facts; blocking decisions are reasons, never information. */
export const RecordInformationSchema = z.discriminatedUnion('code', [
  z.strictObject({ code: z.literal('mount_overridden'), from: MountSchema, to: MountSchema }),
  /** CV2-05a5 C3: an A-09 flag whose disposition is information. */
  z.strictObject({ code: z.literal('source_flag'), flag: CodeSchema }),
  /** CV2-05a5 §1.5: A's reviewed slug and B's mapping differ; `used` names the winner. */
  z.strictObject({
    code: z.literal('category_precedence'),
    a: IdSchema.nullable(),
    b: IdSchema.nullable(),
    used: z.enum(['a', 'b', 'none']),
  }),
  /** CV2-05a5: A's selection proposal differs from the frozen selection in use. */
  z.strictObject({
    code: z.literal('selection_difference'),
    aSelected: z.boolean(),
    bSelected: z.boolean(),
  }),
  /**
   * CV2-05f1b: the record was admitted on numeric gates only (no visual review). Only the `bulk-abo-1`
   * profile accepts it; the policy digest binds it to the pinned bulk policy.
   */
  z.strictObject({
    code: z.literal('numeric_gate_only'),
    profile: z.literal('bulk-abo-1'),
    policySha256: HashSchema,
  }),
  /** CV2-05a5 C4: the mobile role is deferred to the worker for A's declared reason. */
  z.strictObject({
    code: z.literal('mobile_worker_derivation'),
    reason: z.enum(WORKER_MOBILE_REASONS),
  }),
  /** CV2-05a5 C1 (owner 2026-10-26): deviation from a reference size; information only. */
  z.strictObject({
    code: z.literal('reference_deviation'),
    kind: ReferenceKindSchema,
    maxRatio: z.number().nonnegative().finite(),
  }),
  /** As above, above the configured gross ratio; drives only the revision-3 equivalence rule. */
  z.strictObject({
    code: z.literal('reference_deviation_gross'),
    kind: ReferenceKindSchema,
    maxRatio: z.number().nonnegative().finite(),
  }),
  /** CV2-05a5: A's expectation and B's measurement differ on a non-hash fact. */
  z.strictObject({
    code: z.literal('source_fact_difference'),
    role: z.enum(['primary', 'mobile']),
    fields: z.array(z.enum(['triangles', 'maxTexturePx', 'bounds'])).min(1),
  }),
]);
export type RecordInformation = z.infer<typeof RecordInformationSchema>;
/** An A-09 file reference as `<root>:<relative path>` with its re-hashed digest. */
export const SourceRefSchema = z.strictObject({ path: TextSchema, sha256: HashSchema });
export const ReferenceDimensionsSchema = z.strictObject({
  a02Target: z.json().optional(),
  generatorParams: z.record(z.string(), z.json()).optional(),
  /** K8: from B's hash-pinned equivalents input (CV2-05a6), never from A's record. */
  equivalentProduct: z
    .strictObject({
      name: TextSchema,
      url: WebUrlSchema,
      sourceKind: TextSchema,
      dimensions: DimensionsSchema,
      evidenceSha256: HashSchema,
    })
    .optional(),
  references: z
    .array(
      z.strictObject({
        kind: ReferenceKindSchema,
        values: PartialDimensionsSchema,
        name: TextSchema.optional(),
        url: WebUrlSchema.optional(),
        sourceKind: TextSchema.optional(),
      }),
    )
    .max(4),
});
/**
 * CV2-16d1-lite: the `opening` block of a door or window record (`renoda-fixture`, role `opening`, category `kapi` or
 * `pencere`). `type` and `operation` are what the importer writes to `product_opening_specs`; `nominal` is the clear
 * opening the name advertises ("90x210") while `dimensions` stays the OUTER size the 50-A fit uses.
 *
 * CV2-16d1 glass contract: `glassMeshes` (field name kept for schema stability; renaming is a separate change) holds the sorted
 * MATERIAL names of the glass primitives, a glass primitive being one whose material name starts with `Glass` (case-sensitive,
 * the same rule as web `glassMaterial.ts`; the regenerated GLBs have one mesh `Cube` whose glass is a primitive with material
 * `Glass`). `materialNames` lists every material name of the file. Both are measured from the GLB, never from the openings file.
 * `nominal` is also the clear passage written to `product_opening_specs.clear_width/clear_height`.
 * `sillHeight`, `slideDepth` and `stackHint` feed the other 16d0a columns (DOOR: sill 0; SLIDING only: slide depth, stack hint).
 * `slideMode` (CV2-16g1b, SLIDING only) feeds `slide_mode`; for SURFACE the `nominal` size is the hole the leaf overhangs.
 */
export const OPENING_TYPES = ['DOOR', 'WINDOW'] as const;
export const OPENING_OPERATIONS = [
  'SINGLE_LEAF',
  'DOUBLE_LEAF',
  'SLIDING',
  'FIXED',
  'TILT_TURN',
] as const;
/**
 * CV2-16g1b-1a-i: how a SLIDING product moves; mirrors the database enum `OpeningSlideMode`. SURFACE = barn leaf on a wall rail
 * (it overhangs its hole), POCKET = slides into the wall, IN_FRAME = sliding unit in its own frame.
 */
export const OPENING_SLIDE_MODES = ['SURFACE', 'POCKET', 'IN_FRAME'] as const;
export type OpeningSlideMode = (typeof OPENING_SLIDE_MODES)[number];
export const OpeningBlockSchema = z.strictObject({
  type: z.enum(OPENING_TYPES),
  operation: z.enum(OPENING_OPERATIONS),
  nominal: z.strictObject({
    width: z.number().positive().finite(),
    height: z.number().positive().finite(),
  }),
  glazed: z.boolean(),
  glassMeshes: z.array(IdSchema).max(32),
  materialNames: z.array(IdSchema).max(64),
  sillHeight: z.number().nonnegative().finite().optional(),
  slideDepth: z.number().positive().max(0.3).optional(),
  stackHint: z.enum(['LEFT', 'RIGHT']).optional(),
  slideMode: z.enum(OPENING_SLIDE_MODES).optional(),
});
export type OpeningBlock = z.infer<typeof OpeningBlockSchema>;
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
  information: z.array(RecordInformationSchema).max(64).optional(),
  selectionExclusion: z.strictObject({ revision: z.literal(2), reason: TextSchema }).optional(),
  sourcePhotos: z
    .array(
      z.strictObject({
        sourceUrl: WebUrlSchema,
        licenceId: TextSchema,
        author: TextSchema,
        changes: TextSchema.optional(),
      }),
    )
    .optional(),
  nameTr: TextSchema.optional(),
  /** CV2-05f: reviewed display name for a record whose source title is wrong (pinned side file); the gate still blocks brand tokens in the derived `publicName`. */
  publicNameOverride: TextSchema.optional(),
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
  /** CV2-16d1-lite: door/window facts (only `renoda-fixture` records of the `kapi` and `pencere` leaves). */
  opening: OpeningBlockSchema.optional(),
  /** CV2-05a5 C7: declared origin policy, bound to its A-04 receipt. */
  originPolicy: z
    .strictObject({ policy: z.literal('editor_bbox_bottom_center'), a04ReceiptSha256: HashSchema })
    .optional(),
  /** CV2-05a5 C3: A-09 provenance, preserved verbatim with re-hashed digests. */
  referenceDimensions: ReferenceDimensionsSchema.optional(),
  modifications: z
    .array(z.strictObject({ kind: CodeSchema, receipt: SourceRefSchema, note: TextSchema }))
    .max(32)
    .optional(),
  receipts: z
    .strictObject({
      a01: SourceRefSchema.optional(),
      a03: z.array(SourceRefSchema).max(32),
      a04: SourceRefSchema.optional(),
      a06: SourceRefSchema.optional(),
      visualLedger: SourceRefSchema.optional(),
      /** S2: the record's own re-hashed render receipt that carries the front evidence. */
      frontView: SourceRefSchema.optional(),
    })
    .optional(),
  sourceArtifacts: z
    .array(z.strictObject({ path: TextSchema, sha256: HashSchema, kind: CodeSchema }))
    .max(1024)
    .optional(),
  /** SAM input photo: public credit only, never published or fetched (CV2-05a5 §1.4, C5). */
  photoProvenance: z
    .strictObject({
      sourceUrl: z.url({ protocol: /^https$/ }),
      licenceId: TextSchema,
      author: TextSchema,
      changes: TextSchema,
      paintedInputRetained: z.literal(false),
    })
    .optional(),
  mobileMissingReason: z
    .enum(['BOUNDS_DRIFT', 'MOBILE_DERIVATIVE_FAILED', 'NOT_PRODUCED'])
    .optional(),
  /** A's original status reason codes (CV2-05a5 C9), preserved for the report. */
  sourceReasons: z.array(CodeSchema).max(64).optional(),
  /** Record-level adapter findings that block admission; the gate reports each one as a reason. */
  blockers: z.array(CodeSchema).max(64).optional(),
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
const SelectionExclusionSchema = z.strictObject({
  source: SourceSchema,
  modelId: IdSchema,
  reason: TextSchema.optional(),
});
export const SelectionSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    revision: TextSchema,
    sourceArtifacts: z.array(ArtifactSchema).min(1),
    records: z.array(z.strictObject({ source: SourceSchema, modelId: IdSchema })),
    policy: z
      .discriminatedUnion('revision', [
        z.strictObject({
          revision: z.literal(2),
          reason: TextSchema,
          excluded: z.array(SelectionExclusionSchema),
        }),
        /** CV2-05a5 C2: committed explicit revision over a hash-pinned base selection. */
        z.strictObject({
          revision: z.literal(3),
          reason: TextSchema,
          base: z.strictObject({ revision: TextSchema, sha256: HashSchema }),
          expectedCounts: z.strictObject({
            abo: z.number().int().nonnegative(),
            'renoda-fixture': z.number().int().nonnegative(),
            'renoda-sam3d': z.number().int().nonnegative(),
          }),
          changes: z
            .array(
              z.strictObject({
                source: SourceSchema,
                modelId: IdSchema,
                change: z.enum(['add', 'drop']),
                reason: TextSchema,
              }),
            )
            .min(1),
          excluded: z.array(SelectionExclusionSchema),
        }),
      ])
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
