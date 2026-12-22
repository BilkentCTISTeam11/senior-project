import { expect, it } from 'vitest';
import {
  RoomDocumentSchema,
  emptyScene,
  type CapturedObject,
  type Vec2,
  type RoomOpening,
} from '@keyif/scene-schema';
import { footprintCorners } from '@keyif/scene-engine';
import { buildPlacedItem } from './buildPlacedItem';
import type { EditorProduct } from './editor.api';

// Vite loads the real mobile normalizer without adding its files to web's composite TS project.
const modules = import.meta.glob('../../../mobile/src/capture/normalizeCapture.ts', {
  eager: true,
});
const { normalizeCapture } = Object.values(modules)[0] as {
  normalizeCapture: (raw: unknown) => {
    input: {
      floorPolygon: Vec2[];
      ceilingHeight: number;
      openings: Omit<RoomOpening, 'id'>[];
      capturedObjects: Omit<CapturedObject, 'id'>[];
    };
    meta: { objects: { sourceId: string }[] };
  };
};
const examples = import.meta.glob('../../../mobile/src/capture/sample.ts', { eager: true });
const { sampleScan, captureTransform } = Object.values(examples)[0] as {
  sampleScan: () => { objects: { identifier: string; transform: number[] }[] };
  captureTransform: (x: number, y: number, z: number, yaw: number) => number[];
};
const fixtures = import.meta.glob('../../../mobile/src/capture/__fixtures__/roomplan/*.json', {
  eager: true,
  import: 'default',
});
const manifest = (Object.entries(fixtures).find(([file]) => file.endsWith('/manifest.json'))?.[1] ??
  []) as { file: string }[];

function replacePose(raw: unknown) {
  const normalized = normalizeCapture(raw);
  const room = RoomDocumentSchema.parse({
    ...normalized.input,
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    openings: normalized.input.openings.map((opening, i) => ({ ...opening, id: `opening-${i}` })),
    capturedObjects: normalized.input.capturedObjects.map((object, i) => ({
      ...object,
      id: String(i),
    })),
  });
  const scan = room.capturedObjects.find(
    (object) =>
      object.category.startsWith('seating.') || object.category === 'appliances.refrigerator',
  )!;
  if (!scan) return null;
  const product: EditorProduct = {
    displayOnly: false,
    id: 'p',
    slug: 'p',
    name: 'P',
    price: 1,
    currency: 'TRY',
    width: scan.width,
    depth: scan.depth,
    height: scan.height,
    anchorType: 'FLOOR',
    fixtureType: 'NONE',
    thumbnailUrl: null,
    available: true,
    vendor: { id: 'v', slug: 'v', companyName: 'V' },
    variants: [],
    asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'p.glb' },
    assetVersions: [],
  };
  const item = buildPlacedItem(room, emptyScene('r'), product, scan);
  expect(item.rotationY).toBeCloseTo(scan.rotationY);
  // Product +Z front follows the normalized scan yaw; non-square width/depth remain on X/Z.
  const scanCorners = footprintCorners({
    cx: 0,
    cz: 0,
    width: scan.width,
    depth: scan.depth,
    rotationY: scan.rotationY,
  });
  const productCorners = footprintCorners({
    cx: 0,
    cz: 0,
    width: product.width,
    depth: product.depth,
    rotationY: item.rotationY,
  });
  expect(productCorners).toEqual(scanCorners);
  return { scan, item };
}
it('preserves the normalizer FLOOR yaw and non-square axes through a synthetic RoomPlan replacement', () => {
  const raw = sampleScan();
  raw.objects[0]!.transform = captureTransform(2.5, 0.45, 3, Math.PI / 3);
  const result = replacePose(raw);
  expect(result).not.toBeNull();
  const { scan, item } = result!;
  expect(scan.rotationY).toBeCloseTo(Math.PI / 3);
  expect(Math.sin(item.rotationY)).toBeCloseTo(Math.sqrt(3) / 2);
  expect(Math.cos(item.rotationY)).toBeCloseTo(0.5);
});
it.skipIf(!manifest.length)(
  `preserves FLOOR facing and width/depth through real RoomPlan golden fixtures${manifest.length ? '' : ' — skipped: roomplan/manifest.json is empty; real fixture required (owner decision)'}`,
  () => {
    let tested = 0;
    for (const entry of manifest) {
      const raw = Object.entries(fixtures).find(([file]) => file.endsWith('/' + entry.file))?.[1];
      expect(raw).toBeDefined();
      if (replacePose(raw)) tested++;
    }
    expect(
      tested,
      'At least one real fixture must include a sofa or refrigerator.',
    ).toBeGreaterThan(0);
  },
);
