import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CaptureHomeRoomDto } from '../../homes/capture/dto/home-capture.dto';
import { CaptureRoomDto } from './room.dto';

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
