/**
 * CV2-05v-6b: the pure family-attach planner (wave 2 spec 9.2-9.3).
 *
 * A "family" is an anchor model (already imported by the seed or by wave 1) plus its siblings. Planning decides, per sibling, whether a
 * new `Product` that is a member of the anchor's `ProductFamily` must be created, is already there, waits, or is wrong:
 *
 *   CREATE | NOOP | CONFLICT(code) | STAGED(code) | BLOCK(code)      family: ATTACH | NOOP | STAGED | CONFLICT | BLOCK
 *
 * It also packs the CREATE work into chunks (a stratified canary first, whole families of at most 500 new products after it, waves never
 * mixed) and derives the upload plan. No file, network, database or storage access: the snapshot is an argument and the worker does
 * all I/O (05v-6c). Everything is deterministic and the digest `planSha256` covers every input digest and every class.
 *
 * Exported through the `@keyif/catalog-manifest/family-attach` subpath only (its dependencies embed the seed data, like `seed-import`).
 */
import { byteCompare, sha256, stableJson } from './identity';
import type { CategoryRoles } from './schema';
import {
  ANCHOR_TYPES,
  GLB_CONTENT_TYPE,
  seedCategorySlug,
  seedObjectKeys,
  seedProductDefaults,
  uuid5,
  type SeedImportDefaults,
  type SeedObject,
} from './seed-import';
import {
  ATTACH_WAVES,
  AttachMemberSourceSchema,
  CANARY_MAX_FAMILIES,
  CANARY_MAX_PRODUCTS,
  CHUNK_MAX_PRODUCTS,
  EMPTY_ATTACH_SNAPSHOT,
  MEMBER_CODES,
  FAMILY_ATTACH_MAX_MEMBERS,
  FamilyAttachPlanSchema,
  type AttachChunk,
  type AttachFamilyInput,
  type AttachMemberSource,
  type AttachPlanFamily,
  type AttachPlanMember,
  type AttachSnapshot,
  type AttachWave,
  type FamilyAttachPlan,
  type FamilyClass,
  type MemberClass,
  type VariantLabelsFile,
  type VariantLabelsMember,
} from './family-attach-types';
import { familySortOrder } from './family-attach-inputs';
import {
  deriveFamilyPrice,
  deriveSiblingName,
  deriveSiblingSlug,
  MOUNT_PHRASE_TR,
} from './variant-labels';

const MOUNT_PHRASES: ReadonlySet<string> = new Set(Object.values(MOUNT_PHRASE_TR));
/** The mount phrases among the ` · `-separated segments of a label (whole segments only). */
const mountPhrasesOf = (label: string): string[] =>
  label.split(' · ').filter((segment) => MOUNT_PHRASES.has(segment));

export * from './family-attach-types';
export * from './family-attach-inputs';

/* ------------------------------------------------------------------ input */

export interface AttachPlanInput {
  /** Digests of the verified inputs (`VerifiedAttachInputs.hashes`). */
  inputs: FamilyAttachPlan['inputs'];
  /** The frozen families file with the wave of each family; single-model families are skipped (wave 1 owns them). */
  families: readonly AttachFamilyInput[];
  /** Content facts of every model of the multi-model families, anchors included. */
  members: readonly AttachMemberSource[];
  labels: VariantLabelsFile;
  defaults: SeedImportDefaults;
  roles: CategoryRoles;
  snapshot?: AttachSnapshot;
  /** Stage output for a member whose mobile file the worker still derives: modelKey -> sha256/bytes. */
  derivedMobile?: Readonly<Record<string, { sha256: string; bytes: number }>>;
}

/* ------------------------------------------------------------- identities */

/** `uuid5(productKey + ':family')` (spec 9.3). */
export const attachFamilyId = (productKey: string): string => uuid5(`${productKey}:family`);
/** `uuid5(modelKey + ':product')`: a sibling product is named by its own model (the anchor keeps the seed's `uuid5(productKey)`). */
export const attachProductId = (modelKey: string): string => uuid5(`${modelKey}:product`);

type StageCode =
  | 'family_not_bound'
  | 'anchor_withdrawn'
  | 'anchor_inactive'
  | 'anchor_not_object'
  | 'family_category_diverged';

