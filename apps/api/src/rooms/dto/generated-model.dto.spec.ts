import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CaptureRoomDto, RetypeCapturedObjectDto } from './room.dto';

// Same options as main.ts: generatedModel is server-owned, so a client sending it gets a 400.
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
const generatedModel = { key: 'gen/0a1b2c3d-0000-4000-8000-000000000001/0a1b2c3d-0000-4000-8000-000000000002.glb', source: 'SAM3D', fit: 'UNIFORM' };
const object = { category: 'seating.sofa', width: 2, depth: 1, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true };
const capture = (o: object) => ({
  name: 'r', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7, openings: [], capturedObjects: [o], raisedAreas: [], ceilingAreas: [], consent: true, consentVersion: 3,
});

describe('generatedModel is not client-settable', () => {
  it('capture create accepts the object but rejects one carrying generatedModel', async () => {
    await expect(pipe.transform(capture(object), { type: 'body', metatype: CaptureRoomDto })).resolves.toBeDefined();
    await expect(pipe.transform(capture({ ...object, generatedModel }), { type: 'body', metatype: CaptureRoomDto })).rejects.toMatchObject({ status: 400 });
  });
  it('the retype patch body rejects generatedModel', async () => {
    await expect(pipe.transform({ category: 'seating.chair' }, { type: 'body', metatype: RetypeCapturedObjectDto })).resolves.toBeDefined();
    await expect(pipe.transform({ category: 'seating.chair', generatedModel }, { type: 'body', metatype: RetypeCapturedObjectDto })).rejects.toMatchObject({ status: 400 });
  });
});
