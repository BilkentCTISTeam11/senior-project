import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { ApplyHomeDesignDto } from './dto/home-design.dto';
import { APPLY_MAX_ROOMS, ApplyBodyError, parseApplyTarget, parseBaseVersions, parseRestore } from './home-designs.rules';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
const run = (value: unknown) => pipe.transform(value, { type: 'body', metatype: ApplyHomeDesignDto });
const bad = async (value: unknown) => run(value).then(() => false, (e: unknown) => e instanceof BadRequestException);

describe('apply body parsing', () => {
  it('target: exactly {levelId} or {roomIds} (1..64 distinct uuids)', () => {
    expect(parseApplyTarget({ levelId: A })).toEqual({ levelId: A });
    expect(parseApplyTarget({ roomIds: [A, B, A] })).toEqual({ roomIds: [A, B] });
    for (const bad of [null, [], {}, { levelId: 'x' }, { roomIds: [] }, { roomIds: ['x'] }, { levelId: A, roomIds: [A] }, { rooms: [A] }, { roomIds: Array.from({ length: APPLY_MAX_ROOMS + 1 }, (_, i) => `${i.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`) }])
      expect(() => parseApplyTarget(bad), JSON.stringify(bad)).toThrow(ApplyBodyError);
  });

  it('baseVersions: uuid -> integer >= 1; restore: uuid -> anything, 1..64 entries', () => {
    expect(parseBaseVersions({ [A]: 3 })).toEqual(new Map([[A, 3]]));
    expect(parseBaseVersions({})).toEqual(new Map());
    for (const bad of [null, [], { x: 1 }, { [A]: 0 }, { [A]: 1.5 }, { [A]: '1' }]) expect(() => parseBaseVersions(bad), JSON.stringify(bad)).toThrow(ApplyBodyError);
    expect(parseRestore({ [A]: null, [B]: { key: 'k' } }).size).toBe(2);
    for (const bad of [null, [], {}, { x: 1 }]) expect(() => parseRestore(bad), JSON.stringify(bad)).toThrow(ApplyBodyError);
  });

  it('DTO: a known op, object-shaped target/baseVersions/value/restore, no extra keys (a scene is never accepted)', async () => {
    const ok = { op: 'SET_FLOOR', value: { key: 'f' }, target: { levelId: A }, baseVersions: {} };
    expect(await run(ok)).toMatchObject({ op: 'SET_FLOOR' });
    expect(await run({ ...ok, value: undefined, restore: { [A]: null } })).toBeDefined();
    for (const value of [{}, { ...ok, op: 'SET_ALL' }, { ...ok, value: null }, { ...ok, value: 'x' }, { ...ok, target: 'x' }, { ...ok, baseVersions: [] }, { ...ok, scene: {} }, { ...ok, target: undefined }])
      expect(await bad(value), JSON.stringify(value)).toBe(true);
  });
});
