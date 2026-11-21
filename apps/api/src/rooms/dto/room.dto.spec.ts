import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CaptureHomeRoomDto } from '../../homes/capture/dto/home-capture.dto';
import { CaptureRoomDto, CreatePolygonRoomDto, CreateRectRoomDto, UpdateRoomDto } from './room.dto';

/** The global pipe of `main.ts`. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});
const body = (extra: Record<string, unknown> = {}) => ({
  name: 'Tarama',
  ceilingHeight: 2.6,
  floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
  openings: [],
  capturedObjects: [],
  ...extra,
});
/** The pipe's messages for a rejected body; empty when it passed. */
async function messages(run: () => Promise<unknown>): Promise<string[]> {
  try {
    await run();
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}
const door = { structureId: 'w-0', type: 'DOOR', width: 0.8, height: 2, offset: 0.5 };

describe('CaptureRoomDto.structureOpenings (P3-2g §5.1)', () => {
  const capture = (value: unknown) => pipe.transform(value, { type: 'body', metatype: CaptureRoomDto });

  it('is optional, and accepts kind and confidence on each item', async () => {
    expect((await capture(body())).structureOpenings).toBeUndefined();
    const dto = await capture(body({ structureOpenings: [{ ...door, kind: 'SLIDING_DOOR', captureConfidence: 'low' }] }));
    expect(dto.structureOpenings).toEqual([expect.objectContaining({ kind: 'SLIDING_DOOR', captureConfidence: 'low' })]);
  });

  it.each([
    ['null', null],
    ['an object', { structureId: 'w-0' }],
    ['21 items', Array.from({ length: 21 }, () => door)],
    ['a null kind', [{ ...door, kind: null }]],
    ['an unknown kind', [{ ...door, kind: 'GATE' }]],
    ['an unknown confidence', [{ ...door, captureConfidence: 'certain' }]],
    ['a 0.29 m width', [{ ...door, width: 0.29 }]],
    ['an unknown field', [{ ...door, colour: 'red' }]],
  ])('rejects %s with a 400', async (_label, structureOpenings) => {
    const errors = await messages(() => capture(body({ structureOpenings })));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((m) => m.includes('structureOpenings')), JSON.stringify(errors)).toBe(true);
  });

  it('the home capture body inherits the rule', async () => {
    const home = (value: unknown) => pipe.transform(value, { type: 'body', metatype: CaptureHomeRoomDto });
    const errors = await messages(() => home(body({ structureOpenings: null })));
    expect(errors.some((m) => m.includes('structureOpenings'))).toBe(true);
  });
});

describe('UpdateRoomDto.capturedObjectVisibility (P3-2g-f §12 A2)', () => {
  const update = (value: unknown) => pipe.transform(value, { type: 'body', metatype: UpdateRoomDto });
  it('accepts up to 50 { id, visible } entries', async () => {
    const dto = await update({ capturedObjectVisibility: [{ id: 'cab', visible: false }] });
    expect(dto.capturedObjectVisibility).toEqual([{ id: 'cab', visible: false }]);
    expect((await update({})).capturedObjectVisibility).toBeUndefined();
    const fifty = Array.from({ length: 50 }, (_, i) => ({ id: `o${i}`, visible: true }));
    expect((await update({ capturedObjectVisibility: fifty })).capturedObjectVisibility).toHaveLength(50);
  });
  it.each([
    ['51 entries', Array.from({ length: 51 }, (_, i) => ({ id: `o${i}`, visible: true }))],
    ['a missing visible', [{ id: 'cab' }]],
    ['a non-boolean visible', [{ id: 'cab', visible: 'no' }]],
    ['the string "false"', [{ id: 'cab', visible: 'false' }]],
    ['an empty id', [{ id: '', visible: true }]],
    ['an extra field', [{ id: 'cab', visible: true, deleted: true }]],
    ['not an array', { id: 'cab', visible: true }],
  ])('rejects %s with a 400', async (_label, capturedObjectVisibility) => {
    const errors = await messages(() => update({ capturedObjectVisibility }));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((m) => m.includes('capturedObjectVisibility')), JSON.stringify(errors)).toBe(true);
  });
});

describe('UpdateRoomDto.shapes (LV-8a stale-client marker)', () => {
  const update = (value: unknown) => pipe.transform(value, { type: 'body', metatype: UpdateRoomDto });

  it('accepts an integer from 2 to 9 next to a full list, and is optional', async () => {
    expect((await update({ name: 'x' })).shapes).toBeUndefined();
    for (const shapes of [2, 3, 9]) expect((await update({ shapes, raisedAreas: [], baseUpdatedAt: '2026-01-01T00:00:00.000Z' })).shapes).toBe(shapes);
  });

  it('refuses 0, 1, 10, a fraction and text; the create routes do not take it (forbidNonWhitelisted)', async () => {
    for (const shapes of [0, 1, 10, 2.5, 'two']) expect((await messages(() => update({ shapes }))).length).toBeGreaterThan(0);
    const capture = await messages(() => pipe.transform(body({ shapes: 2 }), { type: 'body', metatype: CaptureRoomDto }));
    expect(capture.join(' ')).toContain('shapes');
  });
});

