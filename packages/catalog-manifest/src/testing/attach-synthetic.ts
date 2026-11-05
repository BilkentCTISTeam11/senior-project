/**
 * Test-only synthetic input of the CV2-05v-6b family-attach planner. Every identity, digest and size is invented; nothing is derived
 * from the real ABO data. `synthAttach` builds families of any size/mount/axis, their content facts, labels and a snapshot in which
 * every anchor is bound, ACTIVE and APPROVED (the healthy state), plus the knobs the tests need to break one thing at a time.
 */
import type { CategoryRoles } from '../schema';
import { sha256 } from '../identity';
import type { SeedImportDefaults } from '../seed-import';
import { uuid5 } from '../seed-import';
import type {
  AttachFamilyInput,
  AttachFamilySnapshot,
  AttachMemberSource,
  AttachSnapshot,
  AttachWave,
  VariantLabelsFile,
  VariantLabelsMember,
} from '../family-attach-types';
import { familySortOrder } from '../family-attach-inputs';
import type { AttachPlanInput } from '../family-attach';
import type { VariantAxis, VariantMount } from '../variant-labels';

export const SYN_CATEGORY = {
  floor: 'sehpa',
  wall: 'duvar-rafi',
  both: 'kutu-sepet',
} as const;
export const SYN_DEFAULTS: SeedImportDefaults = {
  schemaVersion: 1,
  revision: 'synthetic',
  note: 'synthetic',
  priceRoundingTry: 50,
  leaves: {
    sehpa: { fixtureType: 'NONE', priceTry: { min: 500, max: 5000 } },
    'duvar-rafi': { fixtureType: 'NONE', priceTry: { min: 300, max: 2000 } },
    'kutu-sepet': { fixtureType: 'NONE', priceTry: { min: 200, max: 1500 } },
    'tavan-lambasi': { fixtureType: 'PENDANT', priceTry: { min: 400, max: 4000 } },
  },
  vendors: [
    {
      slug: 'synthetic-abo',
      name: 'Synthetic ABO',
      email: 'abo@renoda.invalid',
      sources: ['abo'],
      description: 'synthetic',
    },
    {
      slug: 'synthetic-renoda',
      name: 'Synthetic Renoda',
      email: 'renoda@renoda.invalid',
      sources: ['renoda-fixture', 'renoda-sam3d'],
      description: 'synthetic',
    },
  ],
};
export const SYN_ROLES: CategoryRoles = {
  sehpa: { role: 'object', mounts: ['floor'], defaultMount: 'floor', originRules: {} },
  'duvar-rafi': { role: 'object', mounts: ['wall'], defaultMount: 'wall', originRules: {} },
  'kutu-sepet': {
    role: 'object',
    mounts: ['floor', 'wall'],
    defaultMount: 'floor',
    originRules: {},
  },
  'tavan-lambasi': {
    role: 'object',
    mounts: ['ceiling'],
    defaultMount: 'ceiling',
    originRules: {},
  },
};
export const SYN_RULES: AttachSnapshot['placementRules'] = {
  sehpa: ['FLOOR'],
  'duvar-rafi': ['WALL'],
  'kutu-sepet': ['FLOOR', 'WALL'],
  'tavan-lambasi': ['CEILING'],
};
const COLOURS: Array<[string, string, string | null]> = [
  ['Siyah', '#111111', 'siyah'],
  ['Beyaz', '#f5f5f5', 'beyaz'],
  ['Gri', '#808080', 'gri'],
  ['Mavi', '#1f4e9e', null],
  ['Yeşil', '#2e7d32', null],
  ['Kırmızı', '#c62828', null],
  ['Sarı', '#f9d71c', null],
  ['Turuncu', '#ef6c00', null],
];

export const SYN_INPUTS = {
  manifestsSha256: sha256('manifests'),
  registrySha256: sha256('registry'),
  reportSha256: sha256('report'),
  gateSha256: sha256('gate'),
  selectionR4BulkSha256: sha256('selection-r4-bulk'),
  selectionR4FamiliesSha256: sha256('selection-r4-families'),
  variantLabelsSha256: sha256('variant-labels'),
  defaultsSha256: sha256('defaults'),
  categoryRolesSha256: sha256('category-roles'),
};

export interface SynthFamilySpec {
  /** Number of models including the anchor (>= 1). */
  members: number;
  wave?: AttachWave;
  category?: keyof typeof SYN_CATEGORY | string;
  anchorMount?: VariantMount;
  /** Mount per sibling (index 0 = first sibling); default: the anchor's. */
  siblingMounts?: VariantMount[];
  /** Sibling indexes whose label is the photo chip `Seçenek n`. */
  chips?: number[];
  /** Sibling indexes held (`label_indistinguishable`); must also be in `chips`. */
  held?: number[];
  /** Width factor per sibling (default 1: same size). */
  scale?: number[];
  axis?: VariantAxis;
}
export interface SynthFamily {
  family: AttachFamilyInput;
  members: AttachMemberSource[];
  labels: VariantLabelsMember[];
  /** Healthy snapshot rows of this family (anchor bound, ACTIVE, APPROVED, no family row yet). */
  snapshot: AttachFamilySnapshot;
  anchorProductId: string;
  category: string;
  name: string;
}

