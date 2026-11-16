import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CaptureHomeRoomDto, CaptureLayoutDto } from '../capture/dto/home-capture.dto';
import { CreateConnectionDto, CreateLevelDto, MoveSpaceDto, UpdateConnectionDto, UpdateHomeDto, UpdateLevelDto, UpdatePlacementsDto, UpdateSpaceDto } from './home.dto';

/** The global pipe of `main.ts`: `null`, `""` and booleans must not slip through `enableImplicitConversion`. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});
type Ctor = new () => object;
const run = (metatype: Ctor, value: unknown) => pipe.transform(value, { type: 'body', metatype });
async function rejected(metatype: Ctor, value: unknown): Promise<string[] | null> {
  try {
    await run(metatype, value);
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}
const ID = '11111111-1111-4111-8111-111111111111';
const BAD = [['null', null], ['an empty string', ''], ['true', true], ['false', false], ['a numeric string', '1']] as const;

describe('home DTOs: optional but not nullable fields', () => {
  it.each([
    [UpdateSpaceDto, 'x'], [UpdateSpaceDto, 'z'], [UpdateSpaceDto, 'rotationY'], [UpdateSpaceDto, 'elevation'],
    [UpdateLevelDto, 'elevation'], [UpdateLevelDto, 'sortOrder'],
  ] as const)('%o.%s rejects null, "", booleans and numeric strings, and accepts absent and a number', async (dto, field) => {
    for (const [label, value] of BAD) {
      const errors = await rejected(dto, { [field]: value });
      expect(errors, `${field}: ${label}`).not.toBeNull();
      expect(errors!.every((m) => m.includes(field))).toBe(true);
    }
    expect(await rejected(dto, {})).toBeNull();
    expect(await rejected(dto, { [field]: 1 })).toBeNull();
  });

  it.each([
    [UpdateSpaceDto, 'levelId'], [UpdateSpaceDto, 'kind'], [UpdateLevelDto, 'name'],
    [UpdateConnectionDto, 'spaceAId'], [UpdateConnectionDto, 'spaceBId'],
  ] as const)('%o.%s rejects null, booleans and "" ', async (dto, field) => {
    for (const [label, value] of [['null', null], ['an empty string', ''], ['true', true], ['a number', 5]] as const) {
      expect(await rejected(dto, { [field]: value }), `${field}: ${label}`).not.toBeNull();
    }
    expect(await rejected(dto, {})).toBeNull();
  });

  it.each([UpdateHomeDto, CreateLevelDto, UpdateLevelDto, UpdateSpaceDto, UpdateConnectionDto])('%o: baseUpdatedAt null / "" / boolean is a 400, a date passes', async (dto) => {
    const base = dto === UpdateHomeDto ? { name: 'Ev' } : dto === CreateLevelDto ? { name: 'K', elevation: 0 } : {};
    for (const [, value] of BAD) {
      expect(await rejected(dto, { ...base, baseUpdatedAt: value })).not.toBeNull();
    }
    expect(await rejected(dto, { ...base, baseUpdatedAt: '2026-11-10T10:00:00.000Z' })).toBeNull();
    expect(await rejected(dto, base)).toBeNull();
  });

  it('required fields are not coerced either', async () => {
    for (const [, value] of BAD) {
      expect(await rejected(CreateLevelDto, { name: 'K', elevation: value })).not.toBeNull();
    }
    expect(await rejected(CreateLevelDto, { name: true, elevation: 0 })).not.toBeNull();
    expect(await rejected(CreateLevelDto, { name: 5, elevation: 0 })).not.toBeNull();
    expect(await rejected(MoveSpaceDto, { roomId: ID, levelId: ID, x: null })).not.toBeNull();
    expect(await rejected(MoveSpaceDto, { roomId: ID, levelId: ID, rotationY: '' })).not.toBeNull();
    expect(await rejected(CreateConnectionDto, { kind: true, spaceAId: ID })).not.toBeNull();
  });

  it('documented nullable fields keep working', async () => {
    expect(await rejected(UpdateHomeDto, { name: null })).toBeNull();
    expect(await rejected(UpdateSpaceDto, { roomType: null })).toBeNull();
    expect(await rejected(UpdateConnectionDto, { params: null })).toBeNull();
    expect(await rejected(CreateConnectionDto, { kind: 'DOOR', spaceAId: ID, spaceBId: null, openingAId: null, openingBId: null, params: null })).toBeNull();
    // ... but they are still typed: no coercion of a boolean into a string
    expect(await rejected(CreateConnectionDto, { kind: 'DOOR', spaceAId: ID, openingAId: true })).not.toBeNull();
    expect(await rejected(UpdateHomeDto, { name: true })).not.toBeNull();
  });
});

describe('home capture DTOs: the same rules', () => {
  const room = (extra: Record<string, unknown> = {}) => ({
    name: 'Oda', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects: [],
    captureKey: ID, levelElevation: 0, levelName: 'Zemin', kind: 'ROOM', x: 0, z: 0, rotationY: 0, elevation: 0,
    ...extra,
  });
  it('accepts a complete body', async () => {
    expect(await rejected(CaptureHomeRoomDto, room())).toBeNull();
  });
  it.each(['x', 'z', 'rotationY', 'elevation', 'levelElevation'])('rejects %s as null, "" and a boolean', async (field) => {
    for (const value of [null, '', true]) {
      expect(await rejected(CaptureHomeRoomDto, room({ [field]: value })), `${field}: ${String(value)}`).not.toBeNull();
    }
  });
  it.each(['homeId', 'homeName', 'placed'])('rejects %s null', async (field) => {
    expect(await rejected(CaptureHomeRoomDto, room({ [field]: null }))).not.toBeNull();
  });
  it('rejects roomType true, accepts roomType null; unplaced rooms need no position', async () => {
    expect(await rejected(CaptureHomeRoomDto, room({ roomType: true }))).not.toBeNull();
    expect(await rejected(CaptureHomeRoomDto, room({ roomType: null }))).toBeNull();
    const { x: _x, z: _z, rotationY: _r, elevation: _e, ...rest } = room({ placed: false });
    expect(await rejected(CaptureHomeRoomDto, rest)).toBeNull();
  });
  it('layout: positions are not coerced, opening ids are not null', async () => {
    const space = { captureKey: ID, levelElevation: 0, x: 0, z: 0, rotationY: 0, elevation: 0 };
    const layout = (s: Record<string, unknown>, connections: unknown[] = []) => ({ levels: [{ elevation: 0, name: 'Zemin' }], spaces: [{ ...space, ...s }], connections });
    expect(await rejected(CaptureLayoutDto, layout({}))).toBeNull();
    for (const field of ['levelElevation', 'x', 'z', 'rotationY', 'elevation']) {
      for (const value of [null, '', true]) expect(await rejected(CaptureLayoutDto, layout({ [field]: value })), `${field}: ${String(value)}`).not.toBeNull();
    }
    const side = (openingId: unknown) => [{ kind: 'DOOR', a: { captureKey: ID, openingId }, b: { captureKey: ID } }];
    expect(await rejected(CaptureLayoutDto, layout({}, side('o-1')))).toBeNull();
    expect(await rejected(CaptureLayoutDto, layout({}, side(null)))).not.toBeNull();
    expect(await rejected(CaptureLayoutDto, layout({}, side(true)))).not.toBeNull();
  });
});

describe('M9-2 A1: a home room with the objects the on-device detector found', () => {
  const room = (capturedObjects: unknown[], extra: Record<string, unknown> = {}) => ({
    name: 'Oda', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects,
    captureKey: ID, levelElevation: 0, levelName: 'Zemin', kind: 'ROOM', x: 0, z: 0, rotationY: 0, elevation: 0,
    ...extra,
  });
  /** What the phone's uploader posts for a detected mark (`normalizeCapture`): no id, no rawCategory, visible, an upright size and a room-frame position. */
  const detected = (category: string, anchor: string, extra: Record<string, unknown> = {}) => ({
    category, source: 'DETECTOR', anchor, width: 0.5, depth: 0.5, height: 0.8, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false, ...extra,
  });
  it('accepts detected floor, wall and ceiling items next to RoomPlan and manual ones, without ids', async () => {
    const objects = [
      { category: 'seating.sofa', rawCategory: 'sofa', source: 'ROOMPLAN', width: 2, depth: 0.9, height: 0.8, position: { x: 2, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false },
      { category: 'textiles.curtain', source: 'MANUAL', anchor: 'WALL', width: 1.4, depth: 0.15, height: 2.4, position: { x: 1, y: 0, z: 0.1 }, rotationY: 0, visible: true, userCorrected: false },
      detected('decor.plant', 'FLOOR'),
      detected('climate.radiator', 'WALL', { width: 1, depth: 0.1, height: 0.5, position: { x: 2, y: 0.3, z: 0.05 } }),
      detected('lighting.chandelier', 'CEILING', { width: 0.6, depth: 0.6, height: 0.6, position: { x: 2, y: 2, z: 1.5 } }),
    ];
    expect(await rejected(CaptureHomeRoomDto, room(objects))).toBeNull();
  });
  it('accepts 150 objects and refuses 151 (the cap the phone applies, detections last)', async () => {
    expect(await rejected(CaptureHomeRoomDto, room(Array.from({ length: 150 }, () => detected('decor.plant', 'FLOOR'))))).toBeNull();
    expect(await rejected(CaptureHomeRoomDto, room(Array.from({ length: 151 }, () => detected('decor.plant', 'FLOOR'))))).not.toBeNull();
  });
  it('refuses a client id and the on-device bookkeeping keys on a detected object (ids are minted by the server)', async () => {
    for (const extra of [{ id: '0190a1b2-0000-7000-8000-000000000001' }, { suggested: true }, { origin: 'detected' }, { score: 0.9 }, { clusterId: ID }, { sourceId: `det:${ID}` }]) {
      expect(await rejected(CaptureHomeRoomDto, room([detected('decor.plant', 'FLOOR', extra)])), JSON.stringify(extra)).not.toBeNull();
    }
  });
  it('carries no detectionSummary from a home room in this phase: the key is still an ordinary optional one, absent from the phone body', async () => {
    const body = room([detected('decor.plant', 'FLOOR')]);
    expect(body).not.toHaveProperty('detectionSummary');
    expect(await rejected(CaptureHomeRoomDto, body)).toBeNull();
  });
});