/* ---------------------------------------------------------------- planner */

interface Draft {
  src: AttachMemberSource;
  lab: VariantLabelsMember;
  productId: string;
  assetId: string;
  imageIds: string[];
  mountDiffers: boolean;
  class: MemberClass;
  code: string | null;
  desired: AttachPlanMember['desired'];
}

/**
 * Pure plan of the wave-2 attach. Throws a stable-code `Error` for a STOP (exit 2 before any write): `anchor_mismatch:<productKey>`
 * (the side file's anchor differs from the provenance anchor), `attach_member_source_missing`, `attach_labels_missing`,
 * `attach_input_invalid`. BLOCK and CONFLICT are classes of the plan, not exceptions.
 */
export function planFamilyAttach(input: AttachPlanInput): FamilyAttachPlan {
  const inputs = FamilyAttachPlanSchema.shape.inputs.parse(input.inputs);
  const snapshot = input.snapshot ?? EMPTY_ATTACH_SNAPSHOT;
  const derived = input.derivedMobile ?? {};

  const sources = new Map<string, AttachMemberSource>();
  for (const raw of input.members) {
    const source = AttachMemberSourceSchema.parse(raw);
    if (sources.has(source.modelKey)) throw new Error('attach_input_invalid');
    sources.set(source.modelKey, source);
  }
  const labelsOf = new Map(
    input.labels.families.map(
      (f) => [f.productKey, new Map(f.members.map((m) => [m.modelKey, m] as const))] as const,
    ),
  );
  const families = [...input.families].sort((a, b) => byteCompare(a.productKey, b.productKey));
  if (new Set(families.map((f) => f.productKey)).size !== families.length)
    throw new Error('attach_input_invalid');

  // 1. Anchor authority (rev 2 7.1): for an already bound productKey the anchor is the model of that source product. A different
  //    side-file anchor stops the WHOLE plan before anything is classified.
  for (const family of families) {
    const snap = snapshot.families[family.productKey];
    if (
      snap &&
      snap.sourceProductId !== null &&
      snap.anchorModelKeys.length === 1 &&
      snap.anchorModelKeys[0] !== family.anchor
    )
      throw new Error(`anchor_mismatch:${family.productKey}`);
  }

  const usedProductIds = new Set<string>();
  const usedSlugs = new Set<string>();
  // Defence in depth (review 6b): "a product exists" is the union of every list of the snapshot that names a product, so a snapshot that
  // forgets a sibling in `productIds` but lists it as a provenance model, a family member row or an anchor still cannot plan a second CREATE.
  const existingIds = new Set<string>(snapshot.productIds);
  for (const bound of Object.values(snapshot.boundModels)) existingIds.add(bound.productId);
  for (const row of Object.values(snapshot.families)) {
    if (row.anchor) existingIds.add(row.anchor.productId);
    for (const member of row.family?.members ?? []) existingIds.add(member.productId);
  }
  const existingSlugs = new Set(snapshot.productSlugs);
  const existingFamilyIds = new Set(snapshot.familyIds);
  let skippedSingle = 0;
  const planned: AttachPlanFamily[] = [];

  for (const family of families) {
    if (family.members.length < 2) {
      skippedSingle += 1;
      continue;
    }
    const labels = labelsOf.get(family.productKey);
    if (!labels) throw new Error('attach_labels_missing');
    const anchorSrc = sources.get(family.anchor);
    if (!anchorSrc) throw new Error('attach_member_source_missing');
    if (anchorSrc.productKey !== family.productKey) throw new Error('attach_input_invalid');
    const order = familySortOrder(family.anchor, family.members);
    const snap = snapshot.families[family.productKey];
    const anchorSnap = snap?.anchor ?? null;
    const expectedCategory = seedCategorySlug(
      family.productKey,
      anchorSrc.categorySlug,
      input.defaults,
    );

    // 2. Family-level stage (the anchor is not (yet) a usable anchor).
    let stage: StageCode | null = null;
    if (!snap || snap.sourceProductId === null || snap.anchorModelKeys.length !== 1 || !anchorSnap)
      stage = 'family_not_bound';
    else if (anchorSnap.deleted || anchorSnap.takenDown || anchorSnap.vendorStatus !== 'APPROVED')
      stage = 'anchor_withdrawn';
    else if (anchorSnap.status !== 'ACTIVE') stage = 'anchor_inactive';
    else if (anchorSnap.kind !== 'OBJECT' || anchorSnap.isBundle) stage = 'anchor_not_object';
    else if (anchorSnap.categorySlug !== expectedCategory) stage = 'family_category_diverged';

    // 3. Family rows (only meaningful for a bound anchor).
    const familyRow = snap?.family ?? null;
    let familyConflict: string | null = null;
    if (anchorSnap && familyRow) {
      if (familyRow.vendorId !== anchorSnap.vendorId) familyConflict = 'family_vendor_mismatch';
      else if (!familyRow.members.some((m) => m.productId === anchorSnap.productId))
        familyConflict = 'family_anchor_not_member';
    } else if (anchorSnap && !familyRow && existingFamilyIds.has(attachFamilyId(family.productKey)))
      familyConflict = 'family_id_taken';
    const familyId =
      stage === 'family_not_bound' || anchorSnap === null
        ? null
        : (familyRow?.familyId ?? attachFamilyId(family.productKey));
    const anchorLab = labels.get(family.anchor);
    if (!anchorLab) throw new Error('attach_labels_missing');

    const keys = [...family.members]
      .filter((k) => k !== family.anchor)
      .sort((a, b) => order.get(a)! - order.get(b)!);
    const drafts: Draft[] = [];
    for (const modelKey of keys) {
      const src = sources.get(modelKey);
      const lab = labels.get(modelKey);
      if (!src) throw new Error('attach_member_source_missing');
      if (!lab) throw new Error('attach_labels_missing');
      if (src.productKey !== family.productKey) throw new Error('attach_input_invalid');
      const bound = Object.hasOwn(snapshot.boundModels, modelKey)
        ? snapshot.boundModels[modelKey]
        : undefined;
      const productId = bound?.productId ?? attachProductId(modelKey);
      const mountDiffers = src.mount !== anchorSrc.mount;
      const draft: Draft = {
        src,
        lab,
        productId,
        assetId: uuid5(`${modelKey}:asset:1`),
        imageIds: src.images.map((image) => uuid5(`${modelKey}:image:${image.sha256}`)),
        mountDiffers,
        class: 'CREATE',
        code: null,
        desired: null,
      };
      const set = (cls: MemberClass, code: string | null) => {
        draft.class = cls;
        draft.code = code;
        return draft;
      };
      drafts.push(draft);

      // 4a. A bound model decides by its binding, whatever the anchor's state (published siblings are untouched).
      if (bound) {
        if (bound.sourceProductKey !== family.productKey) set('CONFLICT', 'member_foreign_binding');
        else if (bound.recordSha256 !== src.recordSha256) set('CONFLICT', 'member_changed');
        else set('NOOP', null);
        continue;
      }
      // 4b. Not bound: waits, then static BLOCKs, then database collisions.
      if (lab.held) {
        set('STAGED', 'label_indistinguishable');
        continue;
      }
      if (stage) {
        set('STAGED', stage);
        continue;
      }
      const category = Object.hasOwn(snapshot.categories, expectedCategory)
        ? snapshot.categories[expectedCategory]
        : undefined;
      const anchorType = ANCHOR_TYPES[src.mount];
      const rule = Object.hasOwn(snapshot.placementRules, expectedCategory)
        ? snapshot.placementRules[expectedCategory]
        : undefined;
      const concreteMobile =
        src.mobile ?? (Object.hasOwn(derived, modelKey) ? derived[modelKey]! : null);
      if (!category || !category.leaf || !category.active) {
        set('BLOCK', 'category_unusable');
        continue;
      }
      if (!snapshot.vendorFreePlan) {
        set('BLOCK', 'plan_vendor_free_missing');
        continue;
      }
      if (!rule) {
        set('BLOCK', 'placement_rule_missing');
        continue;
      }
      // CV2-12 F4 / spec 9.3: the sibling's OWN mount must be admitted (database rule OR the reviewed role table), exactly like the seed.
      if (
        !rule.includes(anchorType) &&
        !input.roles[expectedCategory]?.mounts.includes(src.mount)
      ) {
        set('BLOCK', 'placement_anchor_not_allowed');
        continue;
      }
      if (!concreteMobile) {
        set('BLOCK', 'mobile_derivation_pending');
        continue;
      }
      // Owner Q9: a mount-differing member's label names exactly its own mount, and a member with the anchor's mount names none (the labels
      // file is derived from the same pinned mounts): a missing, an extra or a wrong phrase is a BLOCK.
      const phrases = mountPhrasesOf(lab.label);
      if (mountDiffers && phrases.length === 0) {
        set('BLOCK', 'label_mount_missing');
        continue;
      }
      if (
        (!mountDiffers && phrases.length > 0) ||
        (mountDiffers && (phrases.length !== 1 || phrases[0] !== MOUNT_PHRASE_TR[src.mount]))
      ) {
        set('BLOCK', 'label_mount_wrong');
        continue;
      }
      let price: number;
      let name: string;
      try {
        const importPrice = seedProductDefaults(
          family.productKey,
          expectedCategory,
          input.defaults,
        ).price;
        price = deriveFamilyPrice(
          { importPrice, dims: anchorSrc.dimensions },
          { dims: src.dimensions },
          {
            anchorMount: anchorSrc.mount,
            memberMount: src.mount,
            step: input.defaults.priceRoundingTry,
            band: input.defaults.leaves[expectedCategory]!.priceTry,
          },
        );
        name = deriveSiblingName(anchorSnap!.name, lab.label);
      } catch (error) {
        // A helper that rejects one member's facts blocks that member with its reason code; it does not abort the plan of the other families.
        const code = error instanceof Error ? error.message : '';
        if ((MEMBER_CODES.BLOCK as readonly string[]).includes(code)) {
          set('BLOCK', code);
          continue;
        }
        throw error;
      }
      const slug = deriveSiblingSlug(name, modelKey);
      if (existingIds.has(productId) || usedProductIds.has(productId)) {
        set('CONFLICT', 'id_taken');
        continue;
      }
      if (existingSlugs.has(slug) || usedSlugs.has(slug)) {
        set('CONFLICT', 'slug_taken');
        continue;
      }
      if (familyConflict) {
        set('CONFLICT', familyConflict);
        continue;
      }
      usedProductIds.add(productId);
      usedSlugs.add(slug);
      const ids = {
        productKey: family.productKey,
        modelKey,
        productId,
        assetId: draft.assetId,
        imageIds: draft.imageIds,
      };
      const keysOf = seedObjectKeys(
        ids,
        src.images.map((i) => i.ext),
      );
      draft.desired = {
        slug,
        name,
        price,
        categorySlug: expectedCategory,
        anchorType,
        fixtureType: input.defaults.leaves[expectedCategory]!.fixtureType,
        width: src.dimensions.width,
        depth: src.dimensions.depth,
        height: src.dimensions.height,
        objectKeys: keysOf,
      };
    }

    // 5. Family-level BLOCKs over the members that would be created: size after the attach, duplicate labels.
    const creates = drafts.filter((d) => d.class === 'CREATE');
    const afterIds = new Set<string>(familyRow?.members.map((m) => m.productId) ?? []);
    if (anchorSnap) afterIds.add(anchorSnap.productId);
    for (const d of creates) afterIds.add(d.productId);
    const membersAfter = creates.length > 0 ? afterIds.size : 0;
    if (creates.length > 0 && afterIds.size > FAMILY_ATTACH_MAX_MEMBERS) {
      for (const d of creates) {
        d.class = 'BLOCK';
        d.code = 'family_too_large';
        d.desired = null;
      }
    } else if (creates.length > 0) {
      const byLabel = new Map<string, Set<string>>();
      const add = (label: string, productId: string) =>
        byLabel.set(label, (byLabel.get(label) ?? new Set()).add(productId));
      for (const m of familyRow?.members ?? []) add(m.label, m.productId);
      if (anchorSnap && !familyRow) add(anchorLab.label, anchorSnap.productId);
      for (const d of creates) add(d.lab.label, d.productId);
      for (const d of creates) {
        if ((byLabel.get(d.lab.label)?.size ?? 0) > 1) {
          d.class = 'BLOCK';
          d.code = 'variant_label_collision';
          d.desired = null;
        }
      }
    }
    const members: AttachPlanMember[] = drafts.map((d) => ({
      modelKey: d.src.modelKey,
      modelId: d.src.modelId,
      productId: d.productId,
      assetId: d.assetId,
      imageIds: d.imageIds,
      label: d.lab.label,
      axis: d.lab.axis,
      colourHex: d.lab.colourHex,
      colours: d.lab.facetToken === null ? [] : [d.lab.facetToken],
      sortOrder: d.lab.sortOrder,
      isDefault: false as const,
      mount: d.src.mount,
      mountDiffers: d.mountDiffers,
      photoChip: d.lab.photoChip,
      class: d.class,
      code: d.code,
      recordSha256: d.src.recordSha256,
      desired: d.class === 'CREATE' ? d.desired : null,
    }));
    const classes = new Set(members.map((m) => m.class));
    const familyClass: FamilyClass = classes.has('BLOCK')
      ? 'BLOCK'
      : classes.has('CONFLICT')
        ? 'CONFLICT'
        : classes.has('CREATE')
          ? 'ATTACH'
          : classes.has('STAGED')
            ? 'STAGED'
            : 'NOOP';
    const familyCode =
      familyClass === 'ATTACH' || familyClass === 'NOOP'
        ? null
        : (members.find((m) => m.class === familyClass)?.code ?? null);
    // The family row and the anchor's membership are written only by an ATTACH family whose anchor has no family yet.
    const writesFamily = familyClass === 'ATTACH' && anchorSnap !== null && familyRow === null;
    planned.push({
      productKey: family.productKey,
      wave: family.wave,
      anchorModelKey: family.anchor,
      anchorProductId: stage === 'family_not_bound' ? null : (anchorSnap?.productId ?? null),
      vendorId: stage === 'family_not_bound' ? null : (anchorSnap?.vendorId ?? null),
      familyId,
      createdFamily: writesFamily,
      anchorMember:
        writesFamily && anchorSnap !== null
          ? {
              productId: anchorSnap.productId,
              label: anchorLab.label,
              axis: anchorLab.axis,
              colourHex: anchorLab.colourHex,
              sortOrder: 0 as const,
              isDefault: true as const,
            }
          : null,
      class: familyClass,
      code: familyCode,
      membersAfter,
      created: familyClass === 'ATTACH' ? members.filter((m) => m.class === 'CREATE').length : 0,
      chunk: null,
      members,
    });
  }

  // 6. Chunks: only ATTACH families are packed.
  const attach = planned.filter((f) => f.class === 'ATTACH');
  const { chunks, canary } = packChunks(
    attach,
    input.labels,
    (productKey) => sources.get(families.find((f) => f.productKey === productKey)!.anchor)!.mount,
    planned.some((f) => f.members.some((m) => m.class === 'NOOP')),
  );
  const chunkOf = new Map<string, number>();
  for (const chunk of chunks) for (const key of chunk.families) chunkOf.set(key, chunk.index);
  const families_ = planned.map((family): AttachPlanFamily => ({
    ...family,
    chunk: chunkOf.get(family.productKey) ?? null,
  }));

  // 7. Upload plan: the objects of the CREATE members of ATTACH families.
  const sourceOf = (modelKey: string) => sources.get(modelKey)!;
  const upload = new Map<string, SeedObject>();
  for (const family of families_) {
    if (family.class !== 'ATTACH') continue;
    for (const member of family.members) {
      if (member.class !== 'CREATE') continue;
      const src = sourceOf(member.modelKey);
      const keys = member.desired!.objectKeys;
      const mobile = src.mobile ?? derived[member.modelKey]!;
      const objects: SeedObject[] = [
        {
          key: keys.primary,
          sha256: src.primary.sha256,
          bytes: src.primary.bytes,
          contentType: GLB_CONTENT_TYPE,
        },
        {
          key: keys.mobile,
          sha256: mobile.sha256,
          bytes: mobile.bytes,
          contentType: GLB_CONTENT_TYPE,
        },
        ...src.images.map((image, i) => ({
          key: keys.images[i]!,
          sha256: image.sha256,
          bytes: image.bytes,
          contentType: image.contentType,
        })),
      ];
      for (const object of objects) upload.set(object.key, object);
    }
  }
  const uploadPlan = [...upload.values()].sort((a, b) => byteCompare(a.key, b.key));

  // 8. Counts.
  const counts: FamilyAttachPlan['counts'] = {
    families: { ATTACH: 0, NOOP: 0, STAGED: 0, CONFLICT: 0, BLOCK: 0 },
    members: { CREATE: 0, NOOP: 0, STAGED: 0, CONFLICT: 0, BLOCK: 0 },
    codes: {},
    mountDiffers: { members: 0, create: 0 },
    createInUnpackedFamilies: 0,
    withheldAnchorInactive: 0,
    skippedSingleModelFamilies: skippedSingle,
    waves: { seeded: { families: 0, create: 0 }, new: { families: 0, create: 0 } },
  };
  for (const family of families_) {
    counts.families[family.class] += 1;
    const packed = family.class === 'ATTACH';
    for (const member of family.members) {
      // `counts.members.CREATE` is what an apply would create: CREATE members of packed (ATTACH) families only. CREATE members of a
      // BLOCK/CONFLICT family stay in the plan with their desired rows (so the operator can see them) but are counted apart.
      if (member.class === 'CREATE' && !packed) counts.createInUnpackedFamilies += 1;
      else counts.members[member.class] += 1;
      if (member.code) {
        const key = `${member.class}:${member.code}`;
        counts.codes[key] = (counts.codes[key] ?? 0) + 1;
      }
      if (member.code === 'anchor_inactive') counts.withheldAnchorInactive += 1;
      if (member.mountDiffers) {
        counts.mountDiffers.members += 1;
        if (member.class === 'CREATE' && packed) counts.mountDiffers.create += 1;
      }
    }
    if (family.class === 'ATTACH') {
      counts.waves[family.wave].families += 1;
      counts.waves[family.wave].create += family.created;
    }
  }
  const codes: Record<string, number> = {};
  for (const key of Object.keys(counts.codes).sort(byteCompare)) codes[key] = counts.codes[key]!;
  counts.codes = codes;

  const body = {
    schemaVersion: 1 as const,
    inputs,
    families: families_,
    counts,
    chunks,
    canary,
    uploadPlan,
    uploadPlanSha256: sha256(stableJson(uploadPlan)),
  };
  return FamilyAttachPlanSchema.parse({ ...body, planSha256: sha256(stableJson(body)) });
}

