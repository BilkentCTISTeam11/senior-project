import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildOpenApiDocument } from '../src/openapi';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, type TestApp } from './helpers/app';

vi.hoisted(() => {
  process.env.COMMERCE_ENABLED = 'off';
  process.env.RATE_LIMIT_ENABLED = 'false';
});

let t: TestApp;
const emails: string[] = [];

beforeAll(async () => { t = await createTestApp(); });
afterAll(async () => {
  if (!t) return;
  try {
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
  } finally {
    await t.close();
  }
});

it('does not register or document commerce routes, even before authentication and DTO validation', async () => {
  const customer = await registerUser(t);
  const vendor = await registerVendor(t);
  emails.push(customer.email, vendor.email);
  const admin = await adminToken(t);
  for (const headers of [{}, bearer(customer.accessToken), bearer(vendor.accessToken), bearer(admin)]) {
    const api = '/api/v1/commerce';
    await t.http().get('/api/v1/vendor/commerce/submerchant/bank-change').set(headers).expect(404);
    await t.http().post('/api/v1/vendor/commerce/submerchant/bank-change').set(headers).send({}).expect(404);
    await t.http().get(`${api}/cart`).set(headers).expect(404);
    await t.http().get(`${api}/checkout-readiness`).set(headers).expect(404);
    await t.http().get(`${api}/checkouts`).set(headers).expect(404);
    await t.http().put(`${api}/cart/lines`).set(headers).send({ quantity: -1 }).expect(404);
    await t.http().delete(`${api}/cart/lines/invalid`).set(headers).expect(404);
    await t.http().post(`${api}/checkouts`).set(headers).send({ revision: -1 }).expect(404);
    await t.http().get(`${api}/checkouts/invalid/payment`).set(headers).expect(404);
    await t.http().post(`${api}/checkouts/invalid/payment`).set(headers).send({}).expect(404);
    await t.http().post(`${api}/iyzico/callback`).set(headers).send({}).expect(404);
    await t.http().post(`${api}/iyzico/webhook`).set(headers).type('text').send('invalid').expect(404);
    await t.http().get(`${api}/orders`).set(headers).expect(404);
    await t.http().get(`${api}/orders/invalid`).set(headers).expect(404);
    await t.http().get(`${api}/orders/invalid/shipment`).set(headers).expect(404);
    await t.http().post(`${api}/orders/invalid/confirm-delivery`).set(headers).send({ revision: 2 }).expect(404);
    await t.http().post(`${api}/orders/invalid/claims`).set(headers).send({ revision: 2, kind: 'DAMAGE' }).expect(404);
    await t.http().get(`${api}/orders/invalid/claims/open`).set(headers).expect(404);
    await t.http().get(`${api}/orders/invalid/claims/invalid/evidence`).set(headers).expect(404);
    await t.http().post('/api/v1/vendor/commerce/orders/invalid/claims/invalid/evidence').set(headers).expect(404);
    await t.http().get(`${api}/orders/invalid/claims/invalid/inspection`).set(headers).expect(404);
    await t.http().get('/api/v1/vendor/commerce/orders/invalid/claims/invalid/inspection').set(headers).expect(404);
    await t.http().post('/api/v1/vendor/commerce/orders/invalid/claims/invalid/inspection').set(headers).expect(404);
    await t.http().get(`${api}/orders/invalid/claims/invalid/proposal`).set(headers).expect(404);
    await t.http().post(`${api}/orders/invalid/claims/invalid/proposal/response`).set(headers).send({}).expect(404);
    await t.http().get('/api/v1/vendor/commerce/orders/invalid/claims/invalid/proposal').set(headers).expect(404);
    await t.http().post('/api/v1/vendor/commerce/orders/invalid/claims/invalid/proposal').set(headers).expect(404);
    await t.http().get('/api/v1/vendor/commerce/orders/invalid/claims/open').set(headers).expect(404);
    await t.http().post('/api/v1/vendor/commerce/orders/invalid/shipment').set(headers).expect(404);
    await t.http().get('/api/v1/admin/commerce/commission-rules').set(headers).expect(404);
    await t.http().put('/api/v1/admin/commerce/commission-rules').set(headers).send({ rateBps: 900 }).expect(404);
    await t.http().get('/api/v1/vendor/commerce/orders').set(headers).expect(404);
    await t.http().put('/api/v1/vendor/commerce/submerchant').set(headers).send({}).expect(404);
    await t.http().post('/api/v1/vendor/commerce/submerchant/recheck').set(headers).expect(404);
  }
  expect(Object.keys(buildOpenApiDocument(t.app).paths).some((path) => path.includes('/commerce/'))).toBe(false);
});
