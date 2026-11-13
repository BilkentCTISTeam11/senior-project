import { expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { resolveLights, shadowSlotsOf } from './fixtureLights';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [
    {
      id: 'c1',
      category: 'lighting.chandelier',
      width: 0.6,
      depth: 0.6,
      height: 0.6,
      position: { x: 3, y: 2, z: 3 },
      rotationY: 0,
      visible: true,
      userCorrected: false,
    },
  ],
  raisedAreas: [],
  ceilingAreas: [],
};

it('puts captured lights in the lit-id set as cap:<id> and keeps them out of the item namespace', () => {
  const { resolved, litIds } = resolveLights(room, emptyScene('r'), {}, 'desktop');
  expect(resolved.map((l) => l.itemId)).toEqual(['cap:c1']);
  expect([...litIds]).toEqual(['cap:c1']);
  const off = resolveLights(
    room,
    { ...emptyScene('r'), lighting: { ...emptyScene('r').lighting, capturedLightsOn: false } },
    {},
    'desktop',
  );
  expect(off.litIds.size).toBe(0);
});

it('the shadow slot set is identical with captured lights on and off, on both tiers', () => {
  for (const tier of ['touch', 'desktop'] as const) {
    const shadows = tier === 'touch' ? 1 : 2;
    const on = resolveLights(room, emptyScene('r'), {}, tier).resolved;
    const off = resolveLights(
      room,
      { ...emptyScene('r'), lighting: { ...emptyScene('r').lighting, capturedLightsOn: false } },
      {},
      tier,
    ).resolved;
    expect(on).toHaveLength(1);
    expect(on[0]!.slot).toBeGreaterThanOrEqual(shadows);
    for (const area of [false, true])
      expect([...shadowSlotsOf(on, area, shadows)]).toEqual([...shadowSlotsOf(off, area, shadows)]);
  }
});

it('mixed set: an area light at slot 0 plus a captured light leaves the shadow set unchanged', () => {
  const base = {
    fixtureType: 'PENDANT' as const,
    position: [0, 2, 0] as [number, number, number],
    color: '#fff',
    intensity: 1,
    distance: 5,
    decay: 2,
    castShadow: false,
  };
  const area = {
    ...base,
    itemId: 'panel',
    slot: 0,
    area: { width: 1, height: 1, rotationY: 0, facing: 'down' as const },
  };
  const point = { ...base, itemId: 'lamp', slot: 1 };
  const captured = { ...base, itemId: 'cap:c', slot: 2, captured: true as const };
  for (const shadows of [1, 2]) {
    expect([...shadowSlotsOf([area, point, captured], true, shadows)]).toEqual([
      ...shadowSlotsOf([area, point], true, shadows),
    ]);
    expect([...shadowSlotsOf([area, point, captured], false, shadows)]).toEqual([
      ...shadowSlotsOf([area, point], false, shadows),
    ]);
  }
  expect([...shadowSlotsOf([area, captured], true, 2)]).toEqual([]);
});