/** Exit code of a plan as the CLI reports it (spec 9.3): BLOCK 2, CONFLICT 3, else 0 (STAGED is reported, not an error). */
export function attachPlanExitCode(plan: FamilyAttachPlan): 0 | 2 | 3 {
  if (plan.counts.families.BLOCK > 0 || plan.counts.members.BLOCK > 0) return 2;
  if (plan.counts.families.CONFLICT > 0 || plan.counts.members.CONFLICT > 0) return 3;
  return 0;
}

/* -------------------------------------------------------------- chunking */

type Packable = Pick<AttachPlanFamily, 'productKey' | 'members'>;
const hashKey = (productKey: string) => sha256(productKey);

/**
 * Strata of a family (spec 9.3 / B5): its axis class (the shared axis of its word-label members, `OTHER` when it has none), `photo` for a
 * family with a photo-chip member to create, the import mount of its anchor and of every member to create, and `mountDiffers` when a
 * member to create has another mount than its anchor's.
 */
export function familyStrata(
  family: Packable,
  labels: VariantLabelsFile,
  anchorMount: string,
): Set<string> {
  const lab = labels.families.find((f) => f.productKey === family.productKey);
  const word = lab?.members.find((m) => !m.photoChip);
  const strata = new Set<string>([`axis:${word?.axis ?? 'OTHER'}`, `mount:${anchorMount}`]);
  const creates = family.members.filter((m) => m.class === 'CREATE');
  if (creates.some((m) => m.photoChip)) strata.add('photo');
  for (const m of creates) {
    strata.add(`mount:${m.mount}`);
    if (m.mountDiffers) strata.add('mountDiffers');
  }
  return strata;
}

