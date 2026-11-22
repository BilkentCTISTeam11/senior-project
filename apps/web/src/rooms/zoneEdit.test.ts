import { polygonArea, validateZones } from '@keyif/scene-engine';
import type { RoomZone, Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import {
  cutToZones, deleteZone, newZoneId, polygonToZones, sameZones, snapZonePoint, suggestedCuts, updateZone, ZONE_TYPES, zonesBody, zoneProblemKey,
} from './zoneEdit';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const FLOOR = rect(6, 4);
const CUT = { a: [3, 0] as Vec2, b: [3, 4] as Vec2 };
const zone = (id: string, polygon: Vec2[], extra: Partial<RoomZone> = {}): RoomZone => ({ id, name: id, roomType: null, polygon, source: 'USER', ...extra });
const area = (z: RoomZone) => polygonArea(z.polygon);

describe('the zone types', () => {
  it('never offer TERRACE or GARDEN (the API rejects them), and keep the rest', () => {
    expect(ZONE_TYPES).not.toContain('TERRACE');
    expect(ZONE_TYPES).not.toContain('GARDEN');
    expect(ZONE_TYPES).toEqual(expect.arrayContaining(['KITCHEN', 'LIVING', 'DINING', 'HALLWAY']));
  });
});

describe('cutToZones: "Çizgiyle böl"', () => {
  it('makes two valid USER zones from one cut, each with the typed name and type', () => {
    const r = cutToZones({ floor: FLOOR, existing: [], cut: CUT, left: { name: ' Mutfak ', roomType: 'KITCHEN' }, right: { name: 'Salon', roomType: 'DINING' }, spaceRoomType: 'LIVING' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.zones.map((z) => [z.name, z.roomType, z.source])).toEqual([['Mutfak', 'KITCHEN', 'USER'], ['Salon', 'DINING', 'USER']]);
    expect(r.zones.map(area)).toEqual([expect.closeTo(12, 2), expect.closeTo(12, 2)]);
    expect(r.zones.every((z) => z.split && /^[A-Za-z0-9_-]{1,64}$/.test(z.id))).toBe(true);
    expect(validateZones(FLOOR, r.zones).ok).toBe(true);
    expect(r.added).toHaveLength(2);
  });
  it('a side typed like the room itself stays the room: one zone only', () => {
    const r = cutToZones({ floor: FLOOR, existing: [], cut: CUT, left: { name: 'Salon', roomType: 'LIVING' }, right: { name: 'Mutfak', roomType: 'KITCHEN' }, spaceRoomType: 'LIVING' });
    expect(r.ok && r.zones.map((z) => z.name)).toEqual(['Mutfak']);
  });
  it('a nameless side stays the room; no name at all is an error', () => {
    const one = cutToZones({ floor: FLOOR, existing: [], cut: CUT, left: { name: '  ', roomType: null }, right: { name: 'Mutfak', roomType: null }, spaceRoomType: null });
    expect(one.ok && one.zones).toHaveLength(1);
    expect(cutToZones({ floor: FLOOR, existing: [], cut: CUT, spaceRoomType: null })).toEqual({ ok: false, key: 'name' });
    expect(cutToZones({ floor: FLOOR, existing: [], cut: CUT, left: { name: 'x'.repeat(41), roomType: null }, spaceRoomType: null })).toEqual({ ok: false, key: 'name' });
  });
  it('refuses a cut that is a double tap, or leaves a part under 2 m²', () => {
    const named = { left: { name: 'A', roomType: null }, right: { name: 'B', roomType: null }, spaceRoomType: null };
    expect(cutToZones({ floor: FLOOR, existing: [], cut: { a: [3, 0], b: [3, 0.1] }, ...named })).toEqual({ ok: false, key: 'noCut' });
    expect(cutToZones({ floor: FLOOR, existing: [], cut: { a: [0.3, 0], b: [0.3, 4] }, ...named })).toEqual({ ok: false, key: 'tooSmall' });
  });
  it('refuses a ninth zone', () => {
    const big = rect(12, 8);
    const eight = Array.from({ length: 8 }, (_, i) => zone(`e${i}`, [[(i % 4) * 3, Math.floor(i / 4) * 2], [(i % 4) * 3 + 3, Math.floor(i / 4) * 2], [(i % 4) * 3 + 3, Math.floor(i / 4) * 2 + 2], [(i % 4) * 3, Math.floor(i / 4) * 2 + 2]]));
    expect(polygonToZones({ floor: big, existing: eight, points: [[1, 5], [5, 5], [5, 7], [1, 7]], label: { name: 'Dokuz', roomType: null } })).toEqual({ ok: false, key: 'limit' });
    expect(cutToZones({ floor: big, existing: eight, cut: { a: [6, 0], b: [6, 8] }, left: { name: 'A', roomType: null }, right: { name: 'B', roomType: null }, spaceRoomType: null }).ok).toBe(false);
  });
  it('derives the new zones minus the existing ones (no overlap error for a cut across an existing zone)', () => {
    const existing = [zone('z0', [[0, 0], [2, 0], [2, 4], [0, 4]])];
    const r = cutToZones({ floor: FLOOR, existing, cut: { a: [4, 0], b: [4, 4] }, left: { name: 'Sol', roomType: null }, right: { name: 'Sağ', roomType: null }, spaceRoomType: null });
    expect(r.ok && r.zones.map((z) => Math.round(area(z)))).toEqual([8, 8, 8]);
  });
});

describe('polygonToZones: "Alan çiz"', () => {
  const label = { name: 'Yemek', roomType: 'DINING' as const };
  it('clips an outline that sticks out of the room and keeps the part inside', () => {
    const r = polygonToZones({ floor: FLOOR, existing: [], points: [[1, 1], [8, 1], [8, 3], [1, 3]], label, id: 'zp_a' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.zones).toHaveLength(1);
    expect(area(r.zones[0]!)).toBeCloseTo(10, 2);
    expect(r.zones[0]!.polygon.every(([x]) => x <= 6.001)).toBe(true);
    expect(r.zones[0]).toMatchObject({ id: 'zp_a', name: 'Yemek', roomType: 'DINING', source: 'USER' });
  });
  it('a clockwise click order is accepted (the zone is stored counter-clockwise)', () => {
    const r = polygonToZones({ floor: FLOOR, existing: [], points: [[1, 1], [1, 3], [4, 3], [4, 1]], label });
    expect(r.ok && polygonArea(r.zones[0]!.polygon)).toBeCloseTo(6, 2);
  });
  it('rejects, with a key and no zone: too small, a bow tie, no name, overlap, outside the room', () => {
    expect(polygonToZones({ floor: FLOOR, existing: [], points: [[1, 1], [2, 1], [2, 2]], label })).toEqual({ ok: false, key: 'tooSmall' });
    expect(polygonToZones({ floor: FLOOR, existing: [], points: [[1, 1], [4, 3], [4, 1], [1, 3]], label })).toEqual({ ok: false, key: 'shape' });
    expect(polygonToZones({ floor: FLOOR, existing: [], points: [[1, 1], [4, 1], [4, 3]], label: { name: ' ', roomType: null } })).toEqual({ ok: false, key: 'name' });
    expect(polygonToZones({ floor: FLOOR, existing: [], points: [[1, 1], [4, 1]], label })).toEqual({ ok: false, key: 'shape' });
    expect(polygonToZones({ floor: FLOOR, existing: [], points: [[7, 1], [9, 1], [9, 3], [7, 3]], label })).toEqual({ ok: false, key: 'tooSmall' });
    const existing = [zone('z0', [[0, 0], [3, 0], [3, 4], [0, 4]])];
    expect(polygonToZones({ floor: FLOOR, existing, points: [[2, 1], [5, 1], [5, 3], [2, 3]], label })).toEqual({ ok: false, key: 'overlap' });
  });
  it('mints ids the API accepts', () => {
    expect(newZoneId()).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(newZoneId()).not.toBe(newZoneId());
  });
});

describe('rename, retype, delete', () => {
  const zones = [zone('zm_abc-123', [[0, 0], [3, 0], [3, 4], [0, 4]], { name: 'Odacık', roomType: 'STUDY' }), zone('zc_1_R', [[3, 0], [6, 0], [6, 4], [3, 4]])];
  it('renames and retypes without touching the rest, a P3-4d zm_ zone included', () => {
    const r = updateZone(zones, 'zm_abc-123', { name: ' Mutfak ', roomType: 'KITCHEN' }, FLOOR);
    expect(r.ok && r.zones[0]).toEqual({ ...zones[0], name: 'Mutfak', roomType: 'KITCHEN' });
    expect(r.ok && r.zones[1]).toEqual(zones[1]);
    expect(updateZone(zones, 'zm_abc-123', { name: '  ' }, FLOOR)).toEqual({ ok: false, key: 'name' });
    expect(updateZone(zones, 'nope', { name: 'x' }, FLOOR)).toEqual({ ok: false, key: 'name' });
    const none = updateZone(zones, 'zc_1_R', { roomType: null }, FLOOR);
    expect(none.ok && none.zones[1]!.roomType).toBeNull();
  });
  it('deletes any zone, a zm_ zone too (the merged room does not come back), and leaves the others as stored', () => {
    const r = deleteZone(zones, 'zm_abc-123', FLOOR);
    expect(r.ok && r.zones.map((z) => z.id)).toEqual(['zc_1_R']);
    const all = deleteZone(r.ok ? r.zones : [], 'zc_1_R', FLOOR);
    expect(all.ok && all.zones).toEqual([]);
  });
});

describe('the PATCH body and the stale check', () => {
  it('carries the stored zone keys only, with baseUpdatedAt, and no split key without a split', () => {
    const split = { a: [3, 0] as Vec2, b: [3, 4] as Vec2, side: 1 as const };
    const polluted = { ...zone('z1', [[0, 0], [3, 0], [3, 4], [0, 4]], { split }), labelPoint: [1, 1], area: 12 } as RoomZone;
    const body = zonesBody([polluted, zone('z2', [[3, 0], [6, 0], [6, 4], [3, 4]])], '2026-11-20T10:00:00.000Z');
    expect(Object.keys(body)).toEqual(['zones', 'baseUpdatedAt']);
    expect(body.baseUpdatedAt).toBe('2026-11-20T10:00:00.000Z');
    expect(Object.keys(body.zones[0]!)).toEqual(['id', 'name', 'roomType', 'polygon', 'split', 'source']);
    expect(Object.keys(body.zones[1]!)).toEqual(['id', 'name', 'roomType', 'polygon', 'source']);
  });
  it('sameZones tells a changed list from an unchanged one (absent = none)', () => {
    expect(sameZones(undefined, [])).toBe(true);
    expect(sameZones([zone('a', FLOOR)], [zone('a', FLOOR)])).toBe(true);
    expect(sameZones([zone('a', FLOOR)], [zone('b', FLOOR)])).toBe(false);
  });
  it('maps engine reasons to Turkish text keys', () => {
    expect(zoneProblemKey('At most 8 zones.')).toBe('limit');
    expect(zoneProblemKey('Zones overlap.')).toBe('overlap');
    expect(zoneProblemKey('The zone leaves the floor.')).toBe('outside');
    expect(zoneProblemKey('A zone must be at least 2 m².')).toBe('tooSmall');
    expect(zoneProblemKey('A zone must be at least 1.2 m wide.')).toBe('tooNarrow');
    expect(zoneProblemKey('something new')).toBe('invalid');
  });
});

describe('snapZonePoint', () => {
  const L: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]];
  it('snaps to the end of a suggested cut first, then a corner, then a wall', () => {
    const cuts = suggestedCuts(L);
    expect(cuts.length).toBeGreaterThan(0);
    const corner = cuts[0]!.a;
    expect(snapZonePoint(L, [], cuts, [corner[0] + 0.1, corner[1] + 0.1])).toMatchObject({ point: corner, kind: 'cut' });
    expect(snapZonePoint(FLOOR, [], [], [0.1, 0.1])).toEqual({ point: [0, 0], kind: 'corner' });
    expect(snapZonePoint(FLOOR, [], [], [2, 0.1])).toEqual({ point: [2, 0], kind: 'wall' });
    expect(snapZonePoint(FLOOR, [], [], [2, 2])).toEqual({ point: [2, 2], kind: 'free' });
  });
  it('snaps to a zone corner, and refuses a free point outside the room unless the area tool allows it', () => {
    const zones = [zone('z', [[0, 0], [3, 0], [3, 4], [0, 4]])];
    expect(snapZonePoint(FLOOR, zones, [], [3.1, 3.9])).toEqual({ point: [3, 4], kind: 'corner' });
    expect(snapZonePoint(FLOOR, [], [], [8, 2])).toBeNull();
    expect(snapZonePoint(FLOOR, [], [], [8, 2], { allowOutside: true })).toEqual({ point: [8, 2], kind: 'free' });
  });
});
