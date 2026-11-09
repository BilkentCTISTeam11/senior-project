import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { ceilingRecessGuestRefusalDetail, ceilingRecessGeometry, ceilingRecessIssues, RECESS_FLAT_CEILING_ALLOWANCE } from './recessCeiling';
import { newCeilingOffenders, newRecessDropOffenders, recessDropFailures } from './ceilingCheck';
import { RECESS_CIRCLE_MIN_CUTOUT, RECESS_CIRCLE_LIP } from './recessPlacement';
import type { PlacedEntry, ProductDims } from './validation';

/** CV2-04g S2b: deep (Family B) spots, the clearance numbers, the 50 mm cut-out floor and the shared drop predicate. */
const room = (extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});
const area = (id: string, x: number, z: number, width: number, depth: number, elevation: number) => ({
  id,
  x,
  z,
  width,
  depth,
  elevation,
});
/** A circular ceiling spot with the given ring diameter and recess depth (model height = depth + 0.003). */
const spot = (productId: string, ringMm: number, depthMm: number): ProductDims => ({
  productId,
  width: ringMm / 1000,
  depth: ringMm / 1000,
  height: depthMm / 1000 + 0.003,
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'SPOT',
  resolvedRecessDepth: depthMm / 1000,
  recessEligible: true,
  recessShape: 'CIRCLE',
  recessPlacementReason: null,
});
const familyB = spot('b75', 91, 95); // nominal 75: min drop 15 mm
const familyBDeep = spot('b110', 126, 120); // nominal 110: min drop 40 mm
const familyA = spot('a', 90, 70); // fixed round: fits any flat ceiling
const dims = new Map([familyB, familyBDeep, familyA].map((d) => [d.productId, d]));
const at = (id: string, productId: string, x: number, z: number): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  anchor: 'CEILING',
  position: { x, y: 2.9, z },
  rotationY: 0,
  origin: 'MANUAL',
});
const geometry = (r: RoomDocument, d: ProductDims, x = 4, z = 4) => ceilingRecessGeometry(r, at('g', d.productId, x, z), d);

describe('Family B clearance (S2b)', () => {
  it('has a flat allowance of 8 cm and refuses 85-120 mm spots on a flat ceiling with the numbers', () => {
    expect(RECESS_FLAT_CEILING_ALLOWANCE).toBeCloseTo(0.08, 9);
    const refused = geometry(room(), familyB);
    expect(refused).toMatchObject({ supported: false, reason: 'recess-clearance', details: { depthCm: 9.5, availableCm: 8 } });
    expect(geometry(room(), familyA).supported).toBe(true);
  });

  it.each([
    ['b75', 0.015, true],
    ['b75', 0.0149, false],
    ['b110', 0.04, true],
    ['b110', 0.0399, false],
  ])('%s under a %s m drop: supported=%s (exactly at the minimum drop, a hair above and below)', (productId, drop, ok) => {
    const r = room({ ceilingAreas: [area('a', 2, 2, 4, 4, drop)] });
    expect(geometry(r, dims.get(productId)!).supported).toBe(ok);
  });

  it('puts depthCm / availableCm on the validation issue', () => {
    const r = room();
    const item = at('g', 'b110', 4, 4);
    const d = dims.get('b110')!;
    const placed: PlacedEntry[] = [{ id: 'g', item, anchor: 'CEILING', dims: d, corners: [] } as unknown as PlacedEntry];
    const issues = ceilingRecessIssues(r, emptyScene('r'), placed);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.details).toMatchObject({ reason: 'recess-clearance', host: 'ceiling', depthCm: 12, availableCm: 8 });
  });

  it('the narrow pointer-move check reports the same numbers', () => {
    const scene = { ...emptyScene('r'), items: [at('g', 'b75', 4, 4)] };
    expect(ceilingRecessGuestRefusalDetail(room(), scene, dims, 'g')).toEqual({
      reason: 'recess-clearance',
      details: { depthCm: 9.5, availableCm: 8 },
    });
    expect(ceilingRecessGuestRefusalDetail(room({ ceilingAreas: [area('a', 2, 2, 4, 4, 0.02)] }), scene, dims, 'g')).toBeNull();
  });
});

