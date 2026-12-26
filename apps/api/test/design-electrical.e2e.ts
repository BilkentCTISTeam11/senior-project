import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DESIGN_BODY_LIMIT, SCENE_CAPABILITIES_HEADER, SceneDocumentSchema, emptyScene, type Electrical, type SceneDocument } from '@keyif/scene-schema';
import { AppConfigService } from '../src/config/app-config.service';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// Registers several accounts; the registration throttle is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * PRO-V2-12 PR 1 (docs/tasks/pro/PRO-V2-12-electrical-plan.md, sections 3 and 4) against a real database: the electrical points of a design
 * from the save to the share, the copies and an edit of the room.
 */
describe('electrical points of a design (PRO-V2-12)', () => {
  let t: TestApp;
  let flag = true;
  const api = '/api/v1';
  const emails: string[] = [];
  const knows = { [SCENE_CAPABILITIES_HEADER]: 'electrical-points-v1' };

  async function account() {
    const user = await registerUser(t);
    emails.push(user.email);
    return bearer(user.accessToken);
  }
  async function setup() {
    const as = await account();
    const roomId = (await t.http().post(`${api}/rooms/rect`).set(as).send({ name: 'Salon', width: 5, depth: 4, ceilingHeight: 2.7 }).expect(201)).body.id as string;
    const walls = ((await t.http().get(`${api}/rooms/${roomId}`).set(as).expect(200)).body.document as { walls: { id: string }[] }).walls.map((w) => w.id);
    const id = (await t.http().post(`${api}/designs`).set(as).send({ roomId, name: 'Elektrik' }).expect(201)).body.id as string;
    const electrical: Electrical = {
      points: [
        { id: 'p1', kind: 'SOCKET', on: { wallId: walls[0]! }, along: 1.205, height: 0.4 },
        { id: 'p2', kind: 'SWITCH', on: { wallId: walls[1]! }, along: 3.9, height: 1.1, existing: true },
        { id: 'p3', kind: 'FLOOR_BOX_2031', on: { structureId: 'gone', side: 'B' }, along: 1, height: 0 },
      ],
      controls: [{ id: 'c1', switches: ['p2'], lights: ['item:gone', 'cap:7', 'later:1'] }, { id: 'c2', switches: [], lights: [] }],
      notLights: ['item:shelf'],
    };
    const read = async (design = id, who = as) => (await t.http().get(`${api}/designs/${design}`).set(who).expect(200)).body as { version: number; scene: SceneDocument; features: Record<string, unknown> };
    const put = async (value: Electrical | undefined, headers: Record<string, string> = knows, extra: object = {}) => {
      const { version, scene } = await read();
      const { electrical: _old, ...rest } = scene;
      return t.http().put(`${api}/designs/${id}`).set({ ...as, ...headers }).send({ baseVersion: version, scene: { ...rest, ...(value ? { electrical: value } : {}), ...extra } });
    };
    return { as, roomId, id, electrical, read, put };
  }

  beforeAll(async () => {
    t = await createTestApp();
    const config = t.app.get(AppConfigService);
    const real = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation(((key: Parameters<typeof real>[0]) => (key === 'ELECTRICAL_PLAN_ENABLED' ? flag : real(key))) as typeof config.get);
  });
  beforeEach(() => {
    flag = true;
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.close();
  });

  it('is off in this environment by default, and the design does not name it then', async () => {
    flag = false;
    const s = await setup();
    expect((await s.read()).features).not.toHaveProperty('electricalPlan');
    const refused = await s.put(s.electrical);
    expect([refused.status, refused.body.code, refused.body.details]).toEqual([422, 'FEATURE_DISABLED', { feature: 'electrical-points-v1', flag: 'ELECTRICAL_PLAN_ENABLED' }]);
    expect((await s.put(undefined, {})).status).toBe(200);
  });

  it('comes back whole, to the millimetre, with links and kinds that lead nowhere', async () => {
    const s = await setup();
    expect((await s.read()).features).toMatchObject({ electricalPlan: true });
    const saved = await s.put(s.electrical);
    expect(saved.status, JSON.stringify(saved.body).slice(0, 300)).toBe(200);
    expect((await s.read()).scene.electrical).toEqual(s.electrical);
  });

  it('an old web build and the check cannot drop the points: 409, and they stay', async () => {
    const s = await setup();
    await s.put(s.electrical);
    for (const value of [undefined, s.electrical]) {
      const old = await s.put(value, { [SCENE_CAPABILITIES_HEADER]: 'external-products-v1' });
      expect([old.status, old.body.code, old.body.details]).toEqual([409, 'SCENE_CAPABILITY_REQUIRED', { missing: ['electrical-points-v1'] }]);
    }
    expect((await s.read()).scene.electrical).toEqual(s.electrical);
  });

  it('of two saves from one version the second is a conflict, and the first keeps its points', async () => {
    const s = await setup();
    const { version, scene } = await s.read();
    const send = (electrical?: Electrical) => t.http().put(`${api}/designs/${s.id}`).set({ ...s.as, ...knows }).send({ baseVersion: version, scene: { ...scene, ...(electrical ? { electrical } : {}) } });
    expect((await send(s.electrical)).status).toBe(200);
    const second = await send();
    expect([second.status, second.body.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect((await s.read()).scene.electrical).toEqual(s.electrical);
  });

  it('the flag is turned off after use: an ordinary save loses nothing, parts can go, nothing can come', async () => {
    const s = await setup();
    await s.put(s.electrical);
    flag = false;
    expect((await s.put(s.electrical, knows, { floor: { key: 'floor/tile-grey' } })).status).toBe(200);
    expect((await s.read()).scene.electrical).toEqual(s.electrical);
    const less = { ...s.electrical, points: s.electrical.points.slice(1) };
    expect((await s.put(less)).status).toBe(200);
    expect((await s.put(s.electrical)).body.code).toBe('FEATURE_DISABLED');
    expect((await s.put(undefined)).status).toBe(200);
    expect((await s.read()).scene).not.toHaveProperty('electrical');
  });

  it('a public share has none, a duplicate has all', async () => {
    const s = await setup();
    await s.put(s.electrical);
    const share = (await t.http().post(`${api}/designs/${s.id}/shares`).set(s.as).send({}).expect(201)).body as { token: string };
    const seen = await t.http().get(`${api}/public/shares/${share.token}`).expect(200);
    expect(seen.body.design.scene).not.toHaveProperty('electrical');
    expect(seen.text).not.toContain('FLOOR_BOX_2031');
    const copy = (await t.http().post(`${api}/designs/${s.id}/duplicate`).set(s.as).expect(201)).body as { id: string };
    expect((await s.read(copy.id)).scene.electrical).toEqual(s.electrical);
  });

  it('a copy by invite has points on the same walls and no link to a scanned light; with the flag off it is refused', async () => {
    const s = await setup();
    await s.put(s.electrical);
    const invite = (await t.http().post(`${api}/designs/${s.id}/copy-invites`).set(s.as).send({}).expect(201)).body as { code: string };
    const other = await account();
    flag = false;
    expect((await t.http().post(`${api}/copy-invites/${invite.code}/accept`).set(other).expect(422)).body.details).toEqual({ feature: 'electrical-points-v1' });
    flag = true;
    const copy = (await t.http().post(`${api}/copy-invites/${invite.code}/accept`).set(other).expect(201)).body as { roomId: string; designId: string };
    const { scene } = await s.read(copy.designId, other);
    expect(scene.electrical).toEqual({ ...s.electrical, controls: [{ id: 'c1', switches: ['p2'], lights: ['item:gone', 'later:1'] }, { id: 'c2', switches: [], lights: [] }] });
    const walls = ((await t.http().get(`${api}/rooms/${copy.roomId}`).set(other).expect(200)).body.document as { walls: { id: string }[] }).walls.map((w) => w.id);
    expect(walls).toContain((scene.electrical!.points[0]!.on as { wallId: string }).wallId);
  });

  it('a room edit that rewrites the design (a window goes away) leaves the points alone', async () => {
    const s = await setup();
    const window = { wallIndex: 0, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 2, swing: 'NONE' };
    // The server gives a new window its id.
    const openingId = (await t.http().patch(`${api}/rooms/${s.roomId}`).set(s.as).send({ openings: [window] }).expect(200)).body.document.openings[0].id as string;
    expect((await s.put(s.electrical, knows, { openings: [{ openingId, colorHex: '#ffffff' }] })).status).toBe(200);
    const before = await s.read();
    expect(before.scene.openings).toHaveLength(1);
    await t.http().patch(`${api}/rooms/${s.roomId}`).set(s.as).send({ openings: [] }).expect(200);
    const after = await s.read();
    expect(after.version).toBeGreaterThan(before.version);
    expect(after.scene.openings).toEqual([]);
    expect(after.scene.electrical).toEqual(s.electrical);
  });

  it('refuses what is over a limit or stands twice, each with its code; a full plan is accepted', async () => {
    const s = await setup();
    const points = (n: number) => Array.from({ length: n }, (_, i) => ({ ...s.electrical.points[0]!, id: `p${i}` }));
    const codeOf = async (value: Electrical) => { const res = await s.put(value); return [res.status, res.body.code]; };
    expect(await codeOf({ points: points(49), controls: [] })).toEqual([422, 'ELECTRICAL_LIMIT']);
    expect(await codeOf({ points: [], controls: [{ id: 'c', switches: Array.from({ length: 900 }, () => 'x'.repeat(16)), lights: [] }] })).toEqual([422, 'ELECTRICAL_TOO_LARGE']);
    expect(await codeOf({ points: [...points(1), ...points(1)], controls: [] })).toEqual([422, 'ELECTRICAL_DUPLICATE_ID']);
    expect(await codeOf({ points: [{ ...points(1)[0]!, along: -1 }], controls: [] })).toEqual([400, 'SCENE_INVALID']);
    expect(await codeOf({ points: [{ ...points(1)[0]!, kind: 'A\0' }], controls: [] })).toEqual([400, 'SCENE_INVALID']);
    expect((await s.put({ points: points(48), controls: [] })).status).toBe(200);
  });

  it('a body between the old and the new limit is read', async () => {
    const s = await setup();
    const { version, scene } = await s.read();
    const body = { baseVersion: version, scene: { ...SceneDocumentSchema.parse({ ...emptyScene(s.roomId), ...scene }), pad: 'x'.repeat(220 * 1024) } };
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(DESIGN_BODY_LIMIT);
    expect((await t.http().put(`${api}/designs/${s.id}`).set({ ...s.as, ...knows }).send(body)).status).toBe(200);
  });
});
