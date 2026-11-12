import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** P3-2g-i i2: walls hanging from the ceiling (`drop` on a WALL structure). */
describe('hanging walls', () => {
  let t: TestApp;
  let user: string;
  let roomId: string;
  // A 3 m interior wall across a 5 x 3 room (ceiling 2.6 m).
  const wall = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.5, z: 1.5, width: 3, depth: 0.2, rotationY: 0 };
  const patch = (body: Record<string, unknown>) =>
    t.http().patch(`/api/v1/rooms/${roomId}`).set(bearer(user)).send(body);
  const read = async () => (await t.http().get(`/api/v1/rooms/${roomId}`).set(bearer(user)).expect(200)).body;

  beforeAll(async () => {
    t = await createTestApp();
    user = (await registerUser(t)).accessToken;
    const room = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(user))
      .send({ name: 'Hanging walls', width: 5, depth: 3, ceilingHeight: 2.6 })
      .expect(201);
    roomId = room.body.id;
  });
  afterAll(async () => {
    await t?.close();
  });

  it('keeps drop through a save and a PATCH round trip', async () => {
    const saved = await patch({ structures: [{ ...wall, drop: 0.4 }] }).expect(200);
    // The server mints the id of a structure the room does not hold yet; the client reads it from the response.
    expect(saved.body.document.structures[0]).toMatchObject({ id: expect.any(String), drop: 0.4 });
    expect(saved.body.document.structures[0].id).not.toBe('iw');
    expect((await read()).document.structures[0].drop).toBe(0.4);
    // A PATCH that does not send structures keeps it, and so does a polygon-only resize.
    await patch({ name: 'Renamed' }).expect(200);
    expect((await read()).document.structures[0].drop).toBe(0.4);
    const resized = await patch({ floorPolygon: [[0, 0], [6, 0], [6, 3], [0, 3]] }).expect(200);
    expect(resized.body.document.structures[0].drop).toBe(0.4);
    await patch({ floorPolygon: [[0, 0], [5, 0], [5, 3], [0, 3]], structures: [{ ...wall, drop: 0.4 }] }).expect(200);
  });

  it('refuses a drop outside 0.10-0.90 and a drop on a column', async () => {
    for (const drop of [0.05, 0.95]) {
      const res = await patch({ structures: [{ ...wall, drop }] });
      expect(res.status).toBe(400);
    }
    const column = { id: 'c', kind: 'COLUMN', shape: 'RECT', x: 0.5, z: 0.5, width: 0.3, depth: 0.3, rotationY: 0, drop: 0.3 };
    const res = await patch({ structures: [column] }).expect(400);
    expect(res.body.code).toBe('STRUCTURE_INVALID');
    expect(res.body.details[0].code).toBe('STRUCTURE_DROP_KIND');
  });

  it('keeps the headroom below the beam, over a raised floor too', async () => {
    // 2.6 - 0.9 = 1.7 < 1.8 m.
    const low = await patch({ structures: [{ ...wall, drop: 0.9 }] }).expect(400);
    expect(low.body.code).toBe('STRUCTURE_INVALID');
    expect(low.body.details[0].code).toBe('STRUCTURE_DROP_HEADROOM');
    // A raised floor of 0.4 m under the wall: 2.6 - 0.5 - 0.4 = 1.7 < 1.8, but a 0.3 drop leaves 1.9.
    const raised = [{ id: 'r1', x: 1, z: 1, width: 3, depth: 1, elevation: 0.4 }];
    const refused = await patch({ raisedAreas: raised, structures: [{ ...wall, drop: 0.5 }] }).expect(400);
    expect(refused.body.code).toBe('STRUCTURE_INVALID');
    expect(refused.body.details[0].code).toBe('STRUCTURE_DROP_HEADROOM');
    await patch({ raisedAreas: raised, structures: [{ ...wall, drop: 0.3 }] }).expect(200);
    await patch({ raisedAreas: [], structures: [{ ...wall, drop: 0.4 }] }).expect(200);
  });

  it('refuses an opening on a hanging wall', async () => {
    const door = { structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.5 };
    const res = await patch({ structures: [{ ...wall, drop: 0.4 }], structureOpenings: [door] }).expect(400);
    expect(res.body.code).toBe('STRUCTURE_OPENING_INVALID');
    expect(res.body.details[0].code).toBe('STRUCTURE_OPENING_HOST');
  });

  it('refuses lowering the ceiling below the headroom limit with a STRUCTURE code', async () => {
    await patch({ structures: [{ ...wall, drop: 0.4 }] }).expect(200);
    // 2.1 - 0.4 = 1.7 < 1.8 m.
    const res = await patch({ ceilingHeight: 2.1 }).expect(400);
    expect(res.body.code).toBe('STRUCTURE_INVALID');
    expect(res.body.details[0].code).toBe('STRUCTURE_DROP_HEADROOM');
    expect((await read()).document.ceilingHeight).toBe(2.6);
  });

  it('lists structure-drop@1 on GET /health', async () => {
    const res = await t.http().get('/api/v1/health').expect(200);
    expect(res.body.capabilities).toContain('structure-drop@1');
  });
});