describe('50 mm cut-out floor (S2b)', () => {
  const ringFor = (cutoutMm: number) => cutoutMm + 2 * RECESS_CIRCLE_LIP * 1000;
  it('a cut-out of 0.049 is cutout-size, 0.050 passes (synthetic: no real product reaches it)', () => {
    expect(RECESS_CIRCLE_MIN_CUTOUT).toBe(0.05);
    expect(geometry(room(), spot('tiny', ringFor(49), 60))).toMatchObject({ supported: false, reason: 'cutout-size' });
    expect(geometry(room(), spot('min', ringFor(50), 60)).supported).toBe(true);
  });
});

describe('recessDropFailures / newRecessDropOffenders (S2b, one predicate)', () => {
  const scene = { ...emptyScene('r'), items: [at('g', 'b75', 4, 4)] };
  const dropped = room({ ceilingAreas: [area('a', 2, 2, 4, 4, 0.02)] });

  it('a spot that fits under its drop is no failure', () => {
    expect(recessDropFailures(dropped, scene, dims).size).toBe(0);
  });

  it.each([
    ['the elevation shrinks below the minimum', room({ ceilingAreas: [area('a', 2, 2, 4, 4, 0.01)] }), 'recess-clearance'],
    ['the area is deleted', room(), 'recess-clearance'],
    ['the area moves off the spot', room({ ceilingAreas: [area('a', 0.5, 0.5, 1, 1, 0.02)] }), 'recess-clearance'],
    ['an edge comes within 3 cm of the ring', room({ ceilingAreas: [area('a', 2, 2, 2.02, 4, 0.02)] }), 'recess-margin'],
  ])('refuses the edit when %s', (_, next, reason) => {
    expect(newRecessDropOffenders(dropped, next, scene, dims)).toEqual(['g']);
    expect(recessDropFailures(next, scene, dims).get('g')?.reason).toBe(reason);
    // The server gate sees the very same spots.
    expect(newCeilingOffenders(dropped, next, scene, dims).recessSpots).toEqual(['g']);
  });

  it('does not blame the edit for a spot that already failed, and ignores Family A', () => {
    expect(newRecessDropOffenders(room(), room({ ceilingHeight: 2.8 }), scene, dims)).toEqual([]);
    const a = { ...emptyScene('r'), items: [at('g', 'a', 4, 4)] };
    expect(newRecessDropOffenders(dropped, room(), a, dims)).toEqual([]);
  });

  it('a deeper drop or a taller room is never refused', () => {
    expect(newRecessDropOffenders(dropped, room({ ceilingAreas: [area('a', 2, 2, 4, 4, 0.2)] }), scene, dims)).toEqual([]);
  });
});

describe('moving a spot across a drop edge (S2b)', () => {
  const dropped = room({ ceilingAreas: [area('a', 2, 2, 4, 4, 0.02)] });
  const refusal = (productId: string, x: number) =>
    ceilingRecessGuestRefusalDetail(dropped, { ...emptyScene('r'), items: [at('g', productId, x, 4)] }, dims, 'g')?.reason ?? null;

  it('is refused inside R + 3 cm of the edge and allowed outside it, from both sides', () => {
    // Ø75 ring radius 45.5 mm: the limit is 75.5 mm from the edge at x = 2.
    expect(refusal('b75', 2.07)).toBe('recess-margin'); // inside the drop, too close
    expect(refusal('b75', 2.08)).toBeNull();
    expect(refusal('a', 1.93)).toBe('recess-margin'); // flat side, too close (Family B is refused for clearance there first)
    expect(refusal('a', 1.92)).toBeNull();
  });

  it('drop to flat: a deep spot moved onto the flat part is refused for clearance, Family A is allowed', () => {
    expect(refusal('b75', 1.5)).toBe('recess-clearance');
    expect(refusal('a', 1.5)).toBeNull();
    // flat to drop: a Family B spot moved from the flat into the drop is fine away from the edge
    expect(refusal('b75', 4)).toBeNull();
  });
});