const hex = (n: number) => sha256(`syn-family-${n}`).slice(0, 32);
export const synthProductKey = (n: number) => `abo:family:${hex(n)}`;
export const synthModelKey = (n: number, i: number) =>
  `abo:model:S${String(n).padStart(5, '0')}M${String(i).padStart(2, '0')}`;
export const synthVendorId = 'syn-vendor-0001';
export const anchorProductIdOf = (productKey: string) => uuid5(productKey);

export function synthFamily(n: number, spec: SynthFamilySpec): SynthFamily {
  const productKey = synthProductKey(n);
  const category =
    spec.category !== undefined
      ? ((SYN_CATEGORY as Record<string, string>)[spec.category] ?? spec.category)
      : SYN_CATEGORY.floor;
  const anchorMount: VariantMount =
    spec.anchorMount ?? (category === 'duvar-rafi' ? 'wall' : 'floor');
  const keys = Array.from({ length: spec.members }, (_, i) => synthModelKey(n, i));
  const anchor = keys[0]!;
  const order = familySortOrder(anchor, keys);
  const sortedKeys = [...keys].sort((a, b) => order.get(a)! - order.get(b)!);
  const sources = keys.map((modelKey, i): AttachMemberSource => {
    const sibling = i - 1;
    const mount = i === 0 ? anchorMount : (spec.siblingMounts?.[sibling] ?? anchorMount);
    const scale = i === 0 ? 1 : (spec.scale?.[sibling] ?? 1);
    const modelId = modelKey.slice('abo:model:'.length);
    const licence = {
      id: 'CC-BY-4.0',
      termsUrl: 'https://creativecommons.org/licenses/by/4.0/',
      attribution: 'Amazon.com, CC-BY-4.0',
      changes: 'synthetic',
      author: 'Amazon.com',
      sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
    };
    return {
      modelKey,
      modelId,
      productKey,
      upstreamItemId: modelId,
      categorySlug: category,
      mount,
      dimensions: { width: 0.8 * scale, depth: 0.5, height: 0.6 },
      scaleEvidence: 'synthetic',
      primary: {
        sha256: sha256(`${modelKey}:primary`),
        bytes: 1000 + i,
        triangles: 1200,
        bounds: { min: [-0.4, 0, -0.25], max: [0.4, 0.6, 0.25] },
      },
      mobile: { sha256: sha256(`${modelKey}:mobile`), bytes: 500 + i },
      images: [1, 2].map((k) => ({
        sha256: sha256(`${modelKey}:image:${k}`),
        bytes: 100 + k,
        width: 1200,
        height: 1200,
        role: 'catalogue_photo',
        ext: 'jpg' as const,
        contentType: 'image/jpeg' as const,
        licence,
      })),
      licence: { model: licence, generator: null, appearance: null, photoProvenance: null },
      recordSha256: sha256(`${modelKey}:record`),
    };
  });
  const labels = sortedKeys.map((modelKey): VariantLabelsMember => {
    const i = keys.indexOf(modelKey);
    const sibling = i - 1;
    const sortOrder = order.get(modelKey)!;
    const mount = sources[i]!.mount;
    const chip = i > 0 && (spec.chips?.includes(sibling) ?? false);
    const [colour, colourHex, facetToken] = COLOURS[sortOrder % COLOURS.length]!;
    const axis = spec.axis ?? 'COLOUR';
    const phrase =
      i > 0 && mount !== anchorMount
        ? { floor: 'Zemin', wall: 'Duvara monte', ceiling: 'Tavana monte', surface: 'Yüzey üstü' }[
            mount
          ]
        : null;
    const base = sortOrder >= COLOURS.length ? `${colour} ${sortOrder}` : colour;
    const word = i === 0 ? base : `${base}${phrase ? ` · ${phrase}` : ''}`;
    return {
      modelKey,
      label: chip ? (phrase ? `Seçenek ${sortOrder} · ${phrase}` : `Seçenek ${sortOrder}`) : word,
      axis: chip ? 'OTHER' : axis,
      colourHex: chip || !axis.includes('COLOUR') ? null : colourHex,
      facetToken: chip ? null : facetToken,
      materialKeys: [],
      sortOrder,
      photoChip: chip,
      held: i > 0 && (spec.held?.includes(sibling) ?? false),
    };
  });
  const name = `Synthetic Article ${n}`;
  const anchorProductId = anchorProductIdOf(productKey);
  return {
    family: {
      productKey,
      anchor,
      members: [...keys].sort(),
      wave: spec.wave ?? 'new',
    },
    members: sources,
    labels,
    snapshot: {
      sourceProductId: uuid5(`source:${productKey}`),
      anchorModelKeys: [anchor],
      anchor: {
        productId: anchorProductId,
        status: 'ACTIVE',
        deleted: false,
        takenDown: false,
        vendorId: synthVendorId,
        vendorStatus: 'APPROVED',
        kind: 'OBJECT',
        isBundle: false,
        categorySlug: category,
        name,
      },
      family: null,
    },
    anchorProductId,
    category,
    name,
  };
}

