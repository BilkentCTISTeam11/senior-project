// @vitest-environment jsdom
/** GENEL-19: a korniş fades with its own wall as well as with the ceiling, so it never floats alone where the wall and the curtain are gone. */
import { act, advance } from '@react-three/fiber';
import { afterEach, expect, it } from 'vitest';
import { type Mesh, type MeshStandardMaterial, type Scene } from 'three';
import { rectangularRoomPolygon, type CurtainRail, type RoomDocument } from '@keyif/scene-schema';
import { CeilingKornis } from './CeilingKornis';
import { mountElement, type Mounted } from './railRenderTestKit';
import { CEILING_ITEM_GHOST, shellFade } from './shellFade';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 4), ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const rails: CurtainRail[] = [
  { id: 'a', wallIndex: 0, offset: 1, length: 2, height: 2.66, mount: 'CEILING' },
  { id: 'b', wallIndex: 2, offset: 1, length: 2, height: 2.66, mount: 'CEILING', layers: [{}, {}] },
];
let mounted: Mounted | undefined;
const frame = () => act(async () => advance(performance.now()));
const railGroup = (scene: Scene, id: string) => scene.getObjectByName(`curtain-rail-${id}`)!;
const opacity = (scene: Scene, id: string) => {
  let value = NaN;
  railGroup(scene, id).traverse((o) => { if (o.name === 'kornis-track') value = ((o as Mesh).material as MeshStandardMaterial).opacity; });
  return value;
};
afterEach(async () => {
  shellFade.walls = [];
  shellFade.ceiling = 1;
  await mounted?.unmount();
  mounted = undefined;
});

it('only the korniş of the faded wall goes; it comes back exactly as it was', async () => {
  mounted = await mountElement(<CeilingKornis room={room} rails={rails} />);
  const { scene } = mounted;
  shellFade.walls = [0, 1, 1, 1];
  await frame();
  expect([railGroup(scene, 'a').visible, railGroup(scene, 'b').visible, opacity(scene, 'b')]).toEqual([false, true, 1]);
  shellFade.walls = [0.4, 1, 0, 1];
  await frame();
  expect([railGroup(scene, 'a').visible, railGroup(scene, 'b').visible]).toEqual([true, false]);
  expect(opacity(scene, 'a')).toBeCloseTo(0.4);
  shellFade.walls = [1, 1, 1, 1];
  await frame();
  expect([railGroup(scene, 'a').visible, railGroup(scene, 'b').visible, opacity(scene, 'a'), opacity(scene, 'b')]).toEqual([true, true, 1, 1]);
});

it('with its wall shown it still fades with the ceiling to the ghost, no further (57-D)', async () => {
  mounted = await mountElement(<CeilingKornis room={room} rails={rails} />);
  shellFade.walls = [1, 1, 1, 1];
  shellFade.ceiling = 0;
  await frame();
  expect(railGroup(mounted.scene, 'a').visible).toBe(true);
  expect(opacity(mounted.scene, 'a')).toBeCloseTo(CEILING_ITEM_GHOST);
});
