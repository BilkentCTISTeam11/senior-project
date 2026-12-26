import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { CandidateQueryService } from '../src/ai/candidate-query.service';
import type { CandidateSlot } from '../src/ai/candidate-query.types';
import { adminToken, bearer, createTestApp, registerVendor, type TestApp, unique } from './helpers/app';

/** AI-02: CandidateQueryService over real rows. Fixture GLB URLs are inert strings; nothing is downloaded and no LLM is called. */
describe('ai candidates: bounded, public, usable catalogue choices', () => {
  let t: TestApp;
  let service: CandidateQueryService;
  const stamp = unique('aic');
  const emails: string[] = [];
  const categoryIds: string[] = [];
  const objectSlug = `aic-obj-${stamp}`;
  const surfaceSlug = `aic-srf-${stamp}`;
  const idOf: Record<string, string> = {};

  const room = RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CONFIGURATOR_POLYGON',
    originClass: 'A',
    floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
    ceilingHeight: 2.6,
  });
  const slot = (over: Partial<CandidateSlot> = {}): CandidateSlot => ({
    slotId: 'slot', category: objectSlug, kind: 'OBJECT', style: [], colour: [], material: [], priceMax: 100000, ...over,
  });

  async function approvedVendor(label: string) {
    const v = await registerVendor(t, `${label} ${stamp}`);
    emails.push(v.email);
    const admin = await adminToken(t);
    const pending = await t.http().get('/api/v1/admin/vendors').query({ status: 'PENDING', q: v.email }).set(bearer(admin));
    const row = pending.body.items.find((x: { user: { email: string } }) => x.user.email === v.email);
    await t.http().post(`/api/v1/admin/vendors/${row.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } } });
  }

  beforeAll(async () => {
    t = await createTestApp();
    service = t.app.get(CandidateQueryService);
    const good = await approvedVendor('Aday Satici');
    const pendingVendor = await registerVendor(t, `Bekleyen Satici ${stamp}`);
    emails.push(pendingVendor.email);
    const hiddenVendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: pendingVendor.email } } });

    const obj = await t.prisma.category.create({ data: { name: 'Aday Nesne', slug: objectSlug, depth: 0 } });
    const srf = await t.prisma.category.create({ data: { name: 'Aday Yuzey', slug: surfaceSlug, depth: 0 } });
    categoryIds.push(obj.id, srf.id);

    let n = 0;
    const product = async (key: string, vendorId: string, over: Record<string, unknown> = {}) => {
      n += 1;
      const p = await t.prisma.product.create({
        data: {
          vendorId, categoryId: obj.id, name: `${key} ${stamp}`, slug: `${key}-${stamp}`, status: 'ACTIVE',
          price: 100 + n, width: 2, depth: 1, height: 0.9, ...over,
        } as never,
      });
      idOf[key] = p.id;
      return p;
    };
    const asset = (productId: string, over: Record<string, unknown> = {}) =>
      t.prisma.asset3D.create({
        data: { productId, tier: 'TIER1_TEAM', sourceFormat: 'GLB', status: 'VALIDATED', isCurrent: true, glbUrl: `https://example.invalid/${productId}.glb`, ...over } as never,
      });

    for (const key of ['ok1', 'ok2', 'ok3']) await asset((await product(key, good.id)).id);
    await asset((await product('historical', good.id)).id, { isCurrent: false });
    await asset((await product('review', good.id)).id, { status: 'ADMIN_REVIEW' });
    await asset((await product('rejected', good.id)).id, { status: 'REJECTED', isCurrent: false });
    await asset((await product('huge', good.id, { width: 9, depth: 9 })).id);
    // GENEL-29: no price and sold out are never offered; made to order (no stock, a preparation time) is.
    await asset((await product('free', good.id, { price: 0 })).id);
    await asset((await product('soldOut', good.id, { stock: 0 })).id);
    await asset((await product('madeToOrder', good.id, { stock: 0, leadTimeDays: 21 })).id);
    await product('bundle', good.id, { isBundle: true });
    await asset((await product('hiddenVendor', hiddenVendor.id)).id);
    await asset((await product('inactive', good.id, { status: 'INACTIVE' })).id);
    await asset((await product('takenDown', good.id, { takenDownAt: new Date() })).id);

    const finish = async (key: string, spec: Record<string, unknown> | null) => {
      n += 1;
      const p = await t.prisma.product.create({
        data: {
          vendorId: good.id, categoryId: srf.id, kind: 'SURFACE', name: `${key} ${stamp}`, slug: `${key}-${stamp}`, status: 'ACTIVE',
          price: 50 + n, width: 1, depth: 1, height: 0.01,
          ...(spec ? { surface: { create: spec } } : {}),
        } as never,
      });
      idOf[key] = p.id;
    };
    await finish('floorOk', { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 0.6, repeatHeight: 0.6, colorMapUrl: 'https://example.invalid/c.jpg' });
    await finish('floorNoMap', { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 0.6, repeatHeight: 0.6 });
    await finish('wallOnly', { targets: ['WALL'], priceUnit: 'M2', repeatWidth: 0.6, repeatHeight: 0.6, colorMapUrl: 'https://example.invalid/c.jpg' });
  });

  afterAll(async () => {
    try {
      await t.prisma.product.deleteMany({ where: { vendor: { user: { email: { in: emails } } } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.prisma.category.deleteMany({ where: { id: { in: categoryIds } } });
    } finally {
      await t.close();
    }
  });

  it('returns only strictly eligible, visible objects with a current validated asset', async () => {
    const r = await service.candidatesFor(slot(), { room });
    expect(r.candidates.map((c) => c.id).sort()).toEqual([idOf.ok1, idOf.ok2, idOf.ok3, idOf.madeToOrder].sort());
    expect(r.candidates.map((c) => c.id)).not.toContain(idOf.huge);
    expect(r.truncated).toBe(false);
  });

  it('enforces the candidate limit in price order', async () => {
    const r = await service.candidatesFor(slot(), { room, limit: 2 });
    expect(r.candidates).toHaveLength(2);
    expect(r.truncated).toBe(true);
  });

  it('is a subsequence of the real GET /products under matching filters', async () => {
    const res = await t.http().get('/api/v1/products')
      .query({ category: objectSlug, kind: 'OBJECT', has3d: 'true', priceMax: 100000, sort: 'price_asc', pageSize: 60 }).expect(200);
    const listed: string[] = res.body.items.map((i: { id: string }) => i.id);
    const mine = (await service.candidatesFor(slot(), { room })).candidates.map((c) => c.id);
    expect(listed).toEqual(expect.arrayContaining(mine));
    expect(listed.filter((id) => mine.includes(id))).toEqual(mine);
    for (const hidden of ['hiddenVendor', 'inactive', 'takenDown']) expect(listed).not.toContain(idOf[hidden]);
  });

  it('returns only publishable finishes for the requested target', async () => {
    const floor = await service.candidatesFor(slot({ category: surfaceSlug, kind: 'SURFACE', surfaceTarget: 'FLOOR' }), { room });
    expect(floor.candidates.map((c) => c.id)).toEqual([idOf.floorOk]);
    const wall = await service.candidatesFor(slot({ category: surfaceSlug, kind: 'SURFACE', surfaceTarget: 'WALL' }), { room });
    expect(wall.candidates.map((c) => c.id)).toEqual([idOf.wallOnly]);
  });

  it('does not leak private fields', async () => {
    const json = JSON.stringify(await service.candidatesFor(slot(), { room }));
    expect(json).not.toMatch(/glb|example\.invalid|vendor|email/i);
  });

  it('reports NO_FIT when maxDims excludes everything', async () => {
    const r = await service.candidatesFor(slot({ maxDims: { width: 0.5, depth: 0.5, height: 0.5 } }), { room });
    expect(r.candidates).toEqual([]);
    expect(r.emptyReason).toBe('NO_FIT');
  });
});
