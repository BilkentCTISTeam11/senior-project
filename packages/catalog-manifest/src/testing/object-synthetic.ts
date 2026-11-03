/**
 * CV2-16c1 test fixtures: synthetic object records and measured facts (no GLB), for the pure verify/plan tests. The worker tests build real
 * GLBs with `apps/worker/src/catalog-import/testing/object-fixtures.ts`. Never used by the importer itself.
 */
import { cv216Sources } from '../cv216-overlays';
import { sha256, stableJson } from '../identity';
import {
  buildObjectRecord,
  buildObjectSet,
  loadObjectSetUnpinned,
  serializeObjectSet,
  type FrozenAssetFacts,
  type ObjectMeasured,
  type ObjectReceipt,
  type ObjectRecord,
} from '../object-import';
import type { AssetFacts } from '../schema';

const hex = (label: string) => sha256(label);
export const SYNTHETIC_IMAGE_DIGEST = `sha256:${'d'.repeat(64)}`;
/** A receipt consistent with asset `n` of SYNTHETIC_ASSETS (filled in below, after the facts exist). */
const receiptOf = (n: number): ObjectReceipt => {
  const ids = ['spot-slim-100', 'spot-cyl-90'];
  const k = String(n + 1);
  const bytes = [
    [40_000, 30_000, 50_000],
    [45_000, 31_000, 52_000],
  ][n]!;
  return {
    assetId: ids[n]!,
    paramsSha256: hex('params'),
    scriptSha256: hex('script'),
    blender: '4.2.3',
    imageDigest: SYNTHETIC_IMAGE_DIGEST,
    outputs: [
      { path: `${ids[n]}.glb`, sha256: hex(`p${k}`), bytes: bytes[0]! },
      { path: 'studio.webp', sha256: hex(`s${k}`), bytes: bytes[1]! },
      { path: 'lit.webp', sha256: hex(`r${k}`), bytes: bytes[2]! },
    ],
  };
};
export const SYNTHETIC_ASSETS: FrozenAssetFacts[] = [
  {
    assetId: 'spot-slim-100',
    listing: {
      categorySlug: 'spot',
      mount: 'ceiling',
      nameTr: 'Sıva Üstü İnce LED Spot Ø100',
      descriptionTr:
        'Sıva üstü LED spot, Ø 100 × 35 mm, beyaz. Renoda Stüdyo tasarımıdır. Fiyat tahminidir; kesin fiyat için teklif isteyin.',
      materials: ['alüminyum'],
      colours: ['beyaz'],
      styleTags: ['modern', 'minimal'],
    },
    dims: { width: 0.1, depth: 0.1, height: 0.035 },
    primary: {
      sha256: hex('p1'),
      bytes: 40_000,
      triangles: 900,
      bounds: { min: [-0.05, 0, -0.05], max: [0.05, 0.035, 0.05] },
    },
    mobile: { sha256: hex('m1'), bytes: 20_000, triangles: 900 },
    images: [
      { role: 'studio_render', sha256: hex('s1'), bytes: 30_000 },
      { role: 'room_render', sha256: hex('r1'), bytes: 50_000 },
    ],
    generator: { receipt: receiptOf(0) },
  },
  {
    assetId: 'spot-cyl-90',
    listing: {
      categorySlug: 'spot',
      mount: 'ceiling',
      nameTr: 'Sıva Üstü Silindir LED Spot Ø90',
      descriptionTr:
        'Sıva üstü LED spot, Ø 90 × 100 mm, beyaz. Renoda Stüdyo tasarımıdır. Fiyat tahminidir; kesin fiyat için teklif isteyin.',
      materials: ['alüminyum'],
      colours: ['beyaz'],
      styleTags: ['modern', 'minimal'],
    },
    dims: { width: 0.09, depth: 0.09, height: 0.1 },
    primary: {
      sha256: hex('p2'),
      bytes: 45_000,
      triangles: 1_100,
      bounds: { min: [-0.045, 0, -0.045], max: [0.045, 0.1, 0.045] },
    },
    mobile: { sha256: hex('m2'), bytes: 22_000, triangles: 1_100 },
    images: [
      { role: 'studio_render', sha256: hex('s2'), bytes: 31_000 },
      { role: 'room_render', sha256: hex('r2'), bytes: 52_000 },
    ],
    generator: { receipt: receiptOf(1) },
  },
];
export const blenderSource = () => {
  const row = cv216Sources().find((s) => s.id === 'renoda-blender');
  if (!row) throw new Error('renoda-blender missing');
  return row;
};
export const syntheticObjectRecords = (): ObjectRecord[] =>
  SYNTHETIC_ASSETS.map((a) => buildObjectRecord(a, blenderSource()));
export const syntheticObjectSetBytes = (records: ObjectRecord[] = syntheticObjectRecords()) =>
  serializeObjectSet(buildObjectSet(records));
export const syntheticLoadedObjectSet = (records?: ObjectRecord[]) =>
  loadObjectSetUnpinned(syntheticObjectSetBytes(records));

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
