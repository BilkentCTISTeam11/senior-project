import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, RoomTypeSchema, RoomZoneSchema } from './index';

const room = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 4],
    [0, 4],
  ],
  ceilingHeight: 2.7,
  structures: [{ id: 'c1', kind: 'COLUMN', x: 1, z: 1, width: 0.3, depth: 0.3 }],
  raisedAreas: [{ id: 'r', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 }],
};
const zone = (extra: Record<string, unknown> = {}) => ({
  id: 'z1',
  name: 'Mutfak',
  roomType: 'KITCHEN',
  polygon: [
    [0, 0],
    [3, 0],
    [3, 4],
    [0, 4],
  ],
  source: 'SECTION',
  ...extra,
});

// Copied from apps/api/prisma/schema.prisma, `enum RoomType` (line 507): the zod enum must stay in step with it.
const PRISMA_ROOM_TYPES = [
  'LIVING', 'DINING', 'KITCHEN', 'BEDROOM', 'KIDS', 'BATHROOM', 'WC', 'HALLWAY', 'STUDY', 'LAUNDRY',
  'OUTDOOR', 'OFFICE', 'RETAIL', 'HOSPITALITY', 'GYM', 'CLINIC', 'SCHOOL', 'WAREHOUSE', 'ENTRANCE', 'TERRACE', 'GARDEN',
];

describe('RoomDocument.zones (P3-4 S1)', () => {
  it('a document without zones parses exactly as before: no key is injected', () => {
    const parsed = RoomDocumentSchema.parse(room);
    expect('zones' in parsed).toBe(false);
    expect(parsed).toEqual(RoomDocumentSchema.parse(JSON.parse(JSON.stringify(room))));
    expect(Object.keys(parsed).sort()).toEqual(
      ['capturedObjects', 'ceilingAreas', 'ceilingHeight', 'floorPolygon', 'openings', 'originClass', 'raisedAreas', 'schemaVersion', 'source', 'structures'],
    );
  });

  it('real rooms (the Evim home fixture of scene-engine) parse as before: no zones key appears and nothing else changes', () => {
    const home = JSON.parse(readFileSync(new URL('../../scene-engine/src/__fixtures__/evimStairHome.json', import.meta.url), 'utf8')) as {
      spaces: { room: { floorPolygon: number[][]; ceilingHeight: number; openings: unknown[]; structures?: unknown[]; structureOpenings?: unknown[]; raisedAreas: unknown[] } }[];
    };
    let checked = 0;
    for (const { room: r } of home.spaces) {
      const doc = { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: r.floorPolygon, ceilingHeight: r.ceilingHeight, openings: r.openings, structures: r.structures, structureOpenings: r.structureOpenings, raisedAreas: r.raisedAreas };
      const parsed = RoomDocumentSchema.parse(doc);
      expect('zones' in parsed).toBe(false);
      expect(JSON.stringify(parsed)).not.toContain('zones');
      expect(RoomDocumentSchema.parse(parsed)).toEqual(parsed); // idempotent
      // The same document with an explicit empty list differs only by that key.
      expect(RoomDocumentSchema.parse({ ...doc, zones: [] })).toEqual({ ...parsed, zones: [] });
      checked++;
    }
    expect(checked).toBe(home.spaces.length);
  });

  it('keeps zones when present and accepts a split', () => {
    const z = zone({ split: { a: [3, 0], b: [3, 4], side: -1 } });
    expect(RoomDocumentSchema.parse({ ...room, zones: [z] }).zones).toEqual([z]);
    expect(RoomDocumentSchema.parse({ ...room, zones: [] }).zones).toEqual([]);
    expect(RoomZoneSchema.parse(zone({ roomType: null })).roomType).toBeNull();
  });

  it('rejects more than 8 zones, a 33-vertex polygon, an empty or long name and an unknown roomType', () => {
    expect(RoomDocumentSchema.safeParse({ ...room, zones: Array.from({ length: 8 }, (_, i) => zone({ id: `z${i}` })) }).success).toBe(true);
    expect(RoomDocumentSchema.safeParse({ ...room, zones: Array.from({ length: 9 }, (_, i) => zone({ id: `z${i}` })) }).success).toBe(false);
    const ring = (n: number) => Array.from({ length: n }, (_, i) => [Math.cos((i / n) * 6.28), Math.sin((i / n) * 6.28)]);
    expect(RoomZoneSchema.safeParse(zone({ polygon: ring(32) })).success).toBe(true);
    expect(RoomZoneSchema.safeParse(zone({ polygon: ring(33) })).success).toBe(false);
    expect(RoomZoneSchema.safeParse(zone({ polygon: ring(2) })).success).toBe(false);
    expect(RoomZoneSchema.safeParse(zone({ name: '' })).success).toBe(false);
    expect(RoomZoneSchema.safeParse(zone({ name: 'x'.repeat(41) })).success).toBe(false);
    expect(RoomZoneSchema.safeParse(zone({ name: 'x'.repeat(40) })).success).toBe(true);
    expect(RoomZoneSchema.safeParse(zone({ roomType: 'GARAGE' })).success).toBe(false);
    expect(RoomZoneSchema.safeParse(zone({ source: 'AI' })).success).toBe(false);
    expect(RoomZoneSchema.safeParse(zone({ split: { a: [0, 0], b: [1, 1], side: 0 } })).success).toBe(false);
  });

  it('P3-2m: TERRACE and GARDEN are not zone room types', () => {
    expect(RoomZoneSchema.safeParse(zone({ roomType: 'GARDEN' })).success).toBe(false);
    expect(RoomZoneSchema.safeParse(zone({ roomType: 'TERRACE' })).success).toBe(false);
    expect(RoomZoneSchema.safeParse(zone({ roomType: 'ENTRANCE' })).success).toBe(true);
  });

  it('RoomTypeSchema accepts every Prisma RoomType literal and nothing else', () => {
    expect([...RoomTypeSchema.options].sort()).toEqual([...PRISMA_ROOM_TYPES].sort());
    for (const t of PRISMA_ROOM_TYPES) expect(RoomTypeSchema.safeParse(t).success).toBe(true);
    expect(RoomTypeSchema.safeParse('living').success).toBe(false);
  });
});
