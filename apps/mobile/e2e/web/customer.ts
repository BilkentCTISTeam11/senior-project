import { expect, type APIRequestContext } from '@playwright/test';

export async function createCustomer(request: APIRequestContext) {
  const email = `mobile-customer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.local`;
  const password = 'password123';
  const name = 'Mobile Customer QA';
  const response = await request.post('http://localhost:3000/api/v1/auth/register', { data: { name, email, password, privacyConsent: true, marketingConsent: false } });
  expect(response.ok()).toBeTruthy();
  return { email, password, name };
}
