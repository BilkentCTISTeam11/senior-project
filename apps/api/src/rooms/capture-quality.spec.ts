import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CaptureHomeRoomDto } from '../homes/capture/dto/home-capture.dto';
import { sanitiseCaptureQuality } from './capture-quality';
import { CaptureRoomDto } from './dto/room.dto';

/** The global pipe of `main.ts`: an unknown nested property is a 400 unless the DTO whitelists it (`@Allow`). */
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
const quality = { v: 1, score: 0.8, n: 12, size: { w: 'MEASURED', h: 'CLAMPED', d: 'DEFAULT' }, facing: 'NONE' };
const object = { category: 'decor.plant', source: 'DETECTOR', anchor: 'FLOOR', width: 0.5, depth: 0.5, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true };
const room = (objects: unknown[]) => ({ name: 'Salon', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], capturedObjects: objects });
const homeRoom = (objects: unknown[]) => ({ ...room(objects), captureKey: '11111111-1111-4111-8111-111111111111', levelElevation: 0, levelName: 'Zemin', kind: 'ROOM', x: 0, z: 0, rotationY: 0, elevation: 0 });

describe('captureQuality on the capture DTOs (the BLOCK of the review: a build that sends it to an API without the field got a 400 on every upload)', () => {
  it.each([[CaptureRoomDto, 'room'], [CaptureHomeRoomDto, 'home']] as const)('%s (%s capture) accepts captureQuality on an object, valid or not, and never answers 400 for it', async (dto, _kind) => {
    for (const value of [quality, { ...quality, v: 2 }, 'junk', 7, null, { nested: { deep: true } }]) {
      const out = (await pipe.transform(dto === CaptureHomeRoomDto ? homeRoom([{ ...object, captureQuality: value }]) : room([{ ...object, captureQuality: value }]), { type: 'body', metatype: dto })) as { capturedObjects: { captureQuality?: unknown }[] };
      expect(out.capturedObjects[0]!.captureQuality).toEqual(value);
    }
  });
  it('an unknown sibling property is still refused (the whitelist is not opened wider)', async () => {
    await expect(pipe.transform(room([{ ...object, notAField: 1 }]), { type: 'body', metatype: CaptureRoomDto })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('sanitiseCaptureQuality', () => {
  it('keeps a v1 value on an uncorrected DETECTOR object only', () => {
    expect(sanitiseCaptureQuality({ source: 'DETECTOR', captureQuality: quality }).captureQuality).toEqual(quality);
    for (const o of [{ source: 'ROOMPLAN' }, { source: 'MANUAL' }, {}, { source: 'DETECTOR', userCorrected: true }]) {
      expect(sanitiseCaptureQuality({ ...o, captureQuality: quality })).not.toHaveProperty('captureQuality');
    }
  });
  it('drops a malformed or future value and strips unknown members of a v1 value', () => {
    for (const bad of [{ ...quality, v: 2 }, { ...quality, score: 9 }, { v: 1 }, 'x', 0, []]) expect(sanitiseCaptureQuality({ source: 'DETECTOR', captureQuality: bad })).not.toHaveProperty('captureQuality');
    expect(sanitiseCaptureQuality({ source: 'DETECTOR', captureQuality: { ...quality, extra: 1 } }).captureQuality).toEqual(quality);
  });
  it('does not mutate its input', () => {
    const input = { source: 'DETECTOR', captureQuality: { ...quality } };
    sanitiseCaptureQuality(input);
    expect(input.captureQuality).toEqual(quality);
  });
});
