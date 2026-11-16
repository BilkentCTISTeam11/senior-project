import { homeViewAngle, rotatePlanPoint } from '@keyif/scene-engine';
import { expect, it } from 'vitest';
import { unitFootprintToBuilding } from './footprint';
import { defaultUnitRotation } from './unitPlacement';
import type { HomeDetail } from '../rooms/homes.api';

type P = [number, number];
const deg = (d: number) => (d * Math.PI) / 180;
const turned = (poly: P[], d: number): P[] => poly.map((p) => rotatePlanPoint(p, deg(d)));
const rect: P[] = [[0, 0], [6, 0], [6, 4], [0, 4]];
const space = (id: string, polygon: P[], over: Record<string, unknown> = {}) => ({
  id, levelId: 'l0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: polygon, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
  ...over,
});
const home = (spaces: unknown[]) => ({ id: 'h', name: 'H', customName: null, createdAt: '', updatedAt: '', levels: [{ id: 'l0', name: 'G', elevation: 0, sortOrder: 0 }], spaces, connections: [] }) as unknown as HomeDetail;

/** Every edge of the ring runs along x or z (within a millimetre over its length). */
const axisAligned = (ring: P[]) => ring.every((a, i) => {
  const b = ring[(i + 1) % ring.length]!;
  return Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) < 1e-6;
});

it('starts a new placement at -homeViewAngle(home) so the walls are square to the building grid', () => {
  for (const wallAngle of [30, -20, 16, 44, -44, 10]) {
    const poly = turned(rect, wallAngle);
    const h = home([space('a', poly)]);
    const rotation = defaultUnitRotation(h);
    expect(rotation).toBeCloseTo(-homeViewAngle(h), 12);
    const inBuilding = unitFootprintToBuilding(poly, { bx: 7, bz: -3, bRotationY: rotation })!;
    expect(axisAligned(inBuilding), `wall angle ${wallAngle}`).toBe(true);
  }
});

it('a home scanned 30 degrees off axis gets 30 degrees (rotateY turns the other way than the plan view angle)', () => {
  const h = home([space('a', turned(rect, 30))]);
  expect(homeViewAngle(h)).toBeCloseTo(deg(-30), 9);
  expect(defaultUnitRotation(h)).toBeCloseTo(deg(30), 9);
});

it('uses the rooms as placed in the home frame (a room pose counts) and every level', () => {
  const h = home([space('a', rect, { rotationY: deg(-25), x: 3, z: 1 }), space('b', rect, { levelId: 'l1', rotationY: deg(-25) })]);
  const rotation = defaultUnitRotation(h);
  expect(rotation).toBeCloseTo(-homeViewAngle(h), 12);
  expect(Math.abs(rotation)).toBeGreaterThan(deg(20));
});

it('is exactly 0 (never -0) for a straight home, a home with no placed rooms and no home at all', () => {
  expect(Object.is(defaultUnitRotation(home([space('a', rect)])), 0)).toBe(true);
  expect(Object.is(defaultUnitRotation(home([space('a', rect, { placed: false })])), 0)).toBe(true);
  expect(Object.is(defaultUnitRotation(home([])), 0)).toBe(true);
  expect(Object.is(defaultUnitRotation(undefined), 0)).toBe(true);
});

it('stays inside (-pi, pi]', () => {
  for (const wallAngle of [44.9, -44.9, 1.5, -1.5]) {
    const r = defaultUnitRotation(home([space('a', turned(rect, wallAngle))]));
    expect(r).toBeGreaterThan(-Math.PI);
    expect(r).toBeLessThanOrEqual(Math.PI);
  }
});
