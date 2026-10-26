import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** Task 50-E: doors/windows in interior walls (`RoomDocument.structureOpenings`). */
describe('interior wall openings', () => {
  let t: TestApp;
  let user: string;
  let roomId: string;
  // A 3 m interior wall across a 5 x 3 room, and a column well clear of it.
  const wall = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.5, z: 1.5, width: 3, depth: 0.1, rotationY: 0 };
  const column = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 0.5, z: 0.5, width: 0.3, depth: 0.3, rotationY: 0 };
  const door = { structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.5 };
  const patch = (body: Record<string, unknown>) =>
    t.http().patch(`/api/v1/rooms/${roomId}`).set(bearer(user)).send(body);

  beforeAll(async () => {
    t = await createTestApp();
    user = (await registerUser(t)).accessToken;
    const room = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(user))
      .send({ name: 'Interior wall openings', width: 5, depth: 3, ceilingHeight: 2.6 })
      .expect(201);
    roomId = room.body.id;
    await patch({ structures: [wall, column] }).expect(200);
  });
  afterAll(async () => {
    await t?.close();
  });

  it('adds a door to an interior wall, keeping the outer-wall openings apart', async () => {
    const saved = await patch({ structureOpenings: [door] }).expect(200);
    expect(saved.body.document.openings).toEqual([]);
    expect(saved.body.document.structureOpenings).toEqual([
      expect.objectContaining({ ...door, swing: 'NONE', id: expect.any(String) }),
    ]);
    // Re-sending its id keeps it, so scene finishes keyed by it stay attached.
    const id = saved.body.document.structureOpenings[0].id;
    const again = await patch({ structureOpenings: [{ ...door, id, width: 0.9 }] }).expect(200);
    expect(again.body.document.structureOpenings[0]).toMatchObject({ id, width: 0.9 });
  });

  it('rejects a door in a column, past the wall end, or across a junction', async () => {
    for (const [body, code] of [
      [{ structureOpenings: [{ ...door, structureId: 'col' }] }, 'STRUCTURE_OPENING_HOST'],
      [{ structureOpenings: [{ ...door, offset: 2.5 }] }, 'STRUCTURE_OPENING_FIT'],
      [
        {
          structures: [wall, column, { ...wall, id: 'x', x: 2, width: 2, rotationY: Math.PI / 2 }],
          structureOpenings: [{ ...door, offset: 0.6 }],
        },
        'STRUCTURE_OPENING_JUNCTION',
      ],
    ] as const) {
      const res = await patch(body).expect(400);
      expect(res.body.code).toBe('STRUCTURE_OPENING_INVALID');
      expect(res.body.details[0].code).toBe(code);
    }
  });

  it('drops the openings of an interior wall that is removed', async () => {
    await patch({ structureOpenings: [door] }).expect(200);
    const removed = await patch({ structures: [column] }).expect(200);
    expect(removed.body.document.structureOpenings).toBeUndefined();
  });
});