describe('capture layout: the unplaced item of a resumed session (P3-5 5b S2)', () => {
  const layout = (s: Record<string, unknown>) => ({ levels: [{ elevation: 0, name: 'Zemin' }], spaces: [{ captureKey: ID, placed: false, ...s }], connections: [] });
  const pose = (extra: Record<string, unknown> = {}) => ({ key: ID, x: 1, z: 2, rotationY: 0.5, ...extra });

  it('accepts sessionPose, levelElevation and elevation on a placed:false item, and none of them', async () => {
    expect(await rejected(CaptureLayoutDto, layout({}))).toBeNull();
    expect(await rejected(CaptureLayoutDto, layout({ sessionPose: pose(), levelElevation: 2.8, elevation: 0.1 }))).toBeNull();
  });
  it('validates them when present: no null, "", booleans or numeric strings', async () => {
    for (const field of ['levelElevation', 'elevation']) {
      for (const value of [null, '', true, '1']) expect(await rejected(CaptureLayoutDto, layout({ [field]: value })), `${field}: ${String(value)}`).not.toBeNull();
      expect(await rejected(CaptureLayoutDto, layout({ [field]: 1e6 })), `${field} range`).not.toBeNull();
    }
    expect(await rejected(CaptureLayoutDto, layout({ sessionPose: null }))).not.toBeNull();
    expect(await rejected(CaptureLayoutDto, layout({ sessionPose: pose({ key: 'not-a-uuid' }) }))).not.toBeNull();
    expect(await rejected(CaptureLayoutDto, layout({ sessionPose: { x: 1, z: 2, rotationY: 0 } }))).not.toBeNull();
    for (const field of ['x', 'z', 'rotationY']) for (const value of [null, '', true, '1', 1e9]) expect(await rejected(CaptureLayoutDto, layout({ sessionPose: pose({ [field]: value }) })), `${field}: ${String(value)}`).not.toBeNull();
    expect(await rejected(CaptureLayoutDto, layout({ sessionPose: pose({ extra: 1 }) }))).not.toBeNull();
  });
  it('x, z and rotationY of an unplaced item stay ignored; a placed item still needs its fields', async () => {
    expect(await rejected(CaptureLayoutDto, layout({ x: '', z: null, rotationY: true }))).toBeNull();
    expect(await rejected(CaptureLayoutDto, layout({ placed: true }))).not.toBeNull();
  });
});

