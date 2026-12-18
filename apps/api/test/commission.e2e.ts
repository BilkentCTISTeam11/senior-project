import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { StepUpService } from '../src/auth/step-up/step-up.service';
import { AuditService } from '../src/audit/audit.service';
import { commissionScopeKey } from '../src/commerce/commission';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';
import { E2E_ADMIN_PASSWORD } from './helpers/e2e-admin';

vi.hoisted(() => {
  process.env.COMMERCE_ENABLED = 'on';
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.STEP_UP = 'enforce';
});

const path = '/api/v1/admin/commerce/commission-rules';
const sellerPath = '/api/v1/vendor/commerce/orders';
const cartPath = '/api/v1/commerce/cart';
const stamp = unique('sa3');
const emails: string[] = [];
const vendors: string[] = [];
const categories: string[] = [];
const checkouts: string[] = [];
let t: TestApp;
let admin: string;
let customer: string;
let seller: string;
let secondSeller: string;
let analyst: string;

async function vendor() {
  const account = await registerVendor(t, unique('sa3-shop'));
  emails.push(account.email);
  const vendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: account.email } } });
  await t.prisma.vendorProfile.update({ where: { id: vendor.id }, data: { status: 'APPROVED' } });
  vendors.push(vendor.id);
  return account.accessToken;
}

function update(body: Record<string, unknown>, token = admin) {
  return t.http().put(path).set(bearer(token)).send({ note: 'Approved sandbox commission', ...body });
}

async function createOrder(vendorId: string, categoryId: string, price: string) {
  return t.prisma.product.create({
    data: {
      name: unique('commission-chair'), slug: unique('commission-chair'), vendorId, categoryId, price,
      width: 1, depth: 1, height: 1, stock: 20, status: 'ACTIVE', commerceApproval: { create: { vendorId } },
    },
  });
}

beforeAll(async () => {
  t = await createTestApp();
  admin = await adminToken(t);
  const buyer = await registerUser(t);
  emails.push(buyer.email);
  customer = buyer.accessToken;
  seller = await vendor();
  secondSeller = await vendor();
  const limited = await registerUser(t);
  emails.push(limited.email);
  await t.prisma.user.update({
    where: { email: limited.email }, data: { role: 'ADMIN', adminMember: { create: { role: 'ANALYST' } } },
  });
  analyst = (await t.http().post('/api/v1/auth/login').send({ email: limited.email, password: limited.password }).expect(200)).body.accessToken;
  for (const name of ['one', 'two']) {
    categories.push((await t.prisma.category.create({ data: { name, slug: `${stamp}-${name}`, depth: 0 } })).id);
  }
});

