import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE, type ValidateRoomCaptureJob } from '@keyif/jobs';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** P3-2f1 opening kind and capture confidence (docs/tasks/mobile/P3-2f-opening-review.md §3.4, §8.2). */
describe('room opening kind', () => {
  let t: TestApp;
  let queue: Queue<ValidateRoomCaptureJob>;
  const users: string[] = [];
  const templates: string[] = [];
  const api = '/api/v1';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  type Opening = { id: string; type: string; kind?: string; captureConfidence?: string; width: number; offset: number };
  type RoomBody = { id: string; captureStatus: string | null; updatedAt: string; document: { openings: Opening[] } };

  async function user(): Promise<User> {
    const u = await registerUser(t);
    await t.http().post(`${api}/users/me/plan`).set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const door = (extra: Record<string, unknown> = {}) => ({ type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset: 0.5, ...extra });
  const glazing = (extra: Record<string, unknown> = {}) =>
    ({ type: 'WINDOW', wallIndex: 1, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 0.5, ...extra });
  const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const captureBody = (openings: unknown[]) => ({
    name: 'Tarama',
    consent: true,
    consentVersion: 3,
    floorPolygon: square,
    ceilingHeight: 2.6,
    openings,
    capturedObjects: [],
  });
  const homeBody = (openings: unknown[]) => ({
    ...captureBody(openings),
    captureKey: randomUUID(),
    levelElevation: 0,
    levelName: 'Zemin kat',
    homeName: 'Evim',
    kind: 'ROOM',
    roomType: 'LIVING',
    x: 0,
    z: 0,
    rotationY: 0,
    elevation: 0,
  });
  const post = (u: User, path: string, body: object) => t.http().post(`${api}${path}`).set(bearer(u.accessToken)).send(body);
  const patch = (u: User, id: string, body: object) => t.http().patch(`${api}/rooms/${id}`).set(bearer(u.accessToken)).send(body);
  const read = async (u: User, id: string) =>
    (await t.http().get(`${api}/rooms/${id}`).set(bearer(u.accessToken)).expect(200)).body as RoomBody;
  /** Drops the read-only confidence so a PATCH re-sends what it read (ids and kinds kept), as a client does. */
  const resend = (openings: Opening[]) =>
    openings.map(({ captureConfidence: _c, ...o }) => o);

  beforeAll(async () => {
    t = await createTestApp();
    queue = t.app.get(getQueueToken(ROOM_CAPTURE_QUEUE));
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.prisma.room.deleteMany({ where: { id: { in: templates } } });
      await t.close();
    }
  });

  // ───────────────────────── create paths ─────────────────────────

  it('stores kind on rect and polygon creates and ignores captureConfidence there', async () => {
    const u = await user();
    const rect = (await post(u, '/rooms/rect', {
      name: 'Rect', width: 4, depth: 3, ceilingHeight: 2.7,
      openings: [door({ kind: 'SLIDING_DOOR', captureConfidence: 'low' }), glazing({ kind: 'FIXED_GLAZING' })],
    }).expect(201)).body as RoomBody;
    expect(rect.document.openings.map((o) => [o.type, o.kind])).toEqual([['DOOR', 'SLIDING_DOOR'], ['WINDOW', 'FIXED_GLAZING']]);
    expect(rect.document.openings.every((o) => !('captureConfidence' in o))).toBe(true);

    const polygon = (await post(u, '/rooms/polygon', {
      name: 'Poly', floorPolygon: square, ceilingHeight: 2.7,
      openings: [door({ kind: 'FOLDING_GLAZING', captureConfidence: 'medium' }), glazing()],
    }).expect(201)).body as RoomBody;
    expect(polygon.document.openings[0]).toMatchObject({ type: 'DOOR', kind: 'FOLDING_GLAZING' });
    expect(polygon.document.openings[0]).not.toHaveProperty('captureConfidence');
    expect(polygon.document.openings[1]).not.toHaveProperty('kind');
  });

  it("stores the template's own kinds on a template create, without its confidence", async () => {
    const u = await user();
    const templateKey = `e2e-kind-${randomUUID()}`;
    const document = {
      schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: square, ceilingHeight: 2.7,
      openings: [
        { id: randomUUID(), wallIndex: 0, type: 'OPENING', kind: 'PASSAGE', captureConfidence: 'high', width: 1, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'NONE' },
        // A bad template row: the kind does not fit the type. It is dropped, never a 400 for the user.
        { id: randomUUID(), wallIndex: 1, type: 'WINDOW', kind: 'SLIDING_DOOR', width: 1, height: 1.2, sillHeight: 0.9, offset: 0.5, swing: 'NONE' },
      ],
      capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    };
    const template = await t.prisma.room.create({
      data: {
        userId: null, name: 'Kind template', source: 'TEMPLATE', originClass: 'C', isTemplate: true, templateKey,
        floorPolygon: square, ceilingHeight: 2.7, document,
      },
    });
    templates.push(template.id);
    const room = (await post(u, '/rooms/from-template', { templateKey }).expect(201)).body as RoomBody;
    expect(room.document.openings[0]).toMatchObject({ type: 'OPENING', kind: 'PASSAGE' });
    expect(room.document.openings[0]).not.toHaveProperty('captureConfidence');
    expect(room.document.openings[1]).toMatchObject({ type: 'WINDOW' });
    expect(room.document.openings[1]).not.toHaveProperty('kind');
  });

  it('stores kind and captureConfidence on both capture paths', async () => {
    const u = await user();
    const openings = [door({ kind: 'DOOR', captureConfidence: 'medium' }), glazing({ captureConfidence: 'low' })];
    const single = (await post(u, '/rooms/capture', captureBody(openings)).expect(201)).body as RoomBody;
    expect(single.document.openings.map((o) => [o.kind, o.captureConfidence])).toEqual([['DOOR', 'medium'], [undefined, 'low']]);
    const home = (await post(u, '/homes/capture/rooms', homeBody(openings)).expect(201)).body as { room: RoomBody };
    expect(home.room.document.openings.map((o) => [o.kind, o.captureConfidence])).toEqual([['DOOR', 'medium'], [undefined, 'low']]);
  });

  // ───────────────────────── validation ─────────────────────────

  it('rejects kind null, an unknown kind or confidence, a kind that does not fit its type, and unknown fields', async () => {
    const u = await user();
    const rect = (openings: unknown[]) => post(u, '/rooms/rect', { name: 'Bad', width: 4, depth: 3, ceilingHeight: 2.7, openings });
    expect((await rect([door({ kind: null })]).expect(400)).body.code).toBe('VALIDATION_FAILED');
    await rect([door({ kind: 'UNKNOWN' })]).expect(400);
    await rect([door({ captureConfidence: 'certain' })]).expect(400);
    for (const path of ['/rooms/rect', '/rooms/capture', '/homes/capture/rooms']) {
      const body = path === '/rooms/rect'
        ? { name: 'Bad', width: 4, depth: 3, ceilingHeight: 2.7, openings: [door({ captureConfidence: null })] }
        : path === '/rooms/capture' ? captureBody([door({ captureConfidence: null })]) : homeBody([door({ captureConfidence: null })]);
      expect((await post(u, path, body).expect(400)).body.code, path).toBe('VALIDATION_FAILED');
    }
    await rect([door({ foo: 1 })]).expect(400);

    const passageOnDoor = (await rect([glazing(), door({ kind: 'PASSAGE' })]).expect(400)).body;
    expect(passageOnDoor.code).toBe('OPENING_KIND_INVALID');
    expect(passageOnDoor.details).toEqual([{ list: 'openings', index: 1, kind: 'PASSAGE', type: 'DOOR' }]); // P3-2g: `list` names the array
    const fixedOnDoor = (await post(u, '/rooms/capture', captureBody([door({ kind: 'FIXED_GLAZING' })])).expect(400)).body;
    expect(fixedOnDoor.code).toBe('OPENING_KIND_INVALID');
    expect((await post(u, '/homes/capture/rooms', homeBody([glazing({ kind: 'SLIDING_DOOR' })])).expect(400)).body.code)
      .toBe('OPENING_KIND_INVALID');

    const room = (await rect([door()]).expect(201)).body as RoomBody;
    const stored = room.document.openings[0]!;
    expect((await patch(u, room.id, { openings: [{ ...stored, kind: 'WINDOW' }] }).expect(400)).body.code).toBe('OPENING_KIND_INVALID');
    expect((await patch(u, room.id, { openings: [{ ...stored, kind: null }] }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect((await patch(u, room.id, { openings: [{ ...stored, captureConfidence: null }] }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    // A kept id with a changed type and an explicit kind that does not fit the new type is a 400, not a silent drop.
    const retyped = (await patch(u, room.id, {
      openings: [{ ...stored, type: 'WINDOW', sillHeight: 0.9, height: 1.2, kind: 'SLIDING_DOOR' }],
    }).expect(400)).body;
    expect(retyped.code).toBe('OPENING_KIND_INVALID');
    expect(retyped.details).toEqual([{ list: 'openings', index: 0, kind: 'SLIDING_DOOR', type: 'WINDOW' }]);
    // Nothing was written by the rejected requests.
    expect((await read(u, room.id)).document.openings[0]).not.toHaveProperty('kind');
  });

  it('still takes an old-shape body without kind or confidence', async () => {
    const u = await user();
    const room = (await post(u, '/rooms/rect', { name: 'Old', width: 4, depth: 3, ceilingHeight: 2.7, openings: [door()] }).expect(201)).body as RoomBody;
    expect(room.document.openings[0]).not.toHaveProperty('kind');
    expect(room.document.openings[0]).not.toHaveProperty('captureConfidence');
  });

  // ───────────────────────── PATCH keep rule ─────────────────────────

  it('PATCH keeps an omitted kind, drops a kept kind that no longer fits, gives a new id none and ignores confidence', async () => {
    const u = await user();
    const created = (await post(u, '/rooms/capture', captureBody([
      door({ kind: 'SLIDING_DOOR', captureConfidence: 'low' }),
      glazing({ kind: 'FIXED_GLAZING', captureConfidence: 'medium' }),
    ])).expect(201)).body as RoomBody;
    const [a, b] = created.document.openings as [Opening, Opening];

    // An old client re-sends both without kind and with a forged confidence: kinds and confidences are kept.
    const old = (await patch(u, created.id, {
      openings: [a, b].map(({ kind: _k, ...o }) => ({ ...o, captureConfidence: 'high' })),
    }).expect(200)).body as RoomBody;
    expect(old.document.openings.map((o) => [o.id, o.kind, o.captureConfidence])).toEqual([
      [a.id, 'SLIDING_DOOR', 'low'],
      [b.id, 'FIXED_GLAZING', 'medium'],
    ]);

    // DOOR → WINDOW without kind: SLIDING_DOOR no longer fits and is dropped, without an error; a new opening has no
    // confidence even when it sends one.
    const typeChange = (await patch(u, created.id, {
      openings: [
        { ...resend([a])[0], kind: undefined, type: 'WINDOW', sillHeight: 0.9, height: 1.2 },
        { ...resend([b])[0], kind: 'WINDOW' },
        door({ wallIndex: 2, kind: 'DOOR', captureConfidence: 'high' }),
      ],
    }).expect(200)).body as RoomBody;
    const [ta, tb, tc] = typeChange.document.openings as [Opening, Opening, Opening];
    expect(ta).toMatchObject({ id: a.id, type: 'WINDOW', captureConfidence: 'low' });
    expect(ta).not.toHaveProperty('kind');
    expect(tb).toMatchObject({ id: b.id, kind: 'WINDOW', captureConfidence: 'medium' });
    expect(tc.id).not.toBe(a.id);
    expect(tc.kind).toBe('DOOR');
    expect(tc).not.toHaveProperty('captureConfidence');

    // FOLDING_GLAZING fits both DOOR and WINDOW, so it survives a type change.
    const folding = (await patch(u, created.id, { openings: [{ ...resend([tb])[0], kind: 'FOLDING_GLAZING' }] }).expect(200)).body as RoomBody;
    const f = folding.document.openings[0]!;
    const kept = (await patch(u, created.id, {
      openings: [{ ...resend([f])[0], kind: undefined, type: 'DOOR', sillHeight: 0, height: 2.1 }],
    }).expect(200)).body as RoomBody;
    expect(kept.document.openings[0]).toMatchObject({ id: f.id, type: 'DOOR', kind: 'FOLDING_GLAZING', captureConfidence: 'medium' });

    // room_openings still mirror type and geometry only.
    const rows = await t.prisma.roomOpening.findMany({ where: { roomId: created.id } });
    expect(rows.map((r) => [r.id, r.type, r.width])).toEqual([[f.id, 'DOOR', 1.2]]);
    expect(Object.keys(rows[0]!)).not.toContain('kind');
  });

  // ───────────────────────── capture re-check (Q6) ─────────────────────────

  it('a kind-only PATCH keeps captureStatus and enqueues no check; a width change still sets PENDING', async () => {
    const u = await user();
    const created = (await post(u, '/rooms/capture', captureBody([door({ captureConfidence: 'low' })])).expect(201)).body as RoomBody;
    await t.prisma.room.update({ where: { id: created.id }, data: { captureStatus: 'VALIDATED' } });
    const add = vi.spyOn(queue, 'add');
    try {
      const opening = (await read(u, created.id)).document.openings[0]!;
      const kindOnly = (await patch(u, created.id, { openings: [{ ...resend([opening])[0], kind: 'SLIDING_DOOR' }] }).expect(200)).body as RoomBody;
      expect(kindOnly.document.openings[0]).toMatchObject({ kind: 'SLIDING_DOOR', captureConfidence: 'low' });
      expect(kindOnly.captureStatus).toBe('VALIDATED');
      expect(add).not.toHaveBeenCalled();

      const wider = (await patch(u, created.id, {
        openings: [{ ...resend(kindOnly.document.openings)[0], width: 1.1 }],
      }).expect(200)).body as RoomBody;
      expect(wider.captureStatus).toBe('PENDING');
      expect(add).toHaveBeenCalledTimes(1);
    } finally {
      add.mockRestore();
    }
  });

  // ───────────────────────── copy ─────────────────────────

  it('a design copy of a capture room keeps kind and captureConfidence on the copied room', async () => {
    const owner = await user();
    const recipient = await user();
    const room = (await post(owner, '/rooms/capture', captureBody([door({ kind: 'SLIDING_DOOR', captureConfidence: 'low' })]))
      .expect(201)).body as RoomBody;
    const design = (await post(owner, '/designs', { roomId: room.id, name: 'Paylaşılan' }).expect(201)).body as { id: string };
    const invite = (await post(owner, `/designs/${design.id}/copy-invites`, {}).expect(201)).body as { code: string };
    const accepted = (await post(recipient, `/copy-invites/${invite.code}/accept`, {}).expect(201)).body as { roomId: string };
    const copy = await read(recipient, accepted.roomId);
    expect(copy.document.openings[0]!.id).not.toBe(room.document.openings[0]!.id);
    expect(copy.document.openings[0]).toMatchObject({ type: 'DOOR', kind: 'SLIDING_DOOR', captureConfidence: 'low' });
  });

  // ───────────────────────── 2f0, API side ─────────────────────────

  it('POST /homes/capture/rooms with two overlapping openings on one wall is 400 OPENING_OVERLAP (deferred from 2f0)', async () => {
    const u = await user();
    const overlapping = [door({ offset: 0.5 }), door({ offset: 1.0 })];
    expect((await post(u, '/homes/capture/rooms', homeBody(overlapping)).expect(400)).body.code).toBe('OPENING_OVERLAP');
    // Touching edge to edge is fine (shared ε, P3-2f0).
    await post(u, '/homes/capture/rooms', homeBody([door({ offset: 0.5 }), door({ offset: 1.4 })])).expect(201);
    expect(await t.prisma.room.count({ where: { userId: u.id } })).toBe(1);
  });
});
