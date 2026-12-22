import type * as Pg from '../../../api/node_modules/pg';
import type * as Dotenv from '../../../api/node_modules/dotenv';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { seedAdminPassword } from './seedAccounts';

const api = 'http://localhost:3000/api/v1';
const origin = 'http://localhost:8081';
const password = 'password123';
const adminEmail = 'admin@keyif.local';
let adminToken: string;
const testAccounts: string[] = [];
const testVendorIds: string[] = [];
// Mobile browser tests use the seeded admin; cleanup is scoped to this spec's own accounts and vendor decisions.
const requireApi = createRequire(resolve(__dirname, '../../../api/package.json'));
const { Client } = requireApi('pg') as typeof Pg;
const dotenv = requireApi('dotenv') as typeof Dotenv;

test.beforeAll(async ({ request }) => {
  dotenv.config({ path: resolve(__dirname, '../../../../.env'), quiet: true }); // DATABASE_URL for the cleanup
  const adminPassword = seedAdminPassword();
  const login = await request.post(`${api}/auth/login`, { data: { email: adminEmail, password: adminPassword } });
  expect(login.ok()).toBeTruthy(); adminToken = (await login.json()).accessToken;
});
test.afterAll(async () => {
  if (!testAccounts.length) return;
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL keyif.audit_maintenance = 'on'");
    await db.query('DELETE FROM admin_audit_logs WHERE target_id = ANY($1::text[]) AND actor_id IN (SELECT id FROM users WHERE email = $2)', [testVendorIds, adminEmail]);
    await db.query('DELETE FROM users WHERE email = ANY($1::text[])', [testAccounts]);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK'); throw error;
  } finally { await db.end(); }
});
async function signIn(page: Page, accountEmail: string, vendor: boolean) {
  await page.goto(`${origin}/auth/login`);
  await page.getByTestId('login-email').fill(accountEmail);
  await page.getByTestId('login-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(vendor ? `${origin}/vendor` : `${origin}/`);
}

test('suspension updates the native overview and makes both sides read-only; reinstatement resumes the thread', async ({ page, request, browser }, testInfo) => {
  const stamp = randomUUID();
  const vendorEmail = `mobile-m6-store-${stamp}@test.local`;
  const customerEmail = `mobile-m6-customer-${stamp}@test.local`;
  testAccounts.push(vendorEmail, customerEmail);
  const registration = await request.post(`${api}/auth/register-vendor`, { data: { name: 'M6 Vendor Owner', email: vendorEmail, password, companyName: 'M6 Overview Store', taxId: `${Date.now()}`.slice(-10), privacyConsent: true, location: { name: 'Store', address: 'Test street 1', city: 'İstanbul' } } });
  expect(registration.ok()).toBeTruthy();
  const vendorHeaders = { Authorization: `Bearer ${(await registration.json()).accessToken}` };
  const v = await (await request.get(`${api}/vendor/me`, { headers: vendorHeaders })).json();
  testVendorIds.push(v.id);
  const adminHeaders = { Authorization: `Bearer ${adminToken}` };
  const approve = await request.post(`${api}/admin/vendors/${v.id}/approve`, { headers: adminHeaders, data: {} }); expect(approve.ok()).toBeTruthy();
  const customer = await request.post(`${api}/auth/register`, { data: { name: 'M6 Customer', email: customerEmail, password, privacyConsent: true } }); expect(customer.ok()).toBeTruthy();
  const customerHeaders = { Authorization: `Bearer ${(await customer.json()).accessToken}` };
  const opened = await request.post(`${api}/inquiries`, { headers: customerHeaders, data: { vendorId: v.id, body: 'Before suspension' } }); expect(opened.ok()).toBeTruthy();
  const threadId = (await opened.json()).thread.id;
  await signIn(page, vendorEmail, true);
  await expect(page.getByTestId('vendor-status-banner')).toHaveText('Your account is approved — you can publish your products.');
  await expect(page.getByTestId('vendor-new-inquiries')).toHaveText('New inquiries: 1');
  const suspend = await request.post(`${api}/admin/vendors/${v.id}/suspend`, { headers: adminHeaders, data: { reason: 'M6 suspension check' } }); expect(suspend.ok()).toBeTruthy();
  // Navigation refocuses /vendor/me without a new session or stale users/me gate.
  await page.getByRole('tab', { name: 'More', exact: true }).click();
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  await expect(page.getByTestId('vendor-status-banner')).toHaveText('Your account is suspended — listings are hidden and the portal is read-only.');
  await expect(page.getByText('Decision reason: M6 suspension check')).toBeVisible();
  await expect(page.getByTestId('vendor-appeal')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('suspended-overview.png') });
  await page.getByTestId('vendor-new-inquiries').click();
  await expect(page).toHaveURL(`${origin}/inbox`);
  await page.getByTestId(`inquiry-${threadId}`).click();
  await expect(page.getByTestId('vendor-read-only')).toHaveText('Your account is read-only; you can read conversations but not reply');
  await expect(page.getByTestId('message-body')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('suspended-vendor-thread.png') });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
  try {
    const user = await context.newPage(); await signIn(user, customerEmail, false);
    await user.goto(`${origin}/messages/${threadId}`);
    await expect(user.getByTestId('store-unavailable')).toHaveText('This store is not taking messages right now');
    await expect(user.getByTestId('message-body')).toHaveCount(0);
    await expect(user.getByLabel(/You,.*Before suspension, Read/)).toBeVisible();
    await user.screenshot({ path: testInfo.outputPath('suspended-customer-thread.png') });
    const reinstate = await request.post(`${api}/admin/vendors/${v.id}/reinstate`, { headers: adminHeaders, data: { reason: 'M6 check complete' } }); expect(reinstate.ok()).toBeTruthy();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByTestId(`inquiry-${threadId}`).click();
    await expect(page.getByTestId('message-body')).toBeVisible();
    await page.getByTestId('message-body').fill('Vendor continues'); await page.getByTestId('message-send').click();
    await expect(user.getByTestId('message-body')).toBeVisible({ timeout: 12000 });
    await user.getByTestId('message-body').fill('Customer continues'); await user.getByTestId('message-send').click();
    await expect(page.getByText('Customer continues', { exact: true })).toBeVisible({ timeout: 12000 });
  } finally { await context.close(); }
});
