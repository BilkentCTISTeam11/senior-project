import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID, SPOT_ASSET_BY_PRODUCT_ID } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { beamLabelKey, cctLabelKey, displayBeam, offeredOptics, renderCapabilities, washAvailable } from './lightOptics';

const idOf = (asset: string) => Object.entries(SPOT_ASSET_BY_PRODUCT_ID).find(([, a]) => a === asset)![0];
const room = { floorPolygon: rectangularRoomPolygon(6, 5) } as RoomDocument;

/** The shipped value (the render draws cookies since 20b); the tests below set what they need. */
const SHIPPED = renderCapabilities.cookieOptics;
beforeEach(() => {
  renderCapabilities.cookieOptics = false;
});
afterEach(() => {
  renderCapabilities.cookieOptics = SHIPPED;
});

describe('offeredOptics: only what the product accepts, cookie optics only when the render can draw them', () => {
  it('with the capability off (before 20b) there is no OVAL or WASH chip; it ships on', () => {
    expect(SHIPPED).toBe(true);
    expect(renderCapabilities.cookieOptics).toBe(false);
    expect(offeredOptics(DEFAULT_SPOT_PRODUCT_ID)).toEqual(['OPAL', 'SPREAD', 'HONEYCOMB']);
    expect(offeredOptics(idOf('spot-cyl-75'))).toEqual(['OPAL', 'SPREAD', 'HONEYCOMB']);
  });

  it('the deep anti-glare family offers neither OPAL nor HONEYCOMB', () => {
    expect(offeredOptics(idOf('spot-recd-75'))).toEqual(['SPREAD']);
  });

  it('with the capability on, OVAL and WASH join the accepted ones', () => {
    renderCapabilities.cookieOptics = true;
    expect(offeredOptics(DEFAULT_SPOT_PRODUCT_ID)).toEqual(['OPAL', 'SPREAD', 'HONEYCOMB', 'OVAL', 'WASH']);
    expect(offeredOptics(idOf('spot-recd-75'))).toEqual(['SPREAD', 'OVAL', 'WASH']);
  });

  it('a product without a spec offers nothing', () => {
    renderCapabilities.cookieOptics = true;
    expect(offeredOptics('some-other-spot')).toEqual([]);
  });
});

describe('displayBeam: the full angle, a display migration only', () => {
  it('an item with no entry or no beam shows twice the legacy half-angle (50 shows 100)', () => {
    expect(displayBeam(undefined)).toBe(100);
    expect(displayBeam({})).toBe(100);
    expect(displayBeam({ angle: 50 })).toBe(100);
    expect(displayBeam({ angle: 37.5 })).toBe(75);
    expect(displayBeam({ angle: 22.25 })).toBe(44.5);
  });

  it('is capped at 150 and an explicit beam wins', () => {
    expect(displayBeam({ angle: 90 })).toBe(150);
    expect(displayBeam({ angle: 80 })).toBe(150);
    expect(displayBeam({ beam: 36, angle: 80 })).toBe(36);
  });
});

describe('labels and wash availability', () => {
  it('beam chip labels', () => {
    expect(beamLabelKey(24)).toBe('editor.beamNarrow');
    expect(beamLabelKey(36)).toBe('editor.beamPlain');
    expect(beamLabelKey(60)).toBe('editor.beamMedium');
    expect(beamLabelKey(100)).toBe('editor.beamWide');
  });

  it('CCT chip labels', () => {
    expect([2700, 3000, 4000, 5500, 6500].map(cctLabelKey)).toEqual([
      'editor.warm',
      'editor.cct3000',
      'editor.neutral',
      'editor.cool',
      'editor.cct6500',
    ]);
    expect(cctLabelKey(3500)).toBeNull();
  });

  it('washAvailable follows the 0.9 m wall reach and the ceiling anchor', () => {
    const at = (x: number, anchor = 'CEILING') => ({ anchor, position: { x, y: 2.6, z: 2.5 } });
    expect(washAvailable(room, at(0.8))).toBe(true);
    expect(washAvailable(room, at(1.5))).toBe(false);
    expect(washAvailable(room, at(0.8, 'FLOOR'))).toBe(false);
    expect(washAvailable(null, at(0.8))).toBe(false);
  });
});
