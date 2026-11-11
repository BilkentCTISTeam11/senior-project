/**
 * CV2-21 step 21a0 (spec section 3.5, N3): the frozen `modelKey -> CurtainType` map of the 33 live G3a curtains.
 *
 * One constant module with two consumers: the migration `20261110140000_product_curtain_type` (its 33 backfill literals are
 * asserted equal to this map by a test) and the importer (`insertRecord` writes the spec row of a G3a textile record from it).
 * The type is NEVER stored in the frozen sources, receipts or manifest, so no pinned digest changes (sources `7ea442da...`, overlay,
 * manifest, upload plan).
 *
 * Mapping by the look of the asset (`G3A_LOOK_FACTS[look].layer`): `santuk-tul` and `kruse-tul` are SHEER (15), `keten-fon` and
 * `kadife-fon` are DRAPE (18). No G3a product is BLACKOUT. The key is `planIdentity`'s `${source}:model:${modelId}`.
 */
export type CurtainTypeName = 'SHEER' | 'DRAPE' | 'BLACKOUT';

export const CURTAIN_TYPES_G3A: Readonly<Record<string, CurtainTypeName>> = Object.freeze({
  'renoda-fixture:model:perde-kadife-fon-bordo-140': 'DRAPE',
  'renoda-fixture:model:perde-kadife-fon-bordo-200': 'DRAPE',
  'renoda-fixture:model:perde-kadife-fon-bordo-280': 'DRAPE',
  'renoda-fixture:model:perde-kadife-fon-gri-140': 'DRAPE',
  'renoda-fixture:model:perde-kadife-fon-gri-200': 'DRAPE',
  'renoda-fixture:model:perde-kadife-fon-gri-280': 'DRAPE',
  'renoda-fixture:model:perde-kadife-fon-zumrut-140': 'DRAPE',
  'renoda-fixture:model:perde-kadife-fon-zumrut-200': 'DRAPE',
  'renoda-fixture:model:perde-kadife-fon-zumrut-280': 'DRAPE',
  'renoda-fixture:model:perde-keten-fon-acik-gri-140': 'DRAPE',
  'renoda-fixture:model:perde-keten-fon-acik-gri-200': 'DRAPE',
  'renoda-fixture:model:perde-keten-fon-acik-gri-280': 'DRAPE',
  'renoda-fixture:model:perde-keten-fon-antrasit-140': 'DRAPE',
  'renoda-fixture:model:perde-keten-fon-antrasit-200': 'DRAPE',
  'renoda-fixture:model:perde-keten-fon-antrasit-280': 'DRAPE',
  'renoda-fixture:model:perde-keten-fon-bej-140': 'DRAPE',
  'renoda-fixture:model:perde-keten-fon-bej-200': 'DRAPE',
  'renoda-fixture:model:perde-keten-fon-bej-280': 'DRAPE',
  'renoda-fixture:model:perde-kruse-tul-beyaz-140': 'SHEER',
  'renoda-fixture:model:perde-kruse-tul-beyaz-200': 'SHEER',
  'renoda-fixture:model:perde-kruse-tul-beyaz-280': 'SHEER',
  'renoda-fixture:model:perde-kruse-tul-ekru-140': 'SHEER',
  'renoda-fixture:model:perde-kruse-tul-ekru-200': 'SHEER',
  'renoda-fixture:model:perde-kruse-tul-ekru-280': 'SHEER',
  'renoda-fixture:model:perde-santuk-tul-beyaz-140': 'SHEER',
  'renoda-fixture:model:perde-santuk-tul-beyaz-200': 'SHEER',
  'renoda-fixture:model:perde-santuk-tul-beyaz-280': 'SHEER',
  'renoda-fixture:model:perde-santuk-tul-ekru-140': 'SHEER',
  'renoda-fixture:model:perde-santuk-tul-ekru-200': 'SHEER',
  'renoda-fixture:model:perde-santuk-tul-ekru-280': 'SHEER',
  'renoda-fixture:model:perde-santuk-tul-krem-140': 'SHEER',
  'renoda-fixture:model:perde-santuk-tul-krem-200': 'SHEER',
  'renoda-fixture:model:perde-santuk-tul-krem-280': 'SHEER',
});

/** The type of a G3a curtain model key, or `undefined` for any other key. */
export function curtainTypeOfModelKey(modelKey: string): CurtainTypeName | undefined {
  return Object.hasOwn(CURTAIN_TYPES_G3A, modelKey) ? CURTAIN_TYPES_G3A[modelKey] : undefined;
}