export interface SynthOptions {
  snapshot?: Partial<AttachSnapshot>;
  /** Mutate a family's snapshot rows before the snapshot is assembled. */
  tweak?: (family: SynthFamily, index: number) => void;
}
/** Assembles a plan input; the healthy snapshot binds every anchor and (when `bindSiblings`) listed siblings. */
export function synthAttach(
  specs: readonly SynthFamilySpec[],
  options: SynthOptions = {},
): {
  input: AttachPlanInput;
  families: SynthFamily[];
  labelsFile: VariantLabelsFile;
} {
  const families = specs.map((spec, i) => synthFamily(i + 1, spec));
  families.forEach((f, i) => options.tweak?.(f, i));
  const boundModels: Record<
    string,
    { sourceProductKey: string; productId: string; recordSha256: string }
  > = {};
  const snapshotFamilies: Record<string, AttachFamilySnapshot> = {};
  for (const f of families) {
    snapshotFamilies[f.family.productKey] = f.snapshot;
    const anchor = f.members[0]!;
    boundModels[anchor.modelKey] = {
      sourceProductKey: f.family.productKey,
      productId: f.anchorProductId,
      recordSha256: anchor.recordSha256,
    };
  }
  const labelsFile: VariantLabelsFile = {
    schemaVersion: 1,
    revision: 'synthetic',
    derivation: { familiesSha256: SYN_INPUTS.selectionR4FamiliesSha256 },
    families: [...families]
      .sort((a, b) => (a.family.productKey < b.family.productKey ? -1 : 1))
      .map((f) => ({ productKey: f.family.productKey, members: f.labels })),
  };
  const snapshot: AttachSnapshot = {
    categories: {
      sehpa: { leaf: true, active: true },
      'duvar-rafi': { leaf: true, active: true },
      'kutu-sepet': { leaf: true, active: true },
      'tavan-lambasi': { leaf: true, active: true },
    },
    placementRules: SYN_RULES,
    vendorFreePlan: true,
    families: snapshotFamilies,
    boundModels,
    productIds: [],
    productSlugs: [],
    familyIds: [],
    ...options.snapshot,
  };
  return {
    families,
    labelsFile,
    input: {
      inputs: SYN_INPUTS,
      families: families.map((f) => f.family),
      members: families.flatMap((f) => f.members),
      labels: labelsFile,
      defaults: SYN_DEFAULTS,
      roles: SYN_ROLES,
      snapshot,
    },
  };
}

/** Provenance entry of sibling `siblingIndex` (0-based among the siblings) as an attach would have bound it. */
export function boundSibling(
  f: SynthFamily,
  siblingIndex: number,
  over: { recordSha256?: string; sourceProductKey?: string; productId?: string } = {},
): Record<string, { sourceProductKey: string; productId: string; recordSha256: string }> {
  const src = f.members[siblingIndex + 1]!;
  return {
    [src.modelKey]: {
      sourceProductKey: over.sourceProductKey ?? f.family.productKey,
      productId: over.productId ?? uuid5(`${src.modelKey}:product`),
      recordSha256: over.recordSha256 ?? src.recordSha256,
    },
  };
}
/** The input with a patched snapshot (a new object; the original is untouched). */
export function withSnapshot(
  input: AttachPlanInput,
  patch: Partial<AttachSnapshot>,
): AttachPlanInput {
  return { ...input, snapshot: { ...input.snapshot!, ...patch } };
}
/** The input with `entries` added to the provenance models of its snapshot. */
export function withBound(
  input: AttachPlanInput,
  ...entries: Array<
    Record<string, { sourceProductKey: string; productId: string; recordSha256: string }>
  >
): AttachPlanInput {
  return withSnapshot(input, {
    boundModels: Object.assign({}, input.snapshot!.boundModels, ...entries),
  });
}
/** The input with one family's snapshot rows replaced. */
export function withFamilySnapshot(
  input: AttachPlanInput,
  productKey: string,
  patch: (row: AttachFamilySnapshot) => AttachFamilySnapshot,
): AttachPlanInput {
  return withSnapshot(input, {
    families: {
      ...input.snapshot!.families,
      [productKey]: patch(input.snapshot!.families[productKey]!),
    },
  });
}
