import { expect, test, type Page } from '@playwright/test';

const unique = () =>
  `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}@test.local`;
const password = 'password123';

async function register(page: Page, email: string) {
  await page.goto('http://localhost:8081/auth/register/user');
  await page.getByRole('textbox', { name: 'Full name' }).fill('Mobile Account QA');
  await page.getByRole('textbox', { name: 'E-mail' }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('checkbox').first().click();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL('http://localhost:8081/');
}

test('register, edit profile, switch plan, change password and language', async ({
  page,
  request,
}) => {
  const email = unique();
  await register(page, email);
  await page.goto('http://localhost:8081/profile');
  await expect(page.getByText('Mobile Account QA')).toBeVisible();
  await expect(page.getByText(/not verified yet/)).toBeVisible();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('button', { name: 'Raw scans', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Account information' }).click();
  await page.getByRole('textbox', { name: 'Full name' }).fill('Renamed Account QA');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.goto('http://localhost:8081/profile');
  await expect(page.getByText('Renamed Account QA')).toBeVisible();

  await page.goto('http://localhost:8081/plans');
  const paid = page.getByRole('button', { name: 'Select' }).first();
  await paid.click();
  await expect(page.getByText('Current plan').last()).toBeVisible();

  await page.goto('http://localhost:8081/settings/password');
  const oldRefresh = await page.evaluate(() => sessionStorage.getItem('keyif.refreshToken'));
  await page.getByLabel('Current password').fill(password);
  await page.getByLabel('New password', { exact: true }).fill('new-password123');
  await page.getByLabel('New password (repeat)').fill('new-password123');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/other devices/)).toBeVisible();
  expect(oldRefresh).toBeTruthy();
  const rejected = await request.post('http://localhost:3000/api/v1/auth/refresh', {
    data: { refreshToken: oldRefresh },
  });
  expect(rejected.status()).toBe(401);
  expect((await rejected.json()).code).toBe('REFRESH_INVALID');

  await page.goto('http://localhost:8081/settings/language');
  await page.getByRole('button', { name: 'Türkçe' }).click();
  await expect(page.getByText('Ayarlar')).toBeVisible();
});

test('forgot password delivers a web reset link and mobile accepts the new password', async ({
  page,
  request,
  context,
}) => {
  const email = unique();
  await register(page, email);
  await page.goto('http://localhost:8081/profile');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto('http://localhost:8081/auth/forgot-password');
  await page.getByRole('textbox', { name: 'E-mail' }).fill(email);
  await page.getByRole('button', { name: 'Send link' }).click();
  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByText(/opens in your browser/)).toBeVisible();

  let messageId = '';
  await expect
    .poll(
      async () => {
        const response = await request.get('http://localhost:8025/api/v1/messages');
        const body = (await response.json()) as {
          messages: { ID: string; To: { Address: string }[]; Subject: string }[];
        };
        messageId =
          body.messages.find(
            (message) =>
              message.To.some((to) => to.Address === email) && /sıfırlama/.test(message.Subject),
          )?.ID ?? '';
        return messageId;
      },
      { timeout: 15_000 },
    )
    .not.toBe('');
  const messageResponse = await request.get(`http://localhost:8025/api/v1/message/${messageId}`);
  const message = (await messageResponse.json()) as { Text: string };
  const link = message.Text.match(/https?:\/\/[^\s]+\/reset-password\?token=[^\s]+/)?.[0];
  expect(link).toBeTruthy();
  const web = await context.newPage();
  const reset = new URL(link!);
  await web.goto(`http://localhost:5173/reset-password${reset.search}`);
  await web.getByLabel(/^(Yeni şifre|New password)$/).fill('new-password123');
  await web.getByLabel(/^(Yeni şifre \(tekrar\)|New password \(repeat\))$/).fill('new-password123');
  await web.getByRole('button', { name: /^(Şifreyi kaydet|Save password)$/ }).click();
  await expect(web.getByRole('status')).toContainText(/Şifren sıfırlandı|Your password was reset/);
  await web.close();

  await page.getByRole('button', { name: 'Back to sign in' }).click();
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill('new-password123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('http://localhost:8081/');
  await page.goto('http://localhost:8081/profile');
  await expect(page.getByText('Mobile Account QA')).toBeVisible();
});