afterAll(async () => {
  if (!t) return;
  try {
    const where = { OR: [{ vendorId: { in: vendors } }, { categoryId: { in: categories } }] };
    const rules = await t.prisma.commerceCommissionRule.findMany({ where, select: { id: true } });
    await t.prisma.$transaction(async (tx) => {
      const ids = rules.map(({ id }) => id);
      if (ids.length) {
        await tx.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`;
        await tx.$executeRaw`DELETE FROM admin_audit_logs WHERE target_type = 'commerce_commission_rule' AND target_id = ANY(${ids}::text[])`;
      }
      await tx.commerceCommissionRule.deleteMany({ where });
    });
    await t.prisma.commerceOrderEvent.deleteMany({ where: { order: { checkoutId: { in: checkouts } } } });
    await t.prisma.commerceOrderLine.deleteMany({ where: { order: { checkoutId: { in: checkouts } } } });
    await t.prisma.commerceOrder.deleteMany({ where: { checkoutId: { in: checkouts } } });
    await t.prisma.commerceCheckout.deleteMany({ where: { id: { in: checkouts } } });
    await t.prisma.product.deleteMany({ where: { categoryId: { in: categories } } });
    await t.prisma.category.deleteMany({ where: { id: { in: categories } } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
  } finally {
    await t.close();
  }
});

it('protects rules, requires step-up, rejects coercion and keeps one audit event per change', async () => {
  const target = { vendorId: vendors[0], categoryId: categories[0] };
  for (const token of [analyst, seller, customer]) {
    await t.http().get(path).set(bearer(token)).expect(403);
    await update({ ...target, rateBps: 800, expectedRevision: 0 }, token).expect(403);
  }
  await t.http().get(path).expect(401);
  await t.http().get(path).set(bearer(admin)).set('X-Renoda-Surface', 'app').expect(403);
  expect((await t.http().get('/api/v1/admin/me').set(bearer(admin)).expect(200)).body.commerceAvailable).toBe(true);

  const stepUp = t.app.get(StepUpService);
  stepUp.now = () => Date.now() + 6 * 60_000;
  try {
    expect((await update({ ...target, rateBps: 800, expectedRevision: 0 }).expect(403)).body.code).toBe('STEP_UP_REQUIRED');
    await t.http().post('/api/v1/auth/step-up').set(bearer(admin)).send({ password: E2E_ADMIN_PASSWORD }).expect(200);
    for (const rateBps of [true, '800', 800.1, 799, 1201, undefined]) {
      await update({ ...target, rateBps, expectedRevision: 0 }).expect(400);
    }
    await update({ rateBps: 800, expectedRevision: 0 }).expect(400);
    await update({ ...target, rateBps: 800, expectedRevision: '0' }).expect(400);
    expect((await update({ ...target, rateBps: null, expectedRevision: 0 }).expect(200)).body.id).toBeNull();
    const results = await Promise.all([
      update({ ...target, rateBps: 800, expectedRevision: 0 }),
      update({ ...target, rateBps: 800, expectedRevision: 0 }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    const id = results.find(({ status }) => status === 200)!.body.id as string;
    await update({ ...target, rateBps: 800, expectedRevision: 1 }).expect(200);
    await update({ ...target, rateBps: null, expectedRevision: 1 }).expect(200);
    await update({ ...target, rateBps: 900, expectedRevision: 1 }).expect(409);
    const history = (await t.http().get(`${path}/${id}/history`).set(bearer(admin)).expect(200)).body;
    expect(history.items).toMatchObject([{ previousRateBps: 800, rateBps: null, revision: 2 }, { previousRateBps: null, rateBps: 800, revision: 1 }]);
    await t.http().get(`${path}/${id}/history`).set(bearer(seller)).expect(403);
    const auditQuery = { targetType: 'commerce_commission_rule', targetId: id };
    expect((await t.http().get('/api/v1/admin/audit-log').query(auditQuery).set(bearer(analyst)).expect(200)).body.items).toEqual([]);
    expect((await t.http().get('/api/v1/admin/audit-log').query(auditQuery).set(bearer(admin)).expect(200)).body.items).toHaveLength(2);
    const csv = await t.http().get('/api/v1/admin/audit-log/export.csv').query(auditQuery).set(bearer(analyst)).expect(200);
    expect(csv.text).not.toContain('commerce.commission');
    const auditFailure = vi.spyOn(t.app.get(AuditService), 'record').mockRejectedValueOnce(new Error('simulated audit failure'));
    try {
      await update({ ...target, rateBps: 900, expectedRevision: 2 }).expect(500);
    } finally {
      auditFailure.mockRestore();
    }
    expect(await t.prisma.commerceCommissionRule.findUnique({ where: { id } })).toMatchObject({ rateBps: null, revision: 2 });
  } finally {
    stepUp.now = Date.now;
  }
});

it('snapshots mixed rates and keeps financial details visible only to the order vendor', async () => {
  admin = await adminToken(t);
  const pair = { vendorId: vendors[0]!, categoryId: categories[0]! };
  const pairRule = await t.prisma.commerceCommissionRule.findUnique({ where: { scopeKey: commissionScopeKey(pair.vendorId, pair.categoryId) } });
  await update({ ...pair, rateBps: 800, expectedRevision: pairRule?.revision ?? 0 }).expect(200);
  const listings = [
    await createOrder(vendors[0]!, categories[0]!, '100'),
    await createOrder(vendors[0]!, categories[1]!, '40'),
    await createOrder(vendors[1]!, categories[1]!, '1'),
  ];
  let cart = (await t.http().get(cartPath).set(bearer(customer)).expect(200)).body;
  for (const listing of listings) {
    cart = (await t.http().put(`${cartPath}/lines`).set(bearer(customer)).send({ productId: listing.id, quantity: 1, revision: cart.revision }).expect(200)).body;
  }
  const key = randomUUID();
  const checkout = () => t.http().post('/api/v1/commerce/checkouts').set(bearer(customer)).set('Idempotency-Key', key).send({ revision: cart.revision, quoteToken: cart.quoteToken });
  const receipt = (await checkout().expect(201)).body;
  checkouts.push(receipt.id);
  for (const receiptOrder of receipt.orders) {
    expect(receiptOrder).not.toHaveProperty('commissionMinor');
    expect(receiptOrder).not.toHaveProperty('vendorNetMinor');
    for (const line of receiptOrder.lines) expect(line).not.toHaveProperty('commissionRateBps');
  }
  const order = receipt.orders.find((record: { vendorId: string }) => record.vendorId === vendors[0]);
  const summary = (await t.http().get(sellerPath).set(bearer(seller)).expect(200)).body;
  expect(summary.items).toMatchObject([{ id: order.id, state: 'CREATED', grossMinor: '14000', commissionMinor: '1280', vendorNetMinor: '12720' }]);
  const detail = (await t.http().get(`${sellerPath}/${order.id}`).set(bearer(seller)).expect(200)).body;
  expect(detail.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ commissionRateBps: 800, commissionMinor: '800' }),
    expect.objectContaining({ commissionRateBps: 1200, commissionMinor: '480' }),
  ]));
  await t.http().get(`${sellerPath}/${order.id}`).set(bearer(secondSeller)).expect(404);
  await t.http().get(sellerPath).set(bearer(customer)).expect(403);
  await t.http().get(sellerPath).set(bearer(admin)).expect(403);
  expect(JSON.stringify(detail)).not.toMatch(/buyerId|commissionRuleId/);

  const applied = await t.prisma.commerceCommissionRule.findUniqueOrThrow({ where: { scopeKey: commissionScopeKey(pair.vendorId, pair.categoryId) } });
  await update({ ...pair, rateBps: 1000, expectedRevision: applied.revision }).expect(200);
  await t.prisma.product.update({ where: { id: listings[0]!.id }, data: { price: 300, categoryId: categories[1] } });
  expect((await checkout().expect(201)).body).toEqual(receipt);
  expect(await t.prisma.commerceOrderLine.findFirstOrThrow({ where: { orderId: order.id, productId: listings[0]!.id } })).toMatchObject({
    commissionRateBps: 800, commissionRuleId: applied.id, commissionRuleRevision: applied.revision,
  });
  await t.prisma.vendorProfile.update({ where: { id: pair.vendorId }, data: { status: 'SUSPENDED' } });
  expect((await t.http().get(`${sellerPath}/${order.id}`).set(bearer(seller)).expect(200)).body).toEqual(detail);
  expect((await t.http().get('/api/v1/vendor/me').set(bearer(seller)).expect(200)).body.commerceAvailable).toBe(true);

  const legacy = await t.prisma.commerceCheckout.create({
    data: { requestKey: randomUUID(), fingerprint: 'legacy', cartRevision: 0, orders: {
      create: { vendorId: pair.vendorId, currency: 'TRY', subtotalMinor: 150n },
    } },
    include: { orders: true },
  });
  checkouts.push(legacy.id);
  expect((await t.http().get(`${sellerPath}/${legacy.orders[0]!.id}`).set(bearer(seller)).expect(200)).body).toMatchObject({
    grossMinor: '150', commissionMinor: null, vendorNetMinor: null,
  });
});
