import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getQueueToken } from '@nestjs/bullmq';
import { MATCHER_VERSION, ROOM_MATCH_QUEUE } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { bearer, createTestApp, registerUser, registerVendor, unique, type TestApp } from './helpers/app';
import { grantConsents } from './helpers/consents';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.ROOM_MATCH_ENABLED = 'true';
});

/**
 * M9-4 P1c against the real database (node test/run-e2e-m9.cjs test/room-match-apply.e2e.ts): the apply claim and the per-design review
 * state. READY runs are inserted through Prisma (the matcher does not run here).
 */
const capture = {
  name: 'M9-4 P1c',
  consent: true,
  consentVersion: 3,
  floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [{ category: 'seating.armchair', source: 'DETECTOR', anchor: 'FLOOR', width: 0.8, depth: 0.8, height: 0.9, position: { x: 1, y: 0, z: 2 }, rotationY: 0, visible: true }],
};

async function account(t: TestApp) {
  const u = await registerUser(t);
  const row = await t.prisma.user.update({ where: { email: u.email }, data: { features: ['ROOM_DETECTOR'] } });
  await t.http().post('/api/v1/users/me/plan').set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
  await grantConsents(t, u.accessToken);
  return { token: u.accessToken, id: row.id };
}
const docHash = async (t: TestApp, roomId: string) => (await t.prisma.$queryRaw<{ h: string }[]>`SELECT md5(document::text) h FROM rooms WHERE id = ${roomId}`)[0]!.h;

async function setup(t: TestApp) {
  const a = await account(t);
  const roomId = (await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(capture).expect(201)).body.id as string;
  const objectId = (await t.http().get(`/api/v1/rooms/${roomId}`).set(bearer(a.token)).expect(200)).body.document.capturedObjects[0].id as string;
  const design = (await t.http().post('/api/v1/designs').set(bearer(a.token)).send({ roomId, name: 'd' }).expect(201)).body as { id: string; version: number };
  const [size] = await t.prisma.roomMatchRun.findMany({ where: { roomId, pass: 'SIZE' } });
  const proposal = {
    version: 1, roomId, docHash: size!.docHash, pass: 'SIZE',
    entries: [{ capturedId: objectId, groupId: 'g1', kind: 'replace', tier: 'CHOOSE', basis: 'size', candidates: [{ productId: 'prod-1', score: 0.7, sizeDeltaCm: { w: 1, d: 1, h: 1 }, fits: true }], reasonCode: 'MATCH', reasonTr: 'x' }],
  };
  const run = await t.prisma.roomMatchRun.update({ where: { id: size!.id }, data: { status: 'READY', proposal, counts: {}, finishedAt: new Date() } });
  const claimBody = (over: Record<string, unknown> = {}) => ({ designId: design.id, runId: run.id, designVersion: design.version, applyId: randomUUID(), ...over });
  return { a, roomId, objectId, design, run, claimBody };
}
const claim = (t: TestApp, token: string, roomId: string, body: unknown) => t.http().post(`/api/v1/rooms/${roomId}/match/apply`).set(bearer(token)).send(body as object);
const decide = (t: TestApp, token: string, roomId: string, body: unknown) => t.http().patch(`/api/v1/rooms/${roomId}/match/decisions`).set(bearer(token)).send(body as object);
const code = (r: { body: { code?: string; error?: { code?: string } } }) => r.body.code ?? r.body.error?.code;

