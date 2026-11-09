import { expect, test } from '@playwright/test';

/**
 * Task 62 (owner, 2026-11-04): on a phone the web's bottom tab bar matches the mobile app — Keşfet · Odalarım ·
 * Mesajlar · Profil, no "Ara" tab. Search stays reachable from the search bar on Keşfet; desktop keeps its header bar.
 */
const evidence = (name: string) => `../../docs/tasks/62-evidence/${name}`;

test('the phone tab bar has the app tabs only; search stays on Keşfet', async ({ page, isMobile }) => {
  await page.goto('/');
  if (isMobile) {
    const tabBar = page.locator('nav.fixed').last();
    await expect(tabBar.getByRole('link')).toHaveText(['Keşfet', 'Odalarım', 'Mesajlar', 'Profil']);
    await expect(tabBar.getByRole('link', { name: 'Ara' })).toHaveCount(0);
    const search = page.getByRole('main').getByRole('searchbox', { name: 'Ara' });
    await expect(search).toBeVisible();
    await search.fill('koltuk');
    await search.press('Enter');
    await expect(page).toHaveURL(/\/search\?q=koltuk/);
    await page.goto('/');
    await page.screenshot({ path: evidence('phone-tab-bar-mobile.png') });
  } else {
    // md+: the header search bar is unchanged and the phone tab bar is hidden.
    await expect(page.getByRole('banner').getByRole('searchbox', { name: 'Ara' }).first()).toBeVisible();
    await page.screenshot({ path: evidence('header-search-desktop.png') });
  }
});
