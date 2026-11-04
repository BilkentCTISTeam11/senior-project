/**
 * CV2-05v-6b: shared types, constants and schemas of the wave-2 family-attach planner (wave 2 spec, section 9). Pure; no I/O.
 *
 * "Attach" is a separate plan/apply path from the seed import: a sibling model of a family becomes an ordinary `Product` that is a
 * member of its anchor's `ProductFamily`. The planner itself is `family-attach.ts`; the verified-input side is
 * `family-attach-inputs.ts`; both import from here so neither imports the other.
 */
import { z } from 'zod';
import { assertBulkRun2PinShape, BULK_REVIEWED_PINS, BULK_RUN2_PINS } from './a09-additions';
import { HashSchema } from './schema';
import { FIXTURE_TYPES, SEED_KEY_PATTERN, type SeedAnchor } from './seed-import';
import { VARIANT_AXES, type VariantAxis } from './variant-labels';

/* -------------------------------------------------------------- constants */

/** A family never has more members than this, counted AFTER the attach (spec 9.3 `family_too_large`). */
export const FAMILY_ATTACH_MAX_MEMBERS = 40;
/** Chunk 0 is a stratified canary of at most this many families and new products (spec 9.3 / B5). */
export const CANARY_MAX_FAMILIES = 25;
export const CANARY_MAX_PRODUCTS = 100;
/** Every other chunk holds whole families up to this many new products. */
export const CHUNK_MAX_PRODUCTS = 500;
/** `seeded` = the anchor is one of the 267 seeded models (the 717-sibling sub-wave); `new` = the family comes with wave 1. */
export const ATTACH_WAVES = ['seeded', 'new'] as const;
export type AttachWave = (typeof ATTACH_WAVES)[number];

export const MEMBER_CLASSES = ['CREATE', 'NOOP', 'CONFLICT', 'STAGED', 'BLOCK'] as const;
export type MemberClass = (typeof MEMBER_CLASSES)[number];
/** Family class (spec 9.3): ATTACH (at least one CREATE), NOOP, STAGED, CONFLICT; BLOCK added so a family with a BLOCK member is never packed. */
export const FAMILY_CLASSES = ['ATTACH', 'NOOP', 'STAGED', 'CONFLICT', 'BLOCK'] as const;
export type FamilyClass = (typeof FAMILY_CLASSES)[number];

/** Codes the planner can put on a member (spec 9.3 table). */
export const MEMBER_CODES = {
  CONFLICT: [
    'member_changed',
    'member_foreign_binding',
    'id_taken',
    'slug_taken',
    'family_id_taken',
    'family_vendor_mismatch',
    'family_anchor_not_member',
  ],
  STAGED: [
    'family_not_bound',
    'anchor_withdrawn',
    'anchor_inactive',
    'anchor_not_object',
    'family_category_diverged',
    'label_indistinguishable',
  ],
  BLOCK: [
    'family_too_large',
    'variant_label_collision',
    'price_area_invalid',
    'placement_anchor_not_allowed',
    'placement_rule_missing',
    'category_unusable',
    'plan_vendor_free_missing',
    'mobile_derivation_pending',
    'label_mount_missing',
    'label_mount_wrong',
    'price_base_invalid',
    'price_step_invalid',
    'price_band_invalid',
    'price_result_invalid',
    'sibling_name_anchor_empty',
    'sibling_name_label_invalid',
    'sibling_name_too_long',
  ],
} as const;

/* ------------------------------------------------------------------ pins */

/**
 * Reviewed pins of the attach inputs (spec 9.2). The run-2 shas and the r4 and sibling pins are the bulk pins (P1, P2 of CV2-05f2d); the variant
 * labels are a wave-2 deliverable and stay `null`, so `assertAttachPinsSet` / `verifyAttachInputs` still fail closed (`bulk_pins_unset`) until a
 * reviewed commit fills them.
 */
