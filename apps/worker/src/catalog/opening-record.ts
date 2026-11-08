/**
 * CV2-16d1 (spec section 2.1): the pure record side of the `renoda-fixture` opening loader. Everything here is derived from
 * MEASURED facts of the GLB (names, bounds), never from the openings file's declared sizes, and from the reviewed expectation of
 * `OPENING_FIXTURE_SET`. No file, network or database access, so it is unit-tested with synthetic facts.
 *
 * Reusable by the later G1/G2 waves: nothing here is tied to the eight legacy models except the name tables, which fail closed
 * (`opening_name_unmapped`) so a new style must be added deliberately.
 */
import {
  AXIS_MAPPING,
  isGlassMaterialName,
  OPENING_CATEGORY_TYPE,
  type AssetFacts,
  type CatalogRecord,
  type Dimensions,
  type ImageFacts,
  type OpeningBlock,
  type OpeningFixtureExpectation,
} from '@keyif/catalog-manifest';

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (values: readonly string[]) => [...new Set(values)].sort(byName);

/**
 * The `opening` block from the measured facts of the primary GLB. The glass contract: `glassMeshes` is the sorted list of MATERIAL
 * names of the glass primitives (material name starts with `Glass`, case-sensitive); `glazed` is whether there is at least one and
 * must equal the reviewed expectation (`opening_glass_expectation`). `materialNames` is every material of the file.
 */
export function buildOpeningBlock(
  expected: OpeningFixtureExpectation,
  facts: Pick<AssetFacts, 'materialNames' | 'primitiveMaterialNames'>,
): OpeningBlock {
  if (!facts.materialNames || !facts.primitiveMaterialNames)
    throw new Error('opening_facts_names_missing');
  const glassMeshes = sortedUnique(facts.primitiveMaterialNames.filter(isGlassMaterialName));
  const glazed = glassMeshes.length > 0;
  if (glazed !== expected.glazed) throw new Error('opening_glass_expectation');
  const materialNames = sortedUnique(facts.materialNames);
  if (materialNames.length === 0) throw new Error('opening_material_names_missing');
  return {
    type: OPENING_CATEGORY_TYPE[expected.category]!,
    operation: expected.operation,
    nominal: { width: expected.nominal.width, height: expected.nominal.height },
    glazed,
    glassMeshes,
    materialNames,
    sillHeight: expected.sillHeight,
  };
}

/** Outer size of the model: the measured bounds, rounded to 0.1 mm (x = width, y = height, z = depth). */
export function measuredOuterSize(bounds: AssetFacts['bounds']): Dimensions {
  const round = (n: number) => Math.round(n * 10_000) / 10_000;
  return {
    width: round(bounds.max[0] - bounds.min[0]),
    height: round(bounds.max[1] - bounds.min[1]),
    depth: round(bounds.max[2] - bounds.min[2]),
  };
}

/** The per-record numbers printed in the freeze report: z extents with z = 0 at the wall centre, x centre, y min. */
export function measuredOpeningFacts(modelId: string, bounds: AssetFacts['bounds']) {
  return {
    modelId,
    bounds,
    zMin: bounds.min[2],
    zMax: bounds.max[2],
    xCentre: (bounds.min[0] + bounds.max[0]) / 2,
    yMin: bounds.min[1],
  };
}

const DOOR_STYLE: Readonly<Record<string, string>> = Object.freeze({
  flat: 'Düz',
  panel2: '2 Panel',
  panel6: '6 Panel',
  glazed: 'Camlı',
});
const DOOR_FINISH: Readonly<Record<string, string>> = Object.freeze({
  oak: 'Meşe Desenli',
  anthracite: 'Antrasit',
  white: 'Beyaz Lake',
});
const WINDOW_STYLE: Readonly<Record<string, string>> = Object.freeze({
  balcony: 'PVC Balkon Kapısı',
  double: 'PVC Çift Kanatlı Pencere',
  single: 'PVC Tek Kanatlı Pencere',
});
/**
 * Turkish public name from the reviewed `params` and the nominal size ("Beyaz Lake 2 Panel Oda Kapısı 90x210"); no brand token.
 * An unknown style or finish fails closed so a new look is a reviewed table change.
 */
export function openingNameTr(
  kind: 'door' | 'window',
  params: Record<string, unknown>,
  nominal: { width: number; height: number },
  originalKind?: string,
): string {
  const size = `${Math.round(nominal.width * 100)}x${Math.round(nominal.height * 100)}`;
  const style = String(params.style);
  if (kind === 'window' || originalKind === 'window') {
    if (!Object.hasOwn(WINDOW_STYLE, style)) throw new Error('opening_name_unmapped');
    return `${WINDOW_STYLE[style]} ${size}`;
  }
  const finish = String(params.finish);
  if (!Object.hasOwn(DOOR_STYLE, style) || !Object.hasOwn(DOOR_FINISH, finish))
    throw new Error('opening_name_unmapped');
  // "Düz" is the plain slab: the finish carries the name.
  const look = style === 'flat' ? '' : ` ${DOOR_STYLE[style]}`;
  return `${DOOR_FINISH[finish]}${look} Oda Kapısı ${size}`;
}

export interface OpeningRecordInput {
  modelId: string;
  familyKey: string;
  expected: OpeningFixtureExpectation;
  nameTr: string;
  fixtureKind: string;
  /** The role-table role (`opening`) of the category. */
  role: 'opening';
  primary: AssetFacts;
  mobile: AssetFacts;
  images: (Omit<ImageFacts, 'licence'> & { licence: NonNullable<ImageFacts['licence']> })[];
  modelProvenance: NonNullable<CatalogRecord['modelProvenance']>;
  scaleEvidenceSha256: string;
  /** The `fix_openings.py` receipt of this asset (path + `receiptSha256`) and a one-line description of its transform. */
  receipt: { path: string; sha256: string; note: string };
}

/** The full record (before the gate): measured outer size, the opening block, the receipt in `modifications[]`. */
export function buildOpeningRecord(input: OpeningRecordInput): CatalogRecord {
  const dimensions = measuredOuterSize(input.primary.bounds);
  return {
    source: 'renoda-fixture',
    familyKey: input.familyKey,
    modelId: input.modelId,
    selectedSeed: true,
    status: 'ok',
    categorySlug: input.expected.category,
    role: input.role,
    mount: 'wall',
    privateSourceName: input.modelId,
    nameTr: input.nameTr,
    dimensions,
    axisMapping: AXIS_MAPPING,
    scaleBasis: {
      kind: 'generator_params',
      values: dimensions,
      axisOrder: AXIS_MAPPING,
      evidenceSha256: input.scaleEvidenceSha256,
    },
    sourceMetadata: { mount: 'opening', fixtureKind: input.fixtureKind },
    facts: 'inspected',
    primary: input.primary,
    mobile: input.mobile,
    images: input.images,
    modelProvenance: input.modelProvenance,
    opening: buildOpeningBlock(input.expected, input.primary),
    modifications: [
      {
        kind: 'reorigin_trim',
        receipt: { path: input.receipt.path, sha256: input.receipt.sha256 },
        note: input.receipt.note,
      },
    ],
  };
}
