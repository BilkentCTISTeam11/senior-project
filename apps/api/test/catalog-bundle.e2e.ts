import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, type TestApp, unique } from './helpers/app';

interface Membership {
  productId: string;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  rotationDelta: number;
}
interface MemberView {
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  rotationDelta: number;
  product: { id: string; name: string; slug: string; thumbnailUrl: string | null };
}
const membership = (members: MemberView[]) => members.map(({ product, ...offsets }) => ({ productId: product.id, ...offsets }));

/** Real ordinary OBJECT regression only. Run through the orchestrator-reviewed isolated API e2e runner. */
describe('CV2-03b2 OBJECT bundle own/public/editor contracts', () => {
  const stamp = unique('cv2-03b2-bundle');
  const categoryId = randomUUID();
  let t: TestApp | undefined;
  let vendorEmail: string | undefined;
  let vendorId: string | undefined;
  let token: string;
  let bundleId: string;
  let bundleSlug: string;
  let expected: Membership[];
  let createdMembers: MemberView[];

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    const vendor = await registerVendor(t, `Bundle vendor ${stamp}`);
    vendorEmail = vendor.email;
    const profile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: vendorEmail } } });
    vendorId = profile.id;
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    token = await loginAs(t, vendorEmail, vendor.password);
    await t.prisma.category.create({ data: { id: categoryId, name: `Bundle leaf ${stamp}`, slug: `bundle-leaf-${stamp}`, depth: 0 } });
    const ids: string[] = [];
    for (const label of ['First', 'Second']) {
      const response = await t.http().post('/api/v1/vendor/products').set(bearer(token)).send({
        name: `${label} member ${stamp}`, categoryId, price: 100, width: 1, depth: 0.5, height: 0.5, anchorType: 'FLOOR',
      }).expect(201);
      ids.push(response.body.id as string);
    }
    expected = [
      { productId: ids[0]!, offsetX: 0.25, offsetY: 0, offsetZ: 0.5, rotationDelta: 0.1 },
      { productId: ids[1]!, offsetX: 2, offsetY: 0.25, offsetZ: -0.5, rotationDelta: -0.2 },
    ];
    const bundle = await t.http().post('/api/v1/vendor/products').set(bearer(token)).send({
      name: `Object bundle ${stamp}`, categoryId, price: 180, width: 3, depth: 1.5, height: 1,
      anchorType: 'FLOOR', isBundle: true, bundleMembers: expected,
    }).expect(201);
    bundleId = bundle.body.id as string;
    bundleSlug = bundle.body.slug as string;
    createdMembers = bundle.body.bundleMembers as MemberView[];
    // Gallery metadata only: no upload/file/worker call, and no accepted catalogue asset is created.
    await t.prisma.productImage.create({ data: {
      id: randomUUID(), productId: bundleId, objectKey: `cv2-03b2-fixture/${stamp}/gallery.jpg`,
      url: `https://example.invalid/${stamp}/gallery.jpg`, width: 1, height: 1,
    } });
  });

  afterAll(async () => {
    if (!t) return;
    try {
      // Discover exact rows only under this unique fixture vendor, including a partially created listing.
      if (vendorEmail) {
        const ownedVendor = await t.prisma.vendorProfile.findFirst({ where: { user: { email: vendorEmail } }, select: { id: true } });
        if (ownedVendor) {
          const products = await t.prisma.product.findMany({ where: { vendorId: ownedVendor.id }, select: { id: true } });
          const ids = products.map(p => p.id);
          // Explicit child ordering avoids bundle-member FK restrictions; product deletion cascades gallery metadata.
          await t.prisma.bundleMember.deleteMany({ where: { bundleProductId: { in: ids } } });
          await t.prisma.product.deleteMany({ where: { id: { in: ids }, vendorId: ownedVendor.id } });
          expect(await t.prisma.product.count({ where: { id: { in: ids } } })).toBe(0);
        }
      }
      await t.prisma.category.deleteMany({ where: { id: categoryId, slug: `bundle-leaf-${stamp}` } });
      if (vendorEmail) await t.prisma.user.deleteMany({ where: { email: vendorEmail } });
      expect(await t.prisma.category.count({ where: { id: categoryId } })).toBe(0);
      if (vendorEmail) expect(await t.prisma.user.count({ where: { email: vendorEmail } })).toBe(0);
      // Approval audit belongs to the dedicated global-setup admin, whose existing teardown handles only its audit.
    } finally {
      await t.close();
    }
  });

  it('creates ordinary OBJECT members and a full own bundle with unchanged minimal summaries', async () => {
    expect(membership(createdMembers)).toEqual(expected);
    for (const member of createdMembers) expect(Object.keys(member.product).sort()).toEqual(['id', 'name', 'slug', 'thumbnailUrl']);
    const rows = await t!.prisma.product.findMany({ where: { id: { in: [bundleId, ...expected.map(m => m.productId)] } }, select: { kind: true } });
    expect(rows).toHaveLength(3);
    expect(rows.every(p => p.kind === 'OBJECT')).toBe(true);
    const detail = await t!.http().get(`/api/v1/vendor/products/${bundleId}`).set(bearer(token)).expect(200);
    expect(membership(detail.body.bundleMembers as MemberView[])).toEqual(expected);
  });

  it('preserves whole membership/offsets through activation, public detail and editor batch', async () => {
    const active = await t!.http().post(`/api/v1/vendor/products/${bundleId}/activate`).set(bearer(token)).expect(201);
    expect(active.body.status).toBe('ACTIVE');
    expect(membership(active.body.bundleMembers as MemberView[])).toEqual(expected);
    const detail = await t!.http().get(`/api/v1/products/${bundleSlug}`).expect(200);
    // The pieces are drafts: the public page counts them and tells nothing else about them.
    expect(detail.body).toMatchObject({ bundleItemCount: 2, bundleMembers: [] });
    expect(JSON.stringify(detail.body)).not.toContain(expected[0]!.productId);
    const [first, second] = expected.map((m) => m.productId);
    const page = async () => (await t!.http().get(`/api/v1/products/${bundleSlug}`).expect(200)).body as { bundleItemCount: number; bundleMembers: MemberView[] };
    await t!.prisma.product.updateMany({ where: { id: { in: [first!, second!] } }, data: { status: 'ACTIVE' } });
    const open = await page();
    expect(membership(open.bundleMembers)).toEqual(expected);
    for (const member of open.bundleMembers) expect(member.product).toMatchObject({ width: 1, depth: 0.5, height: 0.5 });
    for (const hidden of [{ takenDownAt: new Date() }, { deletedAt: new Date() }, { isTestListing: true }, { status: 'INACTIVE' as const }]) {
      await t!.prisma.product.update({ where: { id: first! }, data: { status: 'ACTIVE', takenDownAt: null, deletedAt: null, isTestListing: false, ...hidden } });
      const partly = await page();
      expect(partly.bundleItemCount).toBe(2);
      expect(membership(partly.bundleMembers)).toEqual([expected[1]]);
    }
    await t!.prisma.product.updateMany({ where: { id: { in: [first!, second!] } }, data: { status: 'ACTIVE' } });
    const batch = await t!.http().get('/api/v1/products/batch').query({ ids: [bundleId, expected[0]!.productId].join(',') }).expect(200);
    expect(batch.body).toHaveLength(2);
    const bundle = batch.body.find((p: { id: string }) => p.id === bundleId);
    expect(membership(bundle.bundleMembers as MemberView[])).toEqual(expected);
    // GENEL-25: with a piece that is not public the set names no piece, and the draft itself is not given to a visitor.
    await t!.prisma.product.updateMany({ where: { id: { in: [first!, second!] } }, data: { status: 'DRAFT' } });
    const closed = await t!.http().get('/api/v1/products/batch').query({ ids: [bundleId, first].join(',') }).expect(200);
    expect(closed.body).toEqual([expect.objectContaining({ id: bundleId, bundleMembers: [] })]);
  });

  it('retains members on metadata/status edits and replaces/clears them only by explicit existing contracts', async () => {
    const edited = await t!.http().patch(`/api/v1/vendor/products/${bundleId}`).set(bearer(token)).send({ name: `Renamed ${stamp}`, isBundle: true }).expect(200);
    expect(membership(edited.body.bundleMembers as MemberView[])).toEqual(expected);
    const inactive = await t!.http().post(`/api/v1/vendor/products/${bundleId}/deactivate`).set(bearer(token)).expect(201);
    expect(inactive.body.status).toBe('INACTIVE');
    expect(membership(inactive.body.bundleMembers as MemberView[])).toEqual(expected);
    const replacement = [{ ...expected[1]!, offsetX: 1.25, offsetZ: 1.5 }];
    const replaced = await t!.http().patch(`/api/v1/vendor/products/${bundleId}`).set(bearer(token)).send({ bundleMembers: replacement }).expect(200);
    expect(membership(replaced.body.bundleMembers as MemberView[])).toEqual(replacement);
    expect(await t!.prisma.bundleMember.count({ where: { bundleProductId: bundleId } })).toBe(1);
    // OC-42: the same product several times, each copy with its own place, in the order sent.
    const repeated = [0, 0.4, 0.8, 1.2].map((offsetX, i) => ({ ...expected[1]!, offsetX, rotationDelta: i * 0.5 }));
    const four = await t!.http().patch(`/api/v1/vendor/products/${bundleId}`).set(bearer(token)).send({ bundleMembers: [expected[0]!, ...repeated] }).expect(200);
    expect(membership(four.body.bundleMembers as MemberView[])).toEqual([expected[0]!, ...repeated]);
    await t!.http().post(`/api/v1/vendor/products/${bundleId}/activate`).set(bearer(token)).expect(201);
    const page = await t!.http().get(`/api/v1/products/${four.body.slug as string}`).expect(200);
    expect(page.body.price).toBe(180);
    expect(page.body).toMatchObject({ bundleItemCount: 5, bundleMembers: [] }); // draft pieces, as above
    const card = await t!.http().get('/api/v1/products').query({ category: `bundle-leaf-${stamp}` }).expect(200);
    expect(card.body.items).toEqual([expect.objectContaining({ id: bundleId, price: 180, bundleItemCount: 5 })]);
    // OC-43: no saving while a piece is a draft; the vendor form learns why per piece.
    const offers = async () => {
      const [list, detail, batch] = await Promise.all([
        t!.http().get('/api/v1/products').query({ category: `bundle-leaf-${stamp}` }).expect(200),
        t!.http().get(`/api/v1/products/${four.body.slug as string}`).expect(200),
        t!.http().get('/api/v1/products/batch').query({ ids: bundleId }).expect(200),
      ]);
      return [list.body.items.find((i: { id: string }) => i.id === bundleId).setOffer, detail.body.setOffer, batch.body[0].setOffer] as unknown[];
    };
    const pieceIds = expected.map((m) => m.productId);
    expect(await offers()).toEqual([null, null, null]);
    const own = await t!.http().get(`/api/v1/vendor/products/${bundleId}`).set(bearer(token)).expect(200);
    expect(own.body.setPiecePrices).toEqual({ [pieceIds[0]!]: null, [pieceIds[1]!]: null });
    // Published pieces: 100 + 4 x 100 against 180. A cheaper available variant lowers the claim; an unavailable one does not.
    await t!.prisma.product.updateMany({ where: { id: { in: pieceIds } }, data: { status: 'ACTIVE' } });
    expect(await offers()).toEqual(Array(3).fill({ partsTotal: 500, saving: 320, savingPercent: 64 }));
    const editor = await t!.http().get('/api/v1/products/batch').query({ ids: bundleId }).expect(200);
    expect(membership(editor.body[0].bundleMembers as MemberView[])).toEqual([expected[0]!, ...repeated]);
    await t!.prisma.productVariant.createMany({ data: [
      { productId: pieceIds[1]!, name: 'Cheap', type: 'COLOUR', value: '#ffffff', priceDelta: -10 },
      { productId: pieceIds[1]!, name: 'Gone', type: 'COLOUR', value: '#000000', priceDelta: -50, available: false },
    ] });
    expect(await offers()).toEqual(Array(3).fill({ partsTotal: 460, saving: 280, savingPercent: 60 }));
    const listed = await t!.http().get('/api/v1/vendor/products').query({ pageSize: 100 }).set(bearer(token)).expect(200);
    const piecePrice = (id: string) => (listed.body.items as { id: string; setPiecePrice: number | null }[]).find((i) => i.id === id)?.setPiecePrice;
    expect([...pieceIds, bundleId].map(piecePrice)).toEqual([100, 90, null]);
    // OC-43: a sold-out piece cannot be bought singly, so the set claims nothing.
    await t!.prisma.product.update({ where: { id: pieceIds[0]! }, data: { stock: 0 } });
    expect(await offers()).toEqual([null, null, null]);
    const sold = await t!.http().get(`/api/v1/vendor/products/${bundleId}`).set(bearer(token)).expect(200);
    expect(sold.body.setPiecePrices).toEqual({ [pieceIds[0]!]: 'SOLD_OUT', [pieceIds[1]!]: 90 });
    await t!.prisma.product.update({ where: { id: pieceIds[0]! }, data: { stock: null } });
    await t!.prisma.product.update({ where: { id: pieceIds[0]! }, data: { takenDownAt: new Date() } });
    expect(await offers()).toEqual([null, null, null]);
    await t!.prisma.product.update({ where: { id: pieceIds[0]! }, data: { takenDownAt: null } });
    await t!.prisma.product.updateMany({ where: { id: { in: pieceIds } }, data: { status: 'DRAFT' } });
    await t!.prisma.productVariant.deleteMany({ where: { productId: { in: pieceIds } } });
    const send = (bundleMembers: object[]) => t!.http().patch(`/api/v1/vendor/products/${bundleId}`).set(bearer(token)).send({ bundleMembers });
    // Two overlapping saves leave exactly one of the two lists, never both and never a mix.
    const [listA, listB] = [0, 10].map((base) => Array.from({ length: 6 }, (_, i) => ({ ...expected[1]!, offsetX: base + i })));
    for (let round = 0; round < 8; round++) {
      const answers = await Promise.all([send(listA!), send(listB!)]);
      expect(answers.map((a) => a.status)).toEqual([200, 200]);
      const kept = await t!.prisma.bundleMember.findMany({ where: { bundleProductId: bundleId }, orderBy: { sortOrder: 'asc' }, select: { offsetX: true } });
      expect([listA, listB].map((l) => JSON.stringify(l!.map((m) => m.offsetX)))).toContain(JSON.stringify(kept.map((m) => m.offsetX)));
    }
    await send(Array.from({ length: 40 }, () => expected[0]!)).expect(200);
    await send(Array.from({ length: 41 }, () => expected[0]!)).expect(400);
    await send([expected[0]!, { ...expected[0]!, productId: bundleId }]).expect(400); // a set is never inside a set, itself included
    const cleared = await t!.http().patch(`/api/v1/vendor/products/${bundleId}`).set(bearer(token)).send({ isBundle: false }).expect(200);
    expect(cleared.body.isBundle).toBe(false); expect(cleared.body.bundleMembers).toEqual([]);
    expect(await t!.prisma.bundleMember.count({ where: { bundleProductId: bundleId } })).toBe(0);
    const batch = await t!.http().get('/api/v1/products/batch').query({ ids: bundleId }).expect(200);
    expect(batch.body).toHaveLength(1); expect(batch.body[0].isBundle).toBe(false);
    expect(batch.body[0]).not.toHaveProperty('bundleMembers');
  });
});
