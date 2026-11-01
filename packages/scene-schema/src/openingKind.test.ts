import { describe, expect, it } from 'vitest';
import {
  CAPTURE_KEYS,
  effectiveOpeningKind,
  entranceOpeningIndex,
  isEntranceOpening,
  kindAllowed,
  OPENING_KIND_REGISTRY_KEY,
  OpeningKindSchema,
  OpeningTypeSchema,
  parseRoomDocument,
  RoomOpeningSchema,
  StructureOpeningSchema,
  type OpeningKind,
  type OpeningType,
} from './index';

const opening = {
  id: 'o1',
  wallIndex: 0,
  type: 'DOOR',
  width: 0.9,
  height: 2.1,
  sillHeight: 0,
  offset: 0.5,
  swing: 'NONE',
} as const;

const room = {
  schemaVersion: 1,
  source: 'CAPTURE',
  floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
  ceilingHeight: 2.7,
  openings: [opening],
  originClass: 'A',
};

describe('opening kind (P3-2f1)', () => {
  it('parses an old document without kind or captureConfidence and leaves both absent', () => {
    const doc = parseRoomDocument(room);
    expect(doc.openings[0]).toEqual(opening);
    expect('kind' in doc.openings[0]!).toBe(false);
    expect('captureConfidence' in doc.openings[0]!).toBe(false);
  });

  it('keeps kind and captureConfidence when present', () => {
    const doc = parseRoomDocument({
      ...room,
      openings: [{ ...opening, kind: 'SLIDING_DOOR', captureConfidence: 'medium' }],
    });
    expect(doc.openings[0]).toMatchObject({ kind: 'SLIDING_DOOR', captureConfidence: 'medium' });
  });

  it('rejects unknown kind and confidence values', () => {
    expect(RoomOpeningSchema.safeParse({ ...opening, kind: 'UNKNOWN' }).success).toBe(false);
    expect(RoomOpeningSchema.safeParse({ ...opening, kind: null }).success).toBe(false);
    expect(RoomOpeningSchema.safeParse({ ...opening, captureConfidence: 'certain' }).success).toBe(false);
  });

  it('parses a kind that does not fit its type (lenient read) and ignores it in effectiveOpeningKind', () => {
    const parsed = RoomOpeningSchema.parse({ ...opening, type: 'WINDOW', kind: 'PASSAGE' });
    expect(parsed.kind).toBe('PASSAGE');
    expect(effectiveOpeningKind(parsed)).toBe('WINDOW');
  });

  it('kindAllowed matches the spec table for every kind and type', () => {
    const allowed: Record<OpeningKind, OpeningType[]> = {
      DOOR: ['DOOR'],
      SLIDING_DOOR: ['DOOR'],
      WINDOW: ['WINDOW'],
      FIXED_GLAZING: ['WINDOW'],
      FOLDING_GLAZING: ['DOOR', 'WINDOW'],
      PASSAGE: ['OPENING'],
    };
    for (const kind of OpeningKindSchema.options) {
      for (const type of OpeningTypeSchema.options) {
        expect(kindAllowed(kind, type), `${kind} on ${type}`).toBe(allowed[kind].includes(type));
      }
    }
  });

  it('effectiveOpeningKind uses an allowed kind, else the type default', () => {
    expect(effectiveOpeningKind({ type: 'DOOR' })).toBe('DOOR');
    expect(effectiveOpeningKind({ type: 'WINDOW' })).toBe('WINDOW');
    expect(effectiveOpeningKind({ type: 'OPENING' })).toBe('PASSAGE');
    for (const kind of OpeningKindSchema.options) {
      for (const type of OpeningTypeSchema.options) {
        const effective = effectiveOpeningKind({ type, kind });
        expect(kindAllowed(effective, type)).toBe(true);
        if (kindAllowed(kind, type)) expect(effective).toBe(kind);
      }
    }
  });

  it('OPENING_KIND_REGISTRY_KEY names live registry keys for every kind', () => {
    expect(Object.keys(OPENING_KIND_REGISTRY_KEY).sort()).toEqual([...OpeningKindSchema.options].sort());
    for (const key of Object.values(OPENING_KIND_REGISTRY_KEY)) {
      if (key !== null) expect(CAPTURE_KEYS).toContain(key);
    }
    expect(OPENING_KIND_REGISTRY_KEY.FIXED_GLAZING).toBeNull();
    expect(OPENING_KIND_REGISTRY_KEY.FOLDING_GLAZING).toBeNull();
  });

  it('the entrance is the first DOOR that is not folding glazing; a sliding door counts (P3-2f4)', () => {
    expect(isEntranceOpening({ type: 'DOOR' })).toBe(true);
    expect(isEntranceOpening({ type: 'DOOR', kind: 'SLIDING_DOOR' })).toBe(true);
    expect(isEntranceOpening({ type: 'DOOR', kind: 'FOLDING_GLAZING' })).toBe(false);
    // A kind that does not fit the type is ignored at read time.
    expect(isEntranceOpening({ type: 'DOOR', kind: 'FIXED_GLAZING' })).toBe(true);
    expect(isEntranceOpening({ type: 'WINDOW', kind: 'FOLDING_GLAZING' })).toBe(false);
    expect(isEntranceOpening({ type: 'OPENING' })).toBe(false);
    expect(entranceOpeningIndex([{ type: 'WINDOW' }, { type: 'DOOR', kind: 'FOLDING_GLAZING' }, { type: 'DOOR' }])).toBe(2);
    expect(entranceOpeningIndex([{ type: 'DOOR', kind: 'FOLDING_GLAZING' }])).toBe(-1);
  });
});

describe('structure-opening kind (P3-2g §3)', () => {
  const structureOpening = {
    id: 'so1',
    structureId: 'w1',
    type: 'DOOR',
    width: 0.8,
    height: 2,
    sillHeight: 0,
    offset: 0.3,
    swing: 'NONE',
  } as const;
  const withHost = {
    ...room,
    structures: [{ id: 'w1', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 }],
  };

  it('parses an old structure opening without kind or captureConfidence and leaves both absent', () => {
    const doc = parseRoomDocument({ ...withHost, structureOpenings: [structureOpening] });
    expect(doc.structureOpenings?.[0]).toEqual(structureOpening);
    expect('kind' in doc.structureOpenings![0]!).toBe(false);
    expect('captureConfidence' in doc.structureOpenings![0]!).toBe(false);
  });

  it('keeps kind and captureConfidence when present', () => {
    const doc = parseRoomDocument({
      ...withHost,
      structureOpenings: [{ ...structureOpening, kind: 'SLIDING_DOOR', captureConfidence: 'low' }],
    });
    expect(doc.structureOpenings?.[0]).toMatchObject({ kind: 'SLIDING_DOOR', captureConfidence: 'low' });
  });

  it('rejects unknown kind and confidence values', () => {
    expect(StructureOpeningSchema.safeParse({ ...structureOpening, kind: 'UNKNOWN' }).success).toBe(false);
    expect(StructureOpeningSchema.safeParse({ ...structureOpening, kind: null }).success).toBe(false);
    expect(StructureOpeningSchema.safeParse({ ...structureOpening, captureConfidence: 'certain' }).success).toBe(false);
  });

  it('parses a kind that does not fit its type (lenient read) and ignores it in effectiveOpeningKind', () => {
    const parsed = StructureOpeningSchema.parse({ ...structureOpening, type: 'OPENING', kind: 'DOOR' });
    expect(parsed.kind).toBe('DOOR');
    expect(effectiveOpeningKind(parsed)).toBe('PASSAGE');
  });
});