export interface FamilyAttachPins {
  /** Run-2 `manifests.json`, `registry.json` and `report.json` (the report carries the gate and the `bulk` block). */
  manifestsSha256: string | null;
  registrySha256: string | null;
  reportSha256: string | null;
  /** `sibling_of_seeded.json` (the bulk pin of the same name). */
  siblingOfSeededSha256: string | null;
  selectionR4BulkSha256: string | null;
  selectionR4FamiliesSha256: string | null;
  /** `variant-labels-r1.json`. */
  variantLabelsSha256: string | null;
  /** sha256 of the run-1 `report.json` the families file was derived from (`derivation.dryRunReportSha256`). */
  dryRunReportSha256: string | null;
}
export const FAMILY_ATTACH_PINS: Readonly<FamilyAttachPins> = Object.freeze({
  // CV2-05f3-0 (Q8): the run-2 shas are the single `BULK_RUN2_PINS`, shared with the wave-1 importer.
  manifestsSha256: BULK_RUN2_PINS.manifestsSha256,
  registrySha256: BULK_RUN2_PINS.registrySha256,
  reportSha256: BULK_RUN2_PINS.reportSha256,
  // CV2-05f2d P1: the sibling list and the frozen r4 files are the bulk pins, one place each (as `BULK_IMPORT_PINS`). The variant labels are a wave-2 deliverable.
  siblingOfSeededSha256: BULK_REVIEWED_PINS.siblingOfSeededSha256,
  selectionR4BulkSha256: BULK_REVIEWED_PINS.selectionR4BulkSha256,
  selectionR4FamiliesSha256: BULK_REVIEWED_PINS.selectionR4FamiliesSha256,
  variantLabelsSha256: null,
  dryRunReportSha256: BULK_RUN2_PINS.dryRunReportSha256,
});
/** Throws `bulk_pins_unset` unless every pin is a sha256 hex string (fail closed before any input is read). */
export function assertAttachPinsSet(pins: FamilyAttachPins = FAMILY_ATTACH_PINS): void {
  assertBulkRun2PinShape();
  for (const value of Object.values(pins))
    if (!HashSchema.safeParse(value).success) throw new Error('bulk_pins_unset');
}

/* ---------------------------------------------------------- labels file */

const ModelKey = z.string().regex(/^abo:model:[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/);
const ProductKey = z.string().regex(/^abo:family:[a-f0-9]{32}$/);
const MaterialKey = z.string().regex(/^[a-z_]+$/);
/**
 * `variant-labels-r1.json`: per family and member the public option label, axis, swatch colour and flags (spec section 8 "Output").
 * No source text. Members are listed by `sortOrder` (anchor 0, the others by `byteCompare(modelId)` over the WHOLE frozen family),
 * which is what keeps a later partial attach stable.
 */
export const VariantLabelsFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string().min(1).max(200),
  derivation: z.strictObject({ familiesSha256: HashSchema }),
  families: z.array(
    z.strictObject({
      productKey: ProductKey,
      members: z
        .array(
          z.strictObject({
            modelKey: ModelKey,
            label: z.string().min(1).max(200),
            axis: z.enum(VARIANT_AXES),
            colourHex: z
              .string()
              .regex(/^#[0-9a-f]{6}$/)
              .nullable(),
            facetToken: z.string().min(1).max(60).nullable(),
            materialKeys: z.array(MaterialKey).max(2),
            sortOrder: z.number().int().min(0).max(39),
            photoChip: z.boolean(),
            held: z.boolean(),
          }),
        )
        .min(1)
        .max(FAMILY_ATTACH_MAX_MEMBERS),
    }),
  ),
});
export type VariantLabelsFile = z.infer<typeof VariantLabelsFileSchema>;
export type VariantLabelsMember = VariantLabelsFile['families'][number]['members'][number];

/* --------------------------------------------------------- member source */

const LicenceBlock = z.strictObject({
  id: z.string().min(1),
  termsUrl: z.string().min(1),
  attribution: z.string().min(1),
  changes: z.string().min(1),
  author: z.string().min(1),
  sourceUrl: z.string().min(1),
});
const AssetObject = z.strictObject({
  sha256: HashSchema,
  bytes: z.number().int().positive(),
});
/**
 * What the planner needs to know about ONE model of a family (anchor or sibling), derived from a verified manifest record by
 * `attachMemberSources`. Content facts only: object KEYS are the planner's (per sibling product id), never copied from the manifest.
 * Private ABO names are not part of it.
 */
