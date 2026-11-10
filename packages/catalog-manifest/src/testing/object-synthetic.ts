/**
 * CV2-16c1 test fixtures: synthetic object records (the 9 sizes of `OBJECT_SIZE_TABLE`, 2 SIZE families) and measured facts (no GLB), for the
 * pure verify/plan tests. The worker tests build real GLBs with `apps/worker/src/catalog-import/testing/object-fixtures.ts`. Never used by
 * the importer itself.
 */
import { cv216Sources } from '../cv216-overlays';
import { sha256, stableJson } from '../identity';
import {
  OBJECT_SIZE_TABLE,
  OBJECT_SIZE_TABLE_REC,
  objectSizeRow,
  buildObjectRecord,
  buildObjectSet,
  loadObjectSetUnpinned,
  objectListingFor,
  serializeObjectSet,
  type FrozenAssetFacts,
  type ObjectCavityFacts,
  type ObjectFamily,
  type ObjectMeasured,
  type ObjectReceipt,
  type ObjectRecord,
  type ObjectSizeRow,
} from '../object-import';
import type { AssetFacts } from '../schema';

const hex = (label: string) => sha256(label);
export const SYNTHETIC_IMAGE_DIGEST = `sha256:${'d'.repeat(64)}`;

const syntheticAsset = (row: ObjectSizeRow, n: number): FrozenAssetFacts => {
  const d = (row.recess?.ringMm ?? row.diameterMm) / 1000;
  const h = row.heightMm / 1000;
  const bytes = [40_000 + n * 1000, 30_000 + n * 100, 50_000 + n * 100];
  const receipt: ObjectReceipt = {
    assetId: row.assetId,
    paramsSha256: hex('params'),
    scriptSha256: hex('script'),
    blender: '4.2.3',
    imageDigest: SYNTHETIC_IMAGE_DIGEST,
    outputs: [
      { path: `${row.assetId}.glb`, sha256: hex(`p-${row.assetId}`), bytes: bytes[0]! },
      { path: 'studio.webp', sha256: hex(`s-${row.assetId}`), bytes: bytes[1]! },
      { path: 'lit.webp', sha256: hex(`r-${row.assetId}`), bytes: bytes[2]! },
    ],
  };
  return {
    assetId: row.assetId,
    listing: objectListingFor(row),
    dims: { width: d, depth: d, height: h },
    primary: {
      sha256: hex(`p-${row.assetId}`),
      bytes: bytes[0]!,
      triangles: 900,
      bounds: { min: [-d / 2, 0, -d / 2], max: [d / 2, h, d / 2] },
    },
    mobile: { sha256: hex(`m-${row.assetId}`), bytes: 20_000 + n * 100, triangles: 900 },
    images: [
      { role: 'studio_render', sha256: hex(`s-${row.assetId}`), bytes: bytes[1]! },
      { role: 'room_render', sha256: hex(`r-${row.assetId}`), bytes: bytes[2]! },
    ],
    generator: { receipt },
    ...(row.recess
      ? { recess: { depth: row.recess.depthMm / 1000, shape: 'CIRCLE' as const } }
      : {}),
  };
};
export const SYNTHETIC_ASSETS: FrozenAssetFacts[] = OBJECT_SIZE_TABLE.map(syntheticAsset);
/** CV2-04g S3: the three recessed sizes (records carry `recess`; one SIZE family, anchor Ø100). */
export const SYNTHETIC_REC_ASSETS: FrozenAssetFacts[] = OBJECT_SIZE_TABLE_REC.map(syntheticAsset);
export const blenderSource = () => {
  const row = cv216Sources().find((s) => s.id === 'renoda-blender');
  if (!row) throw new Error('renoda-blender missing');
  return row;
};
export const syntheticObjectRecords = (): ObjectRecord[] =>
  SYNTHETIC_ASSETS.map((a) => buildObjectRecord(a, blenderSource()));
export const syntheticRecRecords = (): ObjectRecord[] =>
  SYNTHETIC_REC_ASSETS.map((a) => buildObjectRecord(a, blenderSource()));
export const syntheticRecSetBytes = (
  records: ObjectRecord[] = syntheticRecRecords(),
  families?: ObjectFamily[],
) => serializeObjectSet(buildObjectSet(records, families, 'rec'));
export const syntheticRecLoadedSet = (records?: ObjectRecord[], families?: ObjectFamily[]) =>
  loadObjectSetUnpinned(syntheticRecSetBytes(records, families));
export const syntheticObjectSetBytes = (
  records: ObjectRecord[] = syntheticObjectRecords(),
  families?: ObjectFamily[],
) => serializeObjectSet(buildObjectSet(records, families));
export const syntheticLoadedObjectSet = (records?: ObjectRecord[], families?: ObjectFamily[]) =>
  loadObjectSetUnpinned(syntheticObjectSetBytes(records, families));

/** The measured closed can of a recessed record: bottom ring Ø, flange step (3 mm), can wall at `canRadius`, a cap of `capShare` of its disc. */
export function syntheticCavity(
  record: Pick<ObjectRecord, 'dims'> & { assetId?: string },
  canRadius = record.dims.width / 2 - 0.003,
  capShare = 0.99,
): ObjectCavityFacts {
  const ringR = record.dims.width / 2;
  const flange = 0.003;
  const top = record.dims.height;
  const row = 'assetId' in record ? objectSizeRow(String(record.assetId)) : undefined;
  const lensAbove = (row?.recess?.lensAboveMm ?? 10) / 1000;
  return {
    topRadius: canRadius,
    topCapArea: capShare * Math.PI * canRadius ** 2,
    lensY: flange + lensAbove,
    levels: [
      { y: 0, radius: ringR - 0.01 },
      { y: 0, radius: ringR },
      { y: flange, radius: ringR },
      { y: flange, radius: canRadius },
      { y: top, radius: canRadius },
      { y: top, radius: 0 },
    ],
  };
}

/** Facts that pass every verify rule for `record`. */
export function passingMeasured(record: ObjectRecord): ObjectMeasured {
  const facts = (f: ObjectRecord['mobile'], path: string): AssetFacts => ({
    path,
    sha256: f.sha256,
    bytes: f.bytes,
    triangles: f.triangles,
    maxTexturePx: 0,
    unreadableTexture: false,
    pbr: { everyPrimitiveHasMaterial: true, unlit: false, materialCount: 2, primitiveCount: 2 },
    bounds: structuredClone(record.primary.bounds),
    origin: 'measured_bounds',
  });
  return {
    // A closed can for a recessed record: the cap covers the disc of the can radius (ring radius − 3 mm, > cut radius + 4 mm).
    ...(record.recess ? { cavity: syntheticCavity(record) } : {}),
    primary: facts(record.primary, 'primary.glb'),
    mobile: facts(record.mobile, 'mobile.glb'),
    rederivedMobileSha256: record.mobile.sha256,
    primaryGlow: { node: true, maxEmissive: 1 },
    mobileGlow: { node: true, maxEmissive: 1 },
    images: record.images.map((i) => ({
      sha256: i.sha256,
      bytes: i.bytes,
      width: i.width,
      height: i.height,
      format: i.format,
    })),
  };
}
export const stableSha = (value: unknown) => sha256(stableJson(value));
