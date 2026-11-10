// @vitest-environment jsdom
/**
 * CV2-21b R5: rails with no `layers`, or with exactly one layer, render exactly as they did before layers existed: the same meshes,
 * names (`kornis-track`, `kornis-bracket`, `rail-bracket`), transforms, geometry parameters, material flags and `userData.base`. The
 * scene-graph snapshot below was taken from the code before the layered path was added; it must not change.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type CurtainRail, type RoomDocument } from '@keyif/scene-schema';
import { wallsOf } from '@keyif/scene-engine';
import { CeilingKornis } from './CeilingKornis';
import { WallRail } from './WallRail';
import { describe as describeNode, mountElement, type Mounted } from './railRenderTestKit';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [{ id: 'w', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' }],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const wall = wallsOf(room.floorPolygon)[0]!;
const wallRail: CurtainRail = { id: 'wr', wallIndex: 0, offset: 1.25, length: 1.5, height: 2.45, mount: 'WALL' };
const ceilingRail: CurtainRail = { id: 'cr', wallIndex: 0, offset: 1.25, length: 1.5, height: 2.66, mount: 'CEILING' };

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

describe('legacy and one-layer rails render as before (R5)', () => {
  it('a wall rail: one rod, two round ends, two brackets inset min(0.1, L/4), userData.base on every material', async () => {
    mounted = await mountElement(<WallRail rail={wallRail} wall={wall} room={room} />);
    const graph = describeNode(mounted.scene);
    expect(graph).toMatchSnapshot();
    const group = mounted.scene.getObjectByName('curtain-rail-wr')!;
    expect(group.children.map((c) => c.name)).toEqual(['', '', '', 'rail-bracket', 'rail-bracket']);
    expect(group.userData).toEqual({ railMount: 'WALL' });
  });

  it('a ceiling korniş: one track and brackets every ~1 m, named kornis-track / kornis-bracket', async () => {
    mounted = await mountElement(<CeilingKornis room={room} rails={[ceilingRail]} />);
    expect(describeNode(mounted.scene)).toMatchSnapshot();
    const group = mounted.scene.getObjectByName('curtain-rail-cr')!;
    expect(group.children.map((c) => c.name)).toEqual(['kornis-track', 'kornis-bracket', 'kornis-bracket', 'kornis-bracket']);
  });

  it('a rail with exactly one layer is the same graph as one without', async () => {
    mounted = await mountElement(<WallRail rail={wallRail} wall={wall} room={room} />);
    const plain = describeNode(mounted.scene);
    await mounted.unmount();
    mounted = await mountElement(<WallRail rail={{ ...wallRail, layers: [{}] }} wall={wall} room={room} />);
    expect(describeNode(mounted.scene)).toEqual(plain);
    await mounted.unmount();
    mounted = await mountElement(<CeilingKornis room={room} rails={[ceilingRail]} />);
    const ceiling = describeNode(mounted.scene);
    await mounted.unmount();
    mounted = await mountElement(<CeilingKornis room={room} rails={[{ ...ceilingRail, layers: [{ itemId: 'x' }] }]} />);
    expect(describeNode(mounted.scene)).toEqual(ceiling);
  });
});