export const AttachMemberSourceSchema = z.strictObject({
  modelKey: ModelKey,
  modelId: z.string().min(1),
  productKey: ProductKey,
  upstreamItemId: z.string().nullable(),
  /** The category in the manifest record (provenance only; a created sibling takes its ANCHOR's category). */
  categorySlug: z.string().min(1),
  mount: z.enum(['floor', 'wall', 'ceiling', 'surface']),
  dimensions: z.strictObject({
    width: z.number().positive(),
    depth: z.number().positive(),
    height: z.number().positive(),
  }),
  scaleEvidence: z.string().min(1),
  primary: AssetObject.extend({
    triangles: z.number().int().nonnegative(),
    bounds: z.strictObject({
      min: z.tuple([z.number(), z.number(), z.number()]),
      max: z.tuple([z.number(), z.number(), z.number()]),
    }),
  }),
  /** `null` while the worker still has to derive the mobile file (`stage`); then `derivedMobile` of the plan input must name it. */
  mobile: AssetObject.nullable(),
  images: z
    .array(
      AssetObject.extend({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        role: z.string().min(1),
        ext: z.enum(['jpg', 'png', 'webp']),
        contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
        licence: LicenceBlock,
      }),
    )
    .min(1)
    .max(8),
  licence: z.strictObject({
    model: LicenceBlock,
    generator: z
      .strictObject({ name: z.string(), endpoint: z.string().optional(), termsUrl: z.string() })
      .nullable(),
    appearance: z.string().nullable(),
    photoProvenance: z
      .strictObject({
        sourceUrl: z.string(),
        licenceId: z.string(),
        author: z.string(),
        changes: z.string(),
        paintedInputRetained: z.literal(false),
      })
      .nullable(),
  }),
  /** `sha256(stableJson(record))` of the FULL manifest record (the seed's `recordSha256`); `NOOP` iff equal to the bound one. */
  recordSha256: HashSchema,
});
export type AttachMemberSource = z.infer<typeof AttachMemberSourceSchema>;

/* -------------------------------------------------------------- snapshot */

/** The anchor product as the target database has it now (the planner never reads the anchor's manifest name or price). */
export interface AttachAnchorSnapshot {
  productId: string;
  /** `products.status` (`ACTIVE`, `INACTIVE`, ...). */
  status: string;
  deleted: boolean;
  takenDown: boolean;
  vendorId: string;
  /** `vendor_profiles.status` (`APPROVED` ...). */
  vendorStatus: string;
  /** `products.kind` and `is_bundle` (05v-6c): a family member must be an OBJECT that is not a bundle, else the deferred 05v-1 trigger would fail the chunk at COMMIT. */
  kind: string;
  isBundle: boolean;
  /** The anchor's live category slug. */
  categorySlug: string;
  /** The anchor's live public name (a created sibling's name is `deriveSiblingName(name, label)`). */
  name: string;
}
export interface AttachFamilyRow {
  familyId: string;
  vendorId: string;
  /** All member rows of this family, whoever created them. */
  members: ReadonlyArray<{
    productId: string;
    label: string;
    sortOrder: number;
    isDefault: boolean;
  }>;
}
export interface AttachFamilySnapshot {
  /** The bound source product of the family key (`catalog_source_products`), null when wave 1 has not imported the anchor yet. */
  sourceProductId: string | null;
  /**
   * `model_key` of every model whose `product_id` is the source product's `product_id` (the anchor model). Exactly one in a healthy
   * state; none or several is an ambiguous binding (`family_not_bound`).
   */
  anchorModelKeys: readonly string[];
  anchor: AttachAnchorSnapshot | null;
  /** The family row that contains the anchor product, with all its members; null when the anchor has no family yet. */
  family: AttachFamilyRow | null;
}
/**
 * Read-only description of the target (produced by the worker `attachSnapshot` in 05v-6c, same read-only-session and `FOR SHARE`
 * conventions as the seed snapshot).
 */