describe('UpdatePlacementsDto (P3-3d)', () => {
  const pose = (extra: Record<string, unknown> = {}) => ({ id: ID, x: 1, z: 2, rotationY: 0.1, ...extra });
  const body = (extra: Record<string, unknown> = {}) => ({ baseUpdatedAt: '2026-11-10T10:00:00.000Z', spaces: [pose()], ...extra });

  it('accepts a normal body', async () => {
    expect(await rejected(UpdatePlacementsDto, body())).toBeNull();
  });

  it('needs baseUpdatedAt (a date), at least one and at most 200 spaces', async () => {
    expect(await rejected(UpdatePlacementsDto, { spaces: [pose()] })).not.toBeNull();
    expect(await rejected(UpdatePlacementsDto, body({ baseUpdatedAt: 'yesterday' }))).not.toBeNull();
    expect(await rejected(UpdatePlacementsDto, body({ baseUpdatedAt: null }))).not.toBeNull();
    expect(await rejected(UpdatePlacementsDto, body({ spaces: [] }))).not.toBeNull();
    expect(await rejected(UpdatePlacementsDto, body({ spaces: Array.from({ length: 200 }, () => pose()) }))).toBeNull();
    expect(await rejected(UpdatePlacementsDto, body({ spaces: Array.from({ length: 201 }, () => pose()) }))).not.toBeNull();
  });

  it.each([['x'], ['z'], ['rotationY'], ['id']])('a pose needs %s, and rejects null, "", booleans, numeric strings and out-of-range values', async (field) => {
    const missing = pose();
    delete (missing as Record<string, unknown>)[field];
    expect(await rejected(UpdatePlacementsDto, body({ spaces: [missing] }))).not.toBeNull();
    const bad: unknown[] = field === 'id' ? [null, '', 'nope', 1] : [null, '', true, '1', Number.NaN, 20000, -20000];
    if (field === 'rotationY') bad.push(5000);
    for (const value of bad) expect(await rejected(UpdatePlacementsDto, body({ spaces: [pose({ [field]: value })] })), `${field}: ${String(value)}`).not.toBeNull();
  });

  it('rejects unknown fields (no client delta, no levelId)', async () => {
    expect(await rejected(UpdatePlacementsDto, body({ spaces: [pose({ levelId: ID })] }))).not.toBeNull();
    expect(await rejected(UpdatePlacementsDto, body({ extra: 1 }))).not.toBeNull();
  });
});

