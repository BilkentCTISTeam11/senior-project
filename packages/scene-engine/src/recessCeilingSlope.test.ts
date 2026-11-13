import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
} from '@keyif/scene-schema';
import { recessDropFailures } from './ceilingCheck';
import { ceilingFaces } from './ceilingSurface';
import { ceilingRecessGeometry, ceilingRecessGuestRefusal } from './recessCeiling';
import type { ProductDims } from './validation';

/** LV-5e: a recessed ceiling spot is refused on, or within the margin of, an inclined ceiling face. */
const flatRoom: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const area = { id: 'a', x: 0, z: 0, width: 3, depth: 8, elevation: 0.2 };
const stepped: RoomDocument = { ...flatRoom, ceilingAreas: [area] };
/** The drop starts at x = 3 and reaches the low level at x = 2.6. */
const chamfered: RoomDocument = {
  ...flatRoom,
  ceilingAreas: [{ ...area, transition: { kind: 'CHAMFER', run: 0.4 } }],
};
const frame = { width: 1, elevation: 0.2 };
const framed: RoomDocument = { ...flatRoom, ceilingFrame: frame };
const fullFrame: RoomDocument = {
  ...flatRoom,
  ceilingFrame: { ...frame, transition: { kind: 'FULL' } },
};

/** Ring radius 5 cm, so the ring must stay 8 cm from any boundary. */
const spot: ProductDims = {
  productId: 'rec',
  width: 0.1,
  depth: 0.1,
  height: 0.068,
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'SPOT',
  resolvedRecessDepth: 0.065,
  recessEligible: true,
  recessShape: 'CIRCLE',
  recessPlacementReason: null,
};
const dims = new Map([[spot.productId, spot]]);
const item = (x: number, z: number): PlacedItem => ({
  id: 's',
  productId: 'rec',
  variantId: null,
  assetVersion: 1,
  anchor: 'CEILING',
  position: { x, y: 2.9, z },
  rotationY: 0,
  origin: 'MANUAL',
});
const at = (room: RoomDocument, x: number, z = 4) => {
  const g = ceilingRecessGeometry(room, item(x, z), spot);
  return g.supported ? 'ok' : g.reason;
};

describe('recessed spot and a sloped ceiling face', () => {
  it('the fixtures really have inclined faces', () => {
    expect(ceilingFaces(chamfered).some((f) => f.kind === 'SLOPE')).toBe(true);
    expect(ceilingFaces(fullFrame).some((f) => f.kind === 'SLOPE')).toBe(true);
    expect(ceilingFaces(stepped).some((f) => f.kind === 'SLOPE')).toBe(false);
  });

  it('a plain step keeps its behaviour', () => {
    expect(at(stepped, 2.8)).toBe('ok');
    expect(at(stepped, 2.95)).toBe('recess-margin');
    expect(at(stepped, 4)).toBe('ok');
  });

  it('refuses a spot on the inclined face of a chamfered area', () => {
    expect(at(chamfered, 2.8)).toBe('recess-margin');
    expect(at(chamfered, 2.65)).toBe('recess-margin');
  });

  it('keeps the margin to the kink on the low side and to the start line on the high side', () => {
    expect(at(chamfered, 2.55)).toBe('recess-margin');
    expect(at(chamfered, 2.5)).toBe('ok');
    expect(at(chamfered, 3.05)).toBe('recess-margin');
    expect(at(chamfered, 3.1)).toBe('ok');
    expect(at(chamfered, 1)).toBe('ok');
  });

  it('a fully sloped frame takes no spot in its ring, only in the open centre', () => {
    expect(at(framed, 0.5)).toBe('ok');
    expect(at(fullFrame, 0.5)).toBe('recess-margin');
    expect(at(fullFrame, 4, 0.5)).toBe('recess-margin');
    expect(at(fullFrame, 1.05)).toBe('recess-margin');
    expect(at(fullFrame, 4)).toBe('ok');
  });

  it('the pointer-move check and the room-save gate agree', () => {
    const scene = { ...emptyScene('r'), items: [item(2.8, 4)] };
    expect(ceilingRecessGuestRefusal(stepped, scene, dims, 's')).toBeNull();
    expect(ceilingRecessGuestRefusal(chamfered, scene, dims, 's')).toBe('recess-margin');
    expect(recessDropFailures(stepped, scene, dims).size).toBe(0);
    expect(recessDropFailures(chamfered, scene, dims).get('s')).toEqual({ reason: 'recess-margin' });
  });
});
