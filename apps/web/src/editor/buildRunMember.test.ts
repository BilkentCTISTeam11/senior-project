import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type KitchenRun, type RoomDocument } from '@keyif/scene-schema';
import { applyRunPoses, runMemberRotation } from '@keyif/scene-engine';
import { buildRunMember } from './buildPlacedItem';

/** CV3-05a §5.2 `buildRunMember` (the 03d hand-off, MJ3). */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  structures: [{ id: 'p', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 }],
};
const config = { templateRev: 3, width: 0.6, height: 0.72, depth: 0.35, options: {} };

describe('buildRunMember', () => {
  it('a WALL unit on a room wall: its anchor, the run facing, the run fields, a provisional pose on the run wall', () => {
    const run: KitchenRun = { id: 'r', kind: 'WALL', wall: { wallId: 'w1' }, fixedEnd: 'END', inset: 0.1 };
    const m = buildRunMember(room, run, { id: 'tpl', asset: { version: 4 } }, { moduleType: 'WALL' }, config, 0.5, 'm1');
    expect(m).toMatchObject({ id: 'm1', productId: 'tpl', variantId: null, assetVersion: 4, anchor: 'WALL', origin: 'MANUAL', runId: 'r', runOffset: 0.5, config });
    expect(m.rotationY).toBe(runMemberRotation(room, run));
    // Wall 1 runs from (4, 0) to (4, 3); END-fixed: the centre is 0.1 + 0.5 + 0.3 from its end, 0.175 inside.
    expect(m.position.x).toBeCloseTo(4 - 0.175, 9);
    expect(m.position.z).toBeCloseTo(3 - 0.9, 9);
    expect(m.wallIndex).toBeUndefined();
    // The derived pose is the engine's (top-aligned on the wall).
    const derived = applyRunPoses(room, { items: [m], kitchenRuns: [run] }, null, new Map([['tpl', {
      lineId: 'l', lineStatus: 'ACTIVE', moduleType: 'WALL', currentRev: 3, available: true, revisions: new Map(), lineOptions: {} as never,
      lineCarcass: { panelT: 0.018, backT: 0.008, plinthH: 0.1, worktopT: 0.04, toeRecess: 0.05, wallUnitBottom: 1.45 }, lineCarcassKnown: true,
    }]]));
    expect(derived.items[0]!.position.x).toBeCloseTo(m.position.x, 9);
    expect(derived.items[0]!.position.z).toBeCloseTo(m.position.z, 9);
  });

  it('a base module on an interior-wall face: the face’s facing (never a room wall index), finite', () => {
    const run: KitchenRun = { id: 'f', kind: 'BASE', wall: { structureId: 'p', side: 'A' }, fixedEnd: 'START', inset: 0 };
    const m = buildRunMember(room, run, { id: 'tpl' }, { moduleType: 'BASE' }, { ...config, height: 0.86, depth: 0.6 }, 0, 'm2');
    expect(m.anchor).toBe('FLOOR');
    expect(m.assetVersion).toBe(1);
    expect(m.rotationY).toBe(runMemberRotation(room, run));
    expect(Number.isFinite(m.position.x) && Number.isFinite(m.position.z)).toBe(true);
    // An unresolvable wall still gives a finite provisional pose.
    const lost = buildRunMember(room, { ...run, wall: { wallId: 'gone' } }, { id: 'tpl' }, { moduleType: 'BASE' }, config, 0, 'm3');
    expect(lost.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(lost.rotationY).toBe(0);
  });
});
