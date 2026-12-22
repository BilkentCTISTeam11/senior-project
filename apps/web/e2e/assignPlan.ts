import { expect, type APIRequestContext } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

/**
 * S6 §4.9: while payments are off a customer can only switch to the free plan itself (`POST /users/me/plan` answers
 * PLAN_ADMIN_ONLY for a paid plan); paid plans are assigned by an admin. Specs that need a paid plan sign in as the seeded
 * super admin and use `POST /admin/users/:id/plan`.
 */
export async function assignPlan(
  request: APIRequestContext,
  customer: { Authorization: string },
  planCode: string,
): Promise<void> {
  const me = await request.get('/api/v1/users/me', { headers: customer });
  expect(me.ok(), await me.text()).toBeTruthy();
  const { id } = (await me.json()) as { id: string };
  const login = await request.post('/api/v1/auth/login', { data: { email: 'admin@keyif.local', password: seedAdminPassword() } });
  expect(login.ok(), await login.text()).toBeTruthy();
  const admin = { Authorization: `Bearer ${((await login.json()) as { accessToken: string }).accessToken}` };
  const assigned = await request.post(`/api/v1/admin/users/${id}/plan`, { headers: admin, data: { planCode } });
  expect(assigned.ok(), await assigned.text()).toBeTruthy();
}
