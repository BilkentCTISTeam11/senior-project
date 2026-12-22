import { expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { footprintInsidePolygon, footprintCorners, placedItemRotationY } from '@keyif/scene-engine';
import { buildPlacedItem } from './buildPlacedItem';
import type { EditorProduct } from './editor.api';

const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 5],
    [0, 5],
  ],
  ceilingHeight: 3,
  raisedAreas: [{ id: 'step', x: 2, z: 2, width: 1, depth: 1, elevation: 0.2 }],
  ceilingAreas: [{ id: 'drop', x: 2, z: 2, width: 1, depth: 1, elevation: 0.3 }],
});
const scene = emptyScene('room');
const product: EditorProduct = {
  displayOnly: false,
  id: 'p',
  slug: 'p',
  name: 'P',
  width: 1.2,
  depth: 0.6,
  height: 0.5,
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  price: 1,
  currency: 'TRY',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: { id: 'a', version: 3, tier: 'TIER_1', glbUrl: 'p.glb' },
  assetVersions: [],
};

it('clamps the rotated FLOOR footprint, preserves its rotation and uses local floor elevation and asset version', () => {
  const rotationY = Math.PI / 3;
  const item = buildPlacedItem(room, scene, product, {
    position: { x: -1, y: 1, z: 2 },
    rotationY,
  });
  expect(item.assetVersion).toBe(3);
  expect(item.rotationY).toBe(rotationY);
  expect(
    footprintInsidePolygon(
      footprintCorners({
        cx: item.position.x,
        cz: item.position.z,
        width: product.width,
        depth: product.depth,
        rotationY,
      }),
      room.floorPolygon,
    ),
  ).toBe(true);
  expect(item.position.y).toBe(0);
  expect(
    buildPlacedItem(room, scene, product, { position: { x: 2.5, y: 1, z: 2.5 }, rotationY: 0 })
      .position.y,
  ).toBe(0.2);
  // Numeric +Z GLB-front contract, synthetic pose. A real RoomPlan fixture is still required.
  expect([Math.sin(item.rotationY), Math.cos(item.rotationY)]).toEqual([
    Math.sin(rotationY),
    Math.cos(rotationY),
  ]);
});
it('projects WALL replacement onto its nearest segment and clamps captured height', () => {
  const item = buildPlacedItem(
    room,
    scene,
    { ...product, anchorType: 'WALL' },
    { position: { x: 5.95, y: 8, z: 2 }, rotationY: 1 },
  );
  expect(item.wallIndex).toBe(1);
  expect(item.position).toEqual({ x: 5.7, y: 2.5, z: 2 });
  expect(item.rotationY).toBe(placedItemRotationY(item, room.floorPolygon));
  const low = buildPlacedItem(
    room,
    scene,
    { ...product, anchorType: 'WALL' },
    { position: { x: 0.05, y: 0.7, z: 2 }, rotationY: 0 },
  );
  expect(low.wallIndex).toBe(3);
  expect(low.position.y).toBe(0.7);
});
it('places CEILING fixtures at local ceiling minus height, preserving rotation', () => {
  const item = buildPlacedItem(
    room,
    scene,
    { ...product, anchorType: 'CEILING', fixtureType: 'CHANDELIER' },
    { position: { x: 2.5, y: 0, z: 2.5 }, rotationY: 1 },
  );
  expect(item.position.y).toBe(2.2);
  expect(item.rotationY).toBe(1);
  expect(scene.items).toHaveLength(0);
});

it('keeps fixed-height WALL products pinned while adjustable replacements use captured y', () => {
  const pose = { position: { x: 0.05, y: 0.7, z: 2 }, rotationY: 0 };
  expect(
    buildPlacedItem(room, scene, { ...product, anchorType: 'WALL', categorySlug: 'perde' }, pose)
      .position.y,
  ).toBe(2.5);
  expect(
    buildPlacedItem(room, scene, { ...product, anchorType: 'WALL', categorySlug: 'ayna' }, pose)
      .position.y,
  ).toBe(0.7);
});
it('breaks nearest-wall corner ties by captured facing angle', () => {
  const pose = { position: { x: 0.05, y: 1, z: 0.05 }, rotationY: Math.PI / 2 };
  expect(buildPlacedItem(room, scene, { ...product, anchorType: 'WALL' }, pose).wallIndex).toBe(3);
  expect(
    buildPlacedItem(room, scene, { ...product, anchorType: 'WALL' }, { ...pose, rotationY: 0 })
      .wallIndex,
  ).toBe(0);
});
it('preserves ordinary FLOOR and WALL add positions and the repeating nudge sequence', () => {
  const positions = [0, 1, 2, 3].map((count) => {
    const items = Array.from({ length: count }, (_, i) => ({
      id: String(i),
      ...buildPlacedItem(room, scene, product),
    }));
    const current = { ...scene, items };
    return {
      floor: buildPlacedItem(room, current, product).position,
      wall: buildPlacedItem(room, current, { ...product, anchorType: 'WALL' }),
    };
  });
  expect(positions.map((p) => [p.floor.x, p.floor.z])).toEqual([
    [3, 2.5],
    [3.3, 2.8],
    [3.6, 2.5],
    [3, 2.8],
  ]);
  expect(positions.map((p) => p.wall.wallIndex)).toEqual([0, 0, 0, 0]);
  expect(positions.map((p) => [p.wall.position.x, p.wall.position.z, p.wall.position.y])).toEqual([
    [3, 0.3, 1.4],
    [3.3, 0.3, 1.4],
    [3.6, 0.3, 1.4],
    [3, 0.3, 1.4],
  ]);
});
it('clamps ordinary adds inside an L-shaped room instead of its empty bounding-box corner', () => {
  const shaped = {
    ...room,
    raisedAreas: [],
    ceilingAreas: [],
    floorPolygon: [
      [0, 0],
      [6, 0],
      [6, 2],
      [2, 2],
      [2, 6],
      [0, 6],
    ] as [number, number][],
  };
  const item = buildPlacedItem(shaped, scene, product);
  expect(
    footprintInsidePolygon(
      footprintCorners({
        cx: item.position.x,
        cz: item.position.z,
        width: product.width,
        depth: product.depth,
        rotationY: item.rotationY,
      }),
      shaped.floorPolygon,
    ),
  ).toBe(true);
});