describe('M9-4 P1c claim and review state, ROOM_MATCH_ENABLED=true', () => {
  let t: TestApp;
  let queue: Queue;
  beforeAll(async () => {
    t = await createTestApp();
    queue = t.app.get(getQueueToken(ROOM_MATCH_QUEUE));
  });
  afterAll(async () => {
    await queue.obliterate({ force: true }).catch(() => undefined);
    await t.close();
  });

  it('claims once, replays the same applyId, refuses another one, and the GET shows the claim per design', async () => {
    const s = await setup(t);
    const body = s.claimBody();
    const ok = await claim(t, s.a.token, s.roomId, body).expect(200);
    expect(ok.body).toEqual({ claimed: true, runId: s.run.id, applyId: body.applyId });
    await claim(t, s.a.token, s.roomId, body).expect(200); // idempotent replay (before any other check)
    const second = await claim(t, s.a.token, s.roomId, s.claimBody()).expect(409);
    expect(code(second)).toBe('MATCH_APPLY_CLAIMED');
    const read = await t.http().get(`/api/v1/rooms/${s.roomId}/match`).set(bearer(s.a.token)).expect(200);
    expect(read.body.designs[s.design.id].applied).toMatchObject({ runId: s.run.id, applyId: body.applyId, designVersion: s.design.version });
    expect(read.body.run.decisions).toEqual({});
  });

  it('size AUTO (owner decision 2026-11-15): a proposal with AUTO entries of the size basis is read as stored and the apply claim places them once for a fresh design (replay 200, another claim 409), and a second fresh design claims on its own', async () => {
    const s = await setup(t);
    const proposal = {
      version: 1, roomId: s.roomId, docHash: s.run.docHash, pass: 'SIZE',
      entries: [{ capturedId: s.objectId, groupId: 'g1', kind: 'replace', tier: 'AUTO', autoBasis: 'size', basis: 'size', candidates: [{ productId: 'prod-1', score: 0.9, sizeDeltaCm: { w: 0, d: 0, h: 0 }, fits: true }], reasonCode: 'AUTO_SIZE', reasonTr: 'x' }],
    };
    await t.prisma.roomMatchRun.update({ where: { id: s.run.id }, data: { proposal, counts: { auto: 1, autoSize: 1 }, params: { sizeAuto: { maxDeltaM: 0.03 } } } });
    const read = await t.http().get(`/api/v1/rooms/${s.roomId}/match`).set(bearer(s.a.token)).expect(200);
    expect(read.body.run.proposal.entries[0]).toMatchObject({ tier: 'AUTO', autoBasis: 'size' });
    expect(read.body.run.counts).toMatchObject({ auto: 1, autoSize: 1 });
    const body = s.claimBody();
    expect((await claim(t, s.a.token, s.roomId, body).expect(200)).body).toEqual({ claimed: true, runId: s.run.id, applyId: body.applyId });
    await claim(t, s.a.token, s.roomId, body).expect(200); // the editor's retry: the same claim, nothing placed twice
    expect(code(await claim(t, s.a.token, s.roomId, s.claimBody()).expect(409))).toBe('MATCH_APPLY_CLAIMED');
    expect(await t.prisma.roomMatchDesignState.count({ where: { designId: s.design.id } })).toBe(1);
    const second = (await t.http().post('/api/v1/designs').set(bearer(s.a.token)).send({ roomId: s.roomId, name: 'd2' }).expect(201)).body as { id: string; version: number };
    await claim(t, s.a.token, s.roomId, s.claimBody({ designId: second.id, designVersion: second.version })).expect(200); // a fresh design takes its own claim
  });

  it('two parallel claims: exactly one wins', async () => {
    const s = await setup(t);
    const results = await Promise.all([claim(t, s.a.token, s.roomId, s.claimBody()), claim(t, s.a.token, s.roomId, s.claimBody())]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('refuses a stale run, a stale design version, a design that has products, a missing run and other accounts', async () => {
    const s = await setup(t);
    expect(code(await claim(t, s.a.token, s.roomId, s.claimBody({ designVersion: s.design.version + 1 })).expect(409))).toBe('VERSION_CONFLICT');
    expect(code(await claim(t, s.a.token, s.roomId, s.claimBody({ runId: randomUUID() })).expect(404))).toBe('NOT_FOUND');
    const other = await account(t);
    await claim(t, other.token, s.roomId, s.claimBody()).expect(404);
    await claim(t, s.a.token, randomUUID(), s.claimBody()).expect(404);
    await claim(t, s.a.token, s.roomId, { designId: 'x' }).expect(400);
    // The room changes after the run: the run is stale.
    await t.http().patch(`/api/v1/rooms/${s.roomId}`).set(bearer(s.a.token)).send({ ceilingHeight: 2.9 }).expect(200);
    const hash = await docHash(t, s.roomId);
    expect(hash).not.toBe(s.run.docHash);
    const stale = await claim(t, s.a.token, s.roomId, s.claimBody({ designVersion: (await t.prisma.design.findUniqueOrThrow({ where: { id: s.design.id } })).version })).expect(409);
    expect(code(stale)).toBe('MATCH_RUN_STALE');
    // The room edit queued a new run for the new document: the GET answers with it (QUEUED, not stale) and no proposal to apply.
    const read = (await t.http().get(`/api/v1/rooms/${s.roomId}/match`).set(bearer(s.a.token)).expect(200)).body;
    expect(read.run).toMatchObject({ status: 'QUEUED', proposal: null });
    expect(read.run.id).not.toBe(s.run.id);
    expect(read.stale).toBe(false);
  });

  it('refuses a design that already replaced a scan', async () => {
    const s = await setup(t);
    const scene = { ...(await t.prisma.design.findUniqueOrThrow({ where: { id: s.design.id } })).scene as Record<string, unknown>, capturedEdits: [{ capturedId: s.objectId, replacedByItemId: 'x' }] };
    await t.prisma.design.update({ where: { id: s.design.id }, data: { scene: scene as never } });
    expect(code(await claim(t, s.a.token, s.roomId, s.claimBody()).expect(409))).toBe('DESIGN_NOT_FRESH');
  });

  it('the claim survives a newer run, a prune of old runs and a purge of PHOTO runs (its row is the design\'s, not a run\'s)', async () => {
    const s = await setup(t);
    const body = s.claimBody();
    await claim(t, s.a.token, s.roomId, body).expect(200);
    await t.prisma.roomMatchRun.deleteMany({ where: { roomId: s.roomId } });
    const read = await t.http().get(`/api/v1/rooms/${s.roomId}/match`).set(bearer(s.a.token)).expect(200);
    expect(read.body.designs[s.design.id].applied.applyId).toBe(body.applyId);
    expect(MATCHER_VERSION).toBeTruthy();
  });

  it('records the review state: validated against the proposal, merged, idempotent, claim untouched', async () => {
    const s = await setup(t);
    await claim(t, s.a.token, s.roomId, s.claimBody()).expect(200);
    const entry = { capturedId: s.objectId, state: 'swapped', productId: 'prod-1' };
    const first = await decide(t, s.a.token, s.roomId, { designId: s.design.id, runId: s.run.id, entries: [entry] }).expect(200);
    expect(first.body.entries[s.objectId]).toMatchObject({ state: 'swapped', productId: 'prod-1' });
    expect(first.body.applied).toBeTruthy();
    await decide(t, s.a.token, s.roomId, { designId: s.design.id, runId: s.run.id, entries: [entry] }).expect(200);
    const bad = (entries: unknown[]) => decide(t, s.a.token, s.roomId, { designId: s.design.id, runId: s.run.id, entries });
    expect(code(await bad([{ capturedId: 'nope', state: 'kept' }]).expect(400))).toBe('DECISION_INVALID');
    expect(code(await bad([{ capturedId: s.objectId, state: 'swapped', productId: 'other' }]).expect(400))).toBe('DECISION_INVALID');
    expect(code(await bad([{ capturedId: s.objectId, state: 'answered', answer: 'x' }]).expect(400))).toBe('DECISION_INVALID');
    await bad([{ capturedId: s.objectId, state: 'hidden' }]).expect(400);
    await bad([]).expect(400);
    await bad(Array.from({ length: 65 }, () => ({ capturedId: s.objectId, state: 'kept' }))).expect(400);
    await decide(t, (await account(t)).token, s.roomId, { designId: s.design.id, runId: s.run.id, entries: [entry] }).expect(404);
    const read = await t.http().get(`/api/v1/rooms/${s.roomId}/match`).set(bearer(s.a.token)).expect(200);
    expect(read.body.designs[s.design.id].entries[s.objectId].state).toBe('swapped');
  });

  it('P2 openings: the GET returns the proposal\'s openings[]; an opening is decided by its o- key (candidate-only swap, kept, reverted), with no answers and no unknown keys', async () => {
    const s = await setup(t);
    const proposal = { ...(s.run.proposal as Record<string, unknown>), openings: [{ key: 'o-door-1', openingId: 'door-1', type: 'DOOR', kind: 'DOOR', widthCm: 90, heightCm: 210, sillCm: 0, candidates: [{ productId: 'door-prod', fit: 'EXACT', dWidthCm: 0, dHeightCm: 0, operation: 'SINGLE_LEAF', edits: [] }], reasonCode: 'EXACT_PRODUCT', reasonTr: 'x' }] };
    await t.prisma.roomMatchRun.update({ where: { id: s.run.id }, data: { proposal } });
    const read = await t.http().get(`/api/v1/rooms/${s.roomId}/match`).set(bearer(s.a.token)).expect(200);
    expect(read.body.run.proposal.openings[0]).toMatchObject({ key: 'o-door-1', candidates: [{ productId: 'door-prod' }] });
    const send = (entries: unknown[]) => decide(t, s.a.token, s.roomId, { designId: s.design.id, runId: s.run.id, entries });
    const swapped = await send([{ capturedId: 'o-door-1', state: 'swapped', productId: 'door-prod' }]).expect(200);
    expect(swapped.body.entries['o-door-1']).toMatchObject({ state: 'swapped', productId: 'door-prod' });
    await send([{ capturedId: 'o-door-1', state: 'kept' }]).expect(200);
    await send([{ capturedId: 'o-door-1', state: 'reverted' }]).expect(200);
    expect(code(await send([{ capturedId: 'o-door-1', state: 'swapped', productId: s.objectId }]).expect(400))).toBe('DECISION_INVALID');
    expect(code(await send([{ capturedId: 'o-door-1', state: 'answered', answer: 'frosted' }]).expect(400))).toBe('DECISION_INVALID');
    expect(code(await send([{ capturedId: 'o-ghost', state: 'kept' }]).expect(400))).toBe('DECISION_INVALID');
    const after = await t.http().get(`/api/v1/rooms/${s.roomId}/match`).set(bearer(s.a.token)).expect(200);
    expect(after.body.designs[s.design.id].entries['o-door-1'].state).toBe('reverted');
  });

  it('a deleted design\'s state is not returned and cascades away with the design row', async () => {
    const s = await setup(t);
    await decide(t, s.a.token, s.roomId, { designId: s.design.id, runId: s.run.id, entries: [{ capturedId: s.objectId, state: 'kept' }] }).expect(200);
    await t.http().delete(`/api/v1/designs/${s.design.id}`).set(bearer(s.a.token)).expect(204);
    const read = await t.http().get(`/api/v1/rooms/${s.roomId}/match`).set(bearer(s.a.token)).expect(200);
    expect(read.body.designs).toEqual({});
  });
  it('abuse cases: another user\'s design, a design of another room, a soft-deleted design, no ROOM_DETECTOR, a superseded run, __proto__', async () => {
    const s = await setup(t);
    const other = await setup(t);
    // Own room + another user's design id; another room's design on this room's path.
    expect((await claim(t, s.a.token, s.roomId, s.claimBody({ designId: other.design.id })).expect(404)).status).toBe(404);
    expect((await decide(t, s.a.token, s.roomId, { designId: other.design.id, runId: s.run.id, entries: [{ capturedId: s.objectId, state: 'kept' }] }).expect(404)).status).toBe(404);
    const second = (await t.http().post('/api/v1/designs').set(bearer(s.a.token)).send({ roomId: s.roomId, name: 'x' }).expect(201)).body as { id: string };
    await t.http().delete(`/api/v1/designs/${second.id}`).set(bearer(s.a.token)).expect(204);
    await claim(t, s.a.token, s.roomId, s.claimBody({ designId: second.id })).expect(404);
    // Flag on, account without ROOM_DETECTOR.
    await t.prisma.user.update({ where: { id: s.a.id }, data: { features: [] } });
    expect(code(await claim(t, s.a.token, s.roomId, s.claimBody()).expect(404))).toBe('MATCH_DISABLED');
    await t.prisma.user.update({ where: { id: s.a.id }, data: { features: ['ROOM_DETECTOR'] } });
    // __proto__ and other reserved ids never reach the store; a superseded run takes no decisions.
    await decide(t, s.a.token, s.roomId, { designId: s.design.id, runId: s.run.id, entries: [{ capturedId: '__proto__', state: 'kept' }] }).expect(400);
    await t.prisma.roomMatchRun.update({ where: { id: s.run.id }, data: { status: 'SUPERSEDED' } });
    await decide(t, s.a.token, s.roomId, { designId: s.design.id, runId: s.run.id, entries: [{ capturedId: s.objectId, state: 'kept' }] }).expect(404);
  });

  it('retention: a deleted room drops the review state; a crop purge clears the choices but keeps the claim', async () => {
    const s = await setup(t);
    await claim(t, s.a.token, s.roomId, s.claimBody()).expect(200);
    await decide(t, s.a.token, s.roomId, { designId: s.design.id, runId: s.run.id, entries: [{ capturedId: s.objectId, state: 'swapped', productId: 'prod-1' }] }).expect(200);
    await t.http().delete(`/api/v1/capture/rooms/${s.roomId}/object-crops`).set(bearer(s.a.token)).expect(200);
    const row = await t.prisma.roomMatchDesignState.findUniqueOrThrow({ where: { designId: s.design.id } });
    expect(row.entries).toEqual({});
    expect(row.applied).toBeTruthy();
    await t.http().delete(`/api/v1/rooms/${s.roomId}`).set(bearer(s.a.token)).expect(204);
    expect(await t.prisma.roomMatchDesignState.count({ where: { roomId: s.roomId } })).toBe(0);
  });
  it('origin MATCH is earned: a save relabelling a manual placement or replacing nothing is 422 MATCH_ORIGIN_INVALID; without the capability header 409', async () => {
    const s = await setup(t);
    const current = (await t.prisma.design.findUniqueOrThrow({ where: { id: s.design.id } })).scene as Record<string, unknown>;
    const item = { id: 'i1', productId: 'prod-x', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MATCH' };
    const put = (scene: unknown, caps = 'match-origin-v1') =>
      t.http().put(`/api/v1/designs/${s.design.id}`).set(bearer(s.a.token)).set('x-scene-capabilities', caps).send({ scene, baseVersion: s.design.version });
    const manual = await put({ ...current, items: [item] }).expect(422);
    expect(code(manual)).toBe('MATCH_ORIGIN_INVALID');
    const wrongScan = await put({ ...current, items: [item], capturedEdits: [{ capturedId: 'not-in-this-room', replacedByItemId: 'i1' }] }).expect(422);
    expect(code(wrongScan)).toBe('MATCH_ORIGIN_INVALID');
    expect(code(await put({ ...current, items: [item] }, '').expect(409))).toBe('SCENE_CAPABILITY_REQUIRED');
  });

  it('surface guests (owner 2026-11-15): a MATCH guest on a matched host is earned from the run\'s surface[]; a product outside the entry or a parent that replaces nothing is 422', async () => {
    const stamp = unique('guest');
    const s = await setup(t);
    const vendorUser = await registerVendor(t, `Guest Vendor ${stamp}`);
    const vendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: vendorUser.email } } });
    await t.prisma.vendorProfile.update({ where: { id: vendor.id }, data: { status: 'APPROVED' } });
    const categories: string[] = [];
    const products: string[] = [];
    try {
      const makeProduct = async (name: string, anchor: 'FLOOR' | 'SURFACE', size: [number, number, number], carries: boolean) => {
        const category = await t.prisma.category.create({ data: { name: `${stamp}-${name}`, slug: `${stamp}-${name}`, depth: 0 } });
        categories.push(category.id);
        await t.prisma.categoryPlacementRule.create({ data: { categoryId: category.id, defaultAnchor: anchor, defaultFixture: 'NONE', allowedAnchors: [anchor], carriesItems: carries } });
        const product = await t.prisma.product.create({
          data: { vendorId: vendor.id, categoryId: category.id, name: `${stamp}-${name}`, slug: `${stamp}-${name}`, status: 'ACTIVE', price: 10, width: size[0], depth: size[1], height: size[2], anchorType: anchor },
        });
        products.push(product.id);
        return product.id;
      };
      const table = await makeProduct('table', 'FLOOR', [1.2, 0.8, 0.7], true);
      const cup = await makeProduct('cup', 'SURFACE', [0.1, 0.1, 0.1], false);
      const other = await makeProduct('other', 'SURFACE', [0.1, 0.1, 0.1], false);
      // The run names the table for the scanned object, and one surface[] entry resting on that object offers only the cup.
      await t.prisma.roomMatchRun.update({
        where: { id: s.run.id },
        data: {
          proposal: {
            version: 1, roomId: s.roomId, docHash: s.run.docHash, pass: 'SIZE',
            entries: [{ capturedId: s.objectId, groupId: 'g1', kind: 'replace', tier: 'CHOOSE', basis: 'size', candidates: [{ productId: table, score: 0.7, sizeDeltaCm: { w: 1, d: 1, h: 1 }, fits: true }], reasonCode: 'MATCH', reasonTr: 'x' }],
            openings: [],
            surface: [{ key: `s-${randomUUID()}`, itemId: randomUUID(), cls: 'decoration', captureKey: 'decoration', slug: null, carrierId: s.objectId, carrierCategory: 'table', local: [0, 0], sizeCm: [10, 10], candidates: [{ productId: cup, score: 0.7, sizeDeltaCm: { w: 0, d: 0 }, fits: true }], approximate: true, reasonCode: 'SIZE_ONLY' }],
          },
        },
      });
      const current = (await t.prisma.design.findUniqueOrThrow({ where: { id: s.design.id } })).scene as Record<string, unknown>;
      const put = (scene: unknown, baseVersion: number) =>
        t.http().put(`/api/v1/designs/${s.design.id}`).set(bearer(s.a.token)).set('x-scene-capabilities', 'match-origin-v1').send({ scene, baseVersion });
      const host = { id: randomUUID(), productId: table, variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MATCH' };
      const guest = (productId: string, origin = 'MATCH') => ({ id: randomUUID(), productId, variantId: null, assetVersion: 1, position: { x: 1, y: 0.7, z: 2 }, rotationY: 0, anchor: 'SURFACE', parentItemId: host.id, origin });
      const edits = [{ capturedId: s.objectId, replacedByItemId: host.id }];
      const scene = (items: unknown[], capturedEdits: unknown[] = edits) => ({ ...current, items, capturedEdits });
      // A parent that replaces no scanned object: the MATCH guest is listed (the MANUAL parent is not).
      const unlinked = guest(cup);
      const noLink = await put(scene([{ ...host, origin: 'MANUAL' }, unlinked], []), s.design.version).expect(422);
      expect(noLink.body).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'not-a-scan-replacement', itemIds: [unlinked.id] } });
      // A product outside the entry's candidates is refused as `product` (the editor then demotes it to MANUAL).
      const wrong = guest(other);
      const wrongRes = await put(scene([host, wrong]), s.design.version).expect(422);
      expect(wrongRes.body).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'product', itemIds: [wrong.id] } });
      // P3 review S1: a MANUAL parent that DID replace the scanned object (it has a link) backs no free guest.
      const underManual = guest(cup);
      const manualRes = await put(scene([{ ...host, origin: 'MANUAL' }, underManual]), s.design.version).expect(422);
      expect(manualRes.body).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'not-a-scan-replacement', itemIds: [underManual.id] } });
      // P3 review S2: 20 identical guests on one matched host: the ones past 8 are refused as `cap` (the editor then demotes exactly those).
      const crowd = Array.from({ length: 20 }, () => guest(cup));
      const capRes = await put(scene([host, ...crowd]), s.design.version).expect(422);
      expect(capRes.body).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'cap', itemIds: crowd.slice(8).map((g) => g.id) } });
      // The earned guest saves, keeps its origin and uses no plan quota slot.
      const good = guest(cup);
      const saved = await put(scene([host, good]), s.design.version).expect(200);
      const stored = (await t.prisma.design.findUniqueOrThrow({ where: { id: s.design.id } })).scene as { items: { id: string; origin: string; parentItemId?: string }[] };
      expect(stored.items.find((i) => i.id === good.id)).toMatchObject({ origin: 'MATCH', parentItemId: host.id });
      // Kept: moving it again is free, even when the run is gone.
      await t.prisma.roomMatchRun.deleteMany({ where: { roomId: s.roomId } });
      const moved = { ...good, position: { x: 1.1, y: 0.7, z: 2 } };
      await put(scene([host, moved]), (saved.body.version as number | undefined) ?? s.design.version + 1).expect(200);
    } finally {
      await t.prisma.design.deleteMany({ where: { id: s.design.id } }).catch(() => undefined);
      await t.prisma.product.deleteMany({ where: { id: { in: products } } }).catch(() => undefined);
      await t.prisma.categoryPlacementRule.deleteMany({ where: { categoryId: { in: categories } } }).catch(() => undefined);
      await t.prisma.category.deleteMany({ where: { id: { in: categories } } }).catch(() => undefined);
      await t.prisma.user.deleteMany({ where: { email: vendorUser.email } }).catch(() => undefined);
    }
  });
});
