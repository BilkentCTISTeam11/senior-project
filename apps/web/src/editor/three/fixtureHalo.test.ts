import { describe, expect, it } from 'vitest';
import { MAX_CAPTURED_LIGHTS } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { haloDiameter, haloSources } from './fixtureHalo';

/** S1-03b: the halo list (pure). Captured lights are not limited to the live light budget's cap; sizes follow the body. */
const capturedRoom = (n: number): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(10, 10),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: Array.from({ length: n }, (_, i) => ({
    id: `c${i}`,
    category: 'lighting.chandelier',
    width: 0.6,
    depth: 0.6,
    height: 0.6,
    position: { x: 1 + (i % 4) * 2.4, y: 2, z: 1.5 + Math.floor(i / 4) * 3 },
    rotationY: 0,
    visible: true,
    userCorrected: false,
  })),
  raisedAreas: [],
  ceilingAreas: [],
});

describe('S1-03b halo sources', () => {
  it(`every switched-on captured light gets a halo, past MAX_CAPTURED_LIGHTS (${MAX_CAPTURED_LIGHTS}); none with the scanned-lights switch off`, () => {
    const n = MAX_CAPTURED_LIGHTS + 2;
    const sources = haloSources(capturedRoom(n), emptyScene('r'), {});
    expect(sources.map((s) => s.itemId).sort()).toEqual(Array.from({ length: n }, (_, i) => `cap:c${i}`).sort());
    // Precomputed per source (no per-frame allocation): the item it fades with and its fade argument.
    expect(sources.every((s) => s.id === s.itemId && s.fade && typeof s.fade.anchor === 'string')).toBe(true);
    const off = { ...emptyScene('r'), lighting: { ...emptyScene('r').lighting, capturedLightsOn: false } };
    expect(haloSources(capturedRoom(n), off, {})).toEqual([]);
  });

  it('a bigger spot glows wider; a strip is split along its length', () => {
    expect(haloDiameter('SPOT', { width: 0.2, depth: 0.2, height: 0.05 })).toBeGreaterThan(haloDiameter('SPOT', { width: 0.1, depth: 0.1, height: 0.05 }));
    expect(haloDiameter('LED_STRIP', { width: 1.5, depth: 0.02, height: 0.02 })).toBeCloseTo(0.4);
  });
});