export interface AttachSnapshot {
  categories: Readonly<Record<string, { leaf: boolean; active: boolean }>>;
  /** Allowed anchors per category from `category_placement_rules`. */
  placementRules: Readonly<Record<string, readonly SeedAnchor[]>>;
  vendorFreePlan: boolean;
  /** Per family productKey. A missing entry means "not bound". */
  families: Readonly<Record<string, AttachFamilySnapshot>>;
  /** Provenance models of every batch, by model key. */
  boundModels: Readonly<
    Record<string, { sourceProductKey: string; productId: string; recordSha256: string }>
  >;
  /** Existing product ids / slugs / family ids that a created row could collide with (bound or not). */
  productIds: readonly string[];
  productSlugs: readonly string[];
  familyIds: readonly string[];
}
export const EMPTY_ATTACH_SNAPSHOT: AttachSnapshot = Object.freeze({
  categories: Object.freeze({}),
  placementRules: Object.freeze({}),
  vendorFreePlan: false,
  families: Object.freeze({}),
  boundModels: Object.freeze({}),
  productIds: Object.freeze([]),
  productSlugs: Object.freeze([]),
  familyIds: Object.freeze([]),
});

/* ------------------------------------------------------------- plan shape */

const AnchorTypeSchema = z.enum(['FLOOR', 'WALL', 'CEILING', 'SURFACE']);
const ObjectSchema = z.strictObject({
  key: z.string().regex(SEED_KEY_PATTERN),
  sha256: HashSchema,
  bytes: z.number().int().positive(),
  contentType: z.string().min(1),
});
/** What an apply writes for a CREATE member (spec 9.3 "Per member"); null for every other class. */
export const AttachDesiredSchema = z.strictObject({
  slug: z.string().min(1),
  name: z.string().min(1).max(120),
  price: z.number().int().positive(),
  categorySlug: z.string().min(1),
  anchorType: AnchorTypeSchema,
  fixtureType: z.enum(FIXTURE_TYPES),
  width: z.number().positive(),
  depth: z.number().positive(),
  height: z.number().positive(),
  objectKeys: z.strictObject({
    primary: z.string(),
    mobile: z.string(),
    images: z.array(z.string()).min(1),
  }),
});
export const AttachPlanMemberSchema = z.strictObject({
  modelKey: ModelKey,
  modelId: z.string().min(1),
  /** From provenance for a bound model (any text id), else `uuid5(modelKey + ':product')`. */
  productId: z.string().min(1),
  assetId: z.string().uuid(),
  imageIds: z.array(z.string().uuid()).min(1),
  label: z.string().min(1),
  axis: z.enum(VARIANT_AXES),
  colourHex: z.string().nullable(),
  colours: z.array(z.string()),
  sortOrder: z.number().int().min(1),
  isDefault: z.literal(false),
  mount: z.enum(['floor', 'wall', 'ceiling', 'surface']),
  /** Owner Q9: the import mount differs from the anchor's. Information, not an issue. */
  mountDiffers: z.boolean(),
  photoChip: z.boolean(),
  class: z.enum(MEMBER_CLASSES),
  code: z.string().nullable(),
  recordSha256: HashSchema,
  desired: AttachDesiredSchema.nullable(),
});
export const AttachPlanFamilySchema = z.strictObject({
  productKey: ProductKey,
  wave: z.enum(ATTACH_WAVES),
  anchorModelKey: ModelKey,
  /** The bound anchor product, null while the family is not bound (`family_not_bound`). */
  anchorProductId: z.string().nullable(),
  vendorId: z.string().nullable(),
  familyId: z.string().min(1).nullable(),
  /** This batch creates the family row (and the `catalog_source_families` row). */
  createdFamily: z.boolean(),
  /** The anchor's membership row to insert (default member, sort order 0); null when the anchor is already a member. */
  anchorMember: z
    .strictObject({
      productId: z.string(),
      label: z.string().min(1),
      axis: z.enum(VARIANT_AXES),
      colourHex: z.string().nullable(),
      sortOrder: z.literal(0),
      isDefault: z.literal(true),
    })
    .nullable(),
  class: z.enum(FAMILY_CLASSES),
  code: z.string().nullable(),
  /** Members of the family after this attach (existing rows, the anchor and the CREATE members); 0 when nothing is created. */
  membersAfter: z.number().int().nonnegative(),
  created: z.number().int().nonnegative(),
  /** Index into `chunks`; null for a family that is not packed (not ATTACH). */
  chunk: z.number().int().nonnegative().nullable(),
  members: z.array(AttachPlanMemberSchema),
});
export const AttachChunkSchema = z.strictObject({
  index: z.number().int().nonnegative(),
  of: z.number().int().positive(),
  wave: z.enum(ATTACH_WAVES),
  canary: z.boolean(),
  families: z.array(ProductKey),
  created: z.number().int().nonnegative(),
});
const CountMap = z.record(z.string(), z.number().int().nonnegative());
export const FamilyAttachPlanSchema = z.strictObject({
  schemaVersion: z.literal(1),
  inputs: z.strictObject({
    manifestsSha256: HashSchema,
    registrySha256: HashSchema,
    reportSha256: HashSchema,
    gateSha256: HashSchema,
    selectionR4BulkSha256: HashSchema,
    selectionR4FamiliesSha256: HashSchema,
    variantLabelsSha256: HashSchema,
    defaultsSha256: HashSchema,
    categoryRolesSha256: HashSchema,
  }),
  families: z.array(AttachPlanFamilySchema),
  counts: z.strictObject({
    /** Families with at least two models that the plan looked at. */
    families: z.strictObject({
      ATTACH: z.number().int().nonnegative(),
      NOOP: z.number().int().nonnegative(),
      STAGED: z.number().int().nonnegative(),
      CONFLICT: z.number().int().nonnegative(),
      BLOCK: z.number().int().nonnegative(),
    }),
    /** Sibling members per class. */
    members: z.strictObject({
      CREATE: z.number().int().nonnegative(),
      NOOP: z.number().int().nonnegative(),
      STAGED: z.number().int().nonnegative(),
      CONFLICT: z.number().int().nonnegative(),
      BLOCK: z.number().int().nonnegative(),
    }),
    /** `<CLASS>:<code>` -> members. */
    codes: CountMap,
    mountDiffers: z.strictObject({
      members: z.number().int().nonnegative(),
      create: z.number().int().nonnegative(),
    }),
    /** CREATE members of BLOCK/CONFLICT families: planned but never applied (not in `members.CREATE`, chunks or the upload plan). */
    createInUnpackedFamilies: z.number().int().nonnegative(),
    /** New siblings held back because their anchor is INACTIVE (OD-3). */
    withheldAnchorInactive: z.number().int().nonnegative(),
    /** Single-model families: nothing to attach, not part of the plan. */
    skippedSingleModelFamilies: z.number().int().nonnegative(),
    waves: z.strictObject({
      seeded: z.strictObject({
        families: z.number().int().nonnegative(),
        create: z.number().int().nonnegative(),
      }),
      new: z.strictObject({
        families: z.number().int().nonnegative(),
        create: z.number().int().nonnegative(),
      }),
    }),
  }),
  chunks: z.array(AttachChunkSchema),
  /** Which strata chunk 0 covers (B5). */
  canary: z.strictObject({
    /** True when a sibling is already attached anywhere (a NOOP member exists): the canary has been run, so this (resume) plan carves none. */
    alreadyRun: z.boolean(),
    wave: z.enum(ATTACH_WAVES).nullable(),
    families: z.number().int().nonnegative(),
    created: z.number().int().nonnegative(),
    covered: z.array(z.string()),
    /** Strata present in the first wave that the 25-family / 100-product cap could not fit. */
    uncovered: z.array(z.string()),
  }),
  /** Environment-independent: `{key, sha256, bytes, contentType}`, sorted by key, CREATE members of ATTACH families only. */
  uploadPlan: z.array(ObjectSchema),
  uploadPlanSha256: HashSchema,
  /** Covers everything above, classes included; no URLs, no environment-specific numbers. */
  planSha256: HashSchema,
});
export type FamilyAttachPlan = z.infer<typeof FamilyAttachPlanSchema>;
export type AttachPlanFamily = z.infer<typeof AttachPlanFamilySchema>;
export type AttachPlanMember = z.infer<typeof AttachPlanMemberSchema>;
export type AttachChunk = z.infer<typeof AttachChunkSchema>;

/** A family as the frozen `selection-r4-families.json` names it, plus its wave. */
export interface AttachFamilyInput {
  productKey: string;
  /** `abo:model:<id>` of the anchor (the families file's anchor). */
  anchor: string;
  /** All members, anchor included, sorted (byte order). */
  members: readonly string[];
  wave: AttachWave;
}
export type { VariantAxis };