describe('zones on the update, create and capture bodies (P3-4 S2)', () => {
  const zone = { id: 'kitchen', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[2, 0], [4, 0], [4, 4], [2, 4]], source: 'USER' };
  const update = (value: unknown) => pipe.transform(value, { type: 'body', metatype: UpdateRoomDto });
  const capture = (value: unknown) => pipe.transform(value, { type: 'body', metatype: CaptureRoomDto });
  const polygon = (value: unknown) => pipe.transform(value, { type: 'body', metatype: CreatePolygonRoomDto });
  const rect = (value: unknown) => pipe.transform(value, { type: 'body', metatype: CreateRectRoomDto });

  it('is optional on every body and accepts a free zone, a null roomType and a split zone', async () => {
    expect((await update({})).zones).toBeUndefined();
    expect((await update({ zones: [] })).zones).toEqual([]);
    const split = { ...zone, id: 'cut', roomType: null, split: { a: [2, 0], b: [2, 4], side: -1 }, source: 'GEOMETRY' };
    expect((await update({ zones: [zone, split] })).zones).toHaveLength(2);
    expect((await capture(body({ zones: [zone] }))).zones).toHaveLength(1);
    expect((await polygon({ name: 'p', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], zones: [zone] })).zones).toHaveLength(1);
    expect((await rect({ name: 'r', ceilingHeight: 2.6, width: 4, depth: 4, zones: [zone] })).zones).toHaveLength(1);
  });

  it('the home capture body inherits the rule (its other required fields are not at issue here)', async () => {
    const home = (zones: unknown) => messages(() => pipe.transform(body({ zones }), { type: 'body', metatype: CaptureHomeRoomDto }));
    expect((await home([zone])).filter((m) => m.includes('zones'))).toEqual([]);
    expect((await home([{ ...zone, name: '' }])).some((m) => m.includes('zones'))).toBe(true);
  });

  it.each([
    ['null', null],
    ['9 zones', Array.from({ length: 9 }, (_, i) => ({ ...zone, id: `z${i}` }))],
    ['not an array', zone],
    ['an empty name', [{ ...zone, name: '' }]],
    ['a 41-character name', [{ ...zone, name: 'x'.repeat(41) }]],
    ['a missing name', [{ ...zone, name: undefined }]],
    ['an id with a space', [{ ...zone, id: 'a b' }]],
    ['an empty id', [{ ...zone, id: '' }]],
    ['an unknown roomType', [{ ...zone, roomType: 'GARAGE' }]],
    ['a missing roomType', [{ ...zone, roomType: undefined }]],
    ['a 2-point polygon', [{ ...zone, polygon: [[0, 0], [1, 0]] }]],
    ['a 33-point polygon', [{ ...zone, polygon: Array.from({ length: 33 }, (_, i) => [i, i % 2]) }]],
    ['a non-finite coordinate', [{ ...zone, polygon: [[0, 0], [4, 0], [Number.POSITIVE_INFINITY, 4]] }]],
    ['a string coordinate', [{ ...zone, polygon: [[0, 0], [4, 0], ['4', 4]] }]],
    ['a 3-component point', [{ ...zone, polygon: [[0, 0], [4, 0], [4, 4, 4]] }]],
    ['an unknown source', [{ ...zone, source: 'AI' }]],
    ['a confirmed flag (only confirmed zones are stored)', [{ ...zone, confirmed: true }]],
    ['a null split', [{ ...zone, split: null }]],
    ['a split side of 0', [{ ...zone, split: { a: [2, 0], b: [2, 4], side: 0 } }]],
    ['a split point with one number', [{ ...zone, split: { a: [2], b: [2, 4], side: 1 } }]],
    ['an unknown split field', [{ ...zone, split: { a: [2, 0], b: [2, 4], side: 1, extra: 1 } }]],
  ])('rejects %s with a 400 naming zones', async (_label, zones) => {
    for (const run of [
      () => update({ zones }),
      () => capture(body({ zones })),
      () => polygon({ name: 'p', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], zones }),
    ]) {
      const errors = await messages(run);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.every((m) => m.includes('zones')), JSON.stringify(errors)).toBe(true);
    }
  });
});

describe('UpdateRoomDto.wallThickness (LV-8k)', () => {
  const update = (value: unknown) => pipe.transform({ wallThickness: value }, { type: 'body', metatype: UpdateRoomDto });
  it('accepts a list of { wallId, thickness } with a number or null, and is optional', async () => {
    expect((await pipe.transform({}, { type: 'body', metatype: UpdateRoomDto })).wallThickness).toBeUndefined();
    const dto = await update([{ wallId: 'a-1', thickness: 0.25 }, { wallId: 'b', thickness: null }]);
    expect(dto.wallThickness).toEqual([{ wallId: 'a-1', thickness: 0.25 }, { wallId: 'b', thickness: null }]);
  });
  it('the range is not a DTO rule (the service answers WALL_THICKNESS_INVALID with a reason)', async () => {
    expect((await update([{ wallId: 'a', thickness: 5 }])).wallThickness).toHaveLength(1);
  });
  it('allows 40 entries and refuses 41', async () => {
    const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ wallId: `w${i}`, thickness: 0.2 }));
    expect((await update(entries(40))).wallThickness).toHaveLength(40);
    expect((await messages(() => update(entries(41)))).join(' ')).toMatch(/wallThickness/);
  });
  it.each<[string, unknown]>([
    ['null', null],
    ['not an array', { wallId: 'a', thickness: 0.2 }],
    ['a missing thickness', [{ wallId: 'a' }]],
    ['a string thickness', [{ wallId: 'a', thickness: '0.2' }]],
    ['NaN', [{ wallId: 'a', thickness: NaN }]],
    ['a bad wall id', [{ wallId: 'a b', thickness: 0.2 }]],
    ['a missing wall id', [{ thickness: 0.2 }]],
    ['an unknown key', [{ wallId: 'a', thickness: 0.2, extra: 1 }]],
  ])('refuses %s', async (_name, value) => {
    expect((await messages(() => update(value))).length).toBeGreaterThan(0);
  });
});