describe('UpdateHomeDto plan-export fields (P3-8c)', () => {
  it('accepts outerWallThickness 0.05..1.0, northAngle and null, each alone', async () => {
    expect(await rejected(UpdateHomeDto, { outerWallThickness: 0.3 })).toBeNull();
    expect(await rejected(UpdateHomeDto, { outerWallThickness: 0.05 })).toBeNull();
    expect(await rejected(UpdateHomeDto, { outerWallThickness: 1 })).toBeNull();
    expect(await rejected(UpdateHomeDto, { outerWallThickness: null })).toBeNull();
    expect(await rejected(UpdateHomeDto, { northAngle: -1.2 })).toBeNull();
    expect(await rejected(UpdateHomeDto, { northAngle: null })).toBeNull();
  });
  it('rejects out-of-range, non-numeric and coerced values', async () => {
    for (const v of [0.049, 1.01, 0, -1, Number.NaN, '', '0.3', true]) {
      expect(await rejected(UpdateHomeDto, { outerWallThickness: v })).not.toBeNull();
    }
    for (const v of ['', '1', true, 5000]) expect(await rejected(UpdateHomeDto, { northAngle: v })).not.toBeNull();
  });
});


/** P3-9 S5: `exterior` is carried as the client sent it; the service validates it with HomeExteriorSchema as a whole. */
describe('UpdateHomeDto.exterior (P3-9 S5)', () => {
  const exterior = { v: 1, roof: { type: 'GABLE', pitchDeg: 30, scope: 'TOP' }, plot: { style: 'CITY', seed: 7 } };

  it('passes an object, null and absent through the global pipe untouched', async () => {
    const withObject = (await run(UpdateHomeDto, { exterior })) as { exterior: unknown };
    expect(withObject.exterior).toEqual(exterior);
    expect((await run(UpdateHomeDto, { exterior: null })) as { exterior: unknown }).toMatchObject({ exterior: null });
    const absent = (await run(UpdateHomeDto, { name: 'Ev' })) as { exterior?: unknown };
    expect(absent.exterior).toBeUndefined();
  });

  it('does not coerce inside the object (a numeric string stays a string for the schema to refuse)', async () => {
    const odd = { v: 1, plot: { style: 'CITY', seed: '7' }, ground: { floorAboveGround: '' } };
    expect(((await run(UpdateHomeDto, { exterior: odd })) as { exterior: unknown }).exterior).toEqual(odd);
  });

  it('does not enumerate the schema’s fields: a key the schema may add later passes the DTO (the service refuses or accepts it)', async () => {
    const future = { v: 1, doors: { 'opening-1': 'BALCONY' }, somethingElse: [1, 2] };
    expect(await rejected(UpdateHomeDto, { exterior: future })).toBeNull();
    expect(((await run(UpdateHomeDto, { exterior: future })) as { exterior: unknown }).exterior).toEqual(future);
  });

  it('still refuses an unknown top-level body key', async () => {
    expect(await rejected(UpdateHomeDto, { exterior, address: 'x' })).not.toBeNull();
  });
});