function packChunks(
  attach: readonly AttachPlanFamily[],
  labels: VariantLabelsFile,
  anchorMountOf: (productKey: string) => string,
  alreadyRun: boolean,
): { chunks: AttachChunk[]; canary: FamilyAttachPlan['canary'] } {
  const byWave = new Map<AttachWave, AttachPlanFamily[]>(
    ATTACH_WAVES.map((wave) => [wave, attach.filter((f) => f.wave === wave)]),
  );
  const firstWave = ATTACH_WAVES.find((w) => byWave.get(w)!.length > 0) ?? null;
  const raw: Array<{ wave: AttachWave; canary: boolean; families: AttachPlanFamily[] }> = [];
  let canary: FamilyAttachPlan['canary'] = {
    alreadyRun,
    wave: null,
    families: 0,
    created: 0,
    covered: [],
    uncovered: [],
  };
  const chosen = new Set<string>();
  // A resume plan (some sibling is already attached, i.e. the canary chunk has been applied) carves no new canary: the remaining
  // families are packed in ordinary chunks of the first wave and then of the second.
  if (firstWave && !alreadyRun) {
    const candidates = [...byWave.get(firstWave)!].sort(
      (a, b) =>
        byteCompare(hashKey(a.productKey), hashKey(b.productKey)) ||
        byteCompare(a.productKey, b.productKey),
    );
    const strata = new Map(
      candidates.map((f) => [f.productKey, familyStrata(f, labels, anchorMountOf(f.productKey))]),
    );
    const all = new Set<string>([...strata.values()].flatMap((s) => [...s]));
    const covered = new Set<string>();
    const picked: AttachPlanFamily[] = [];
    let products = 0;
    const fits = (f: AttachPlanFamily) =>
      picked.length < CANARY_MAX_FAMILIES && products + f.created <= CANARY_MAX_PRODUCTS;
    // greedy cover: the candidate that adds the most uncovered strata, ties in sha256(productKey) order
    for (;;) {
      let best: { family: AttachPlanFamily; gain: number } | null = null;
      for (const f of candidates) {
        if (chosen.has(f.productKey) || !fits(f)) continue;
        const gain = [...strata.get(f.productKey)!].filter((s) => !covered.has(s)).length;
        if (gain > 0 && (best === null || gain > best.gain)) best = { family: f, gain };
      }
      if (!best) break;
      chosen.add(best.family.productKey);
      picked.push(best.family);
      products += best.family.created;
      for (const s of strata.get(best.family.productKey)!) covered.add(s);
    }
    // fill up in sha256(productKey) order
    for (const f of candidates) {
      if (chosen.has(f.productKey) || !fits(f)) continue;
      chosen.add(f.productKey);
      picked.push(f);
      products += f.created;
    }
    picked.sort((a, b) => byteCompare(a.productKey, b.productKey));
    raw.push({ wave: firstWave, canary: true, families: picked });
    canary = {
      alreadyRun,
      wave: firstWave,
      families: picked.length,
      created: products,
      covered: [...covered].sort(byteCompare),
      uncovered: [...all].filter((s) => !covered.has(s)).sort(byteCompare),
    };
  }
  for (const wave of ATTACH_WAVES) {
    const rest = byWave
      .get(wave)!
      .filter((f) => !chosen.has(f.productKey))
      .sort((a, b) => byteCompare(a.productKey, b.productKey));
    let current: AttachPlanFamily[] = [];
    let size = 0;
    for (const f of rest) {
      if (current.length > 0 && size + f.created > CHUNK_MAX_PRODUCTS) {
        raw.push({ wave, canary: false, families: current });
        current = [];
        size = 0;
      }
      current.push(f);
      size += f.created;
    }
    if (current.length > 0) raw.push({ wave, canary: false, families: current });
  }
  const chunks = raw.map((chunk, index): AttachChunk => ({
    index,
    of: raw.length,
    wave: chunk.wave,
    canary: chunk.canary,
    families: chunk.families.map((f) => f.productKey),
    created: chunk.families.reduce((n, f) => n + f.created, 0),
  }));
  return { chunks, canary };
}
