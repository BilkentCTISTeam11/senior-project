import { expect, test } from '@playwright/test';
import { captureRoom, premiumCustomer, readHome, rectPolygon, seedNestedPair, seedPendingBlock, signIn } from './homeSeed';

const SHOTS = '/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-roomplan/20edcab4-09fa-464e-a7fc-011b4a810820/scratchpad/zone-shots';

/**
 * Two home flows that need a seeded home (docs/tasks/mobile/P3-gates.md). WRITTEN, NOT RUN.
 *  - P3-4d "Tek oda yap": a room scanned inside another becomes a zone of it (card `home-overlap-card`, dialog `merge-dialog`).
 *  - P3-5 5b: unplaced rooms of a scan session wait in a card `home-block-card` with "Yerleştir"; it opens the placement panel in block mode.
 * Assumes the merge route answers for a home without designs (capture makes none) and that `capture-layout` accepts the session pose
 * (see homeSeed.ts, "UNVERIFIED").
 */
test.describe('nested rooms: Tek oda yap', () => {
  test('a kitchen scanned inside a salon becomes one room with a zone', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-home-merge');
    const home = await seedNestedPair(request, customer);
    await signIn(page, customer);
    await page.goto(`/homes/${home.homeId}`);

    const card = page.getByTestId('home-overlap-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('home-overlap-row')).toHaveCount(1);
    await expect(card.getByTestId('home-overlap-nested')).toContainText('İçerdeki Mutfak');

    // The dry run answers first (POST .../merge with dryRun), then the dialog asks.
    await card.getByTestId('home-overlap-merge').click();
    const dialog = page.getByTestId('merge-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('merge-line').first()).toContainText('İçerdeki Mutfak');
    await expect(dialog).toContainText('Bu işlem geri alınamaz.');

    await dialog.getByTestId('merge-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('home-merge-notice')).toContainText('Tek oda yapıldı: Büyük Salon');
    await expect(page.getByTestId('home-overlap-card')).toHaveCount(0);

    const after = await readHome(request, customer, home.homeId);
    expect(after.spaces.map((s) => s.id)).toEqual([home.bigId]);
  });
});

test.describe('partly overlapping rooms: Tek oda yap (UNION)', () => {
  test('two rooms overlapping by 2 m become one room with a zone', async ({ page, request }, info) => {
    const customer = await premiumCustomer(request, 'e2e-home-union');
    const a = await captureRoom(request, customer, { name: 'Sol Oda', polygon: rectPolygon(0, 0, 5, 4), homeName: 'E2E Kısmi Ev' });
    const b = await captureRoom(request, customer, { name: 'Sağ Oda', polygon: rectPolygon(3, 0, 5, 4), roomType: 'KITCHEN', homeId: a.homeId });
    await signIn(page, customer);
    await page.goto(`/homes/${a.homeId}`);

    const card = page.getByTestId('home-overlap-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('home-overlap-row')).toHaveCount(1);
    await card.getByTestId('home-overlap-merge').click();
    const dialog = page.getByTestId('merge-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('merge-line').first()).toContainText('İki oda birleşip tek oda olur');
    if (process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/union-dialog-${info.project.name}.png` });

    await dialog.getByTestId('merge-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('home-overlap-card')).toHaveCount(0);
    const after = (await readHome(request, customer, a.homeId)) as unknown as { spaces: { id: string; room: { zones?: unknown[] } }[] };
    expect(after.spaces).toHaveLength(1);
    expect(after.spaces[0]!.room.zones?.length ?? 0).toBeGreaterThanOrEqual(1);
  });
});

test.describe('pending scan block', () => {
  test('the card names the waiting rooms, "Yerleştir" opens the block placement and "Kaymaları düzelt" aligns the block in one undo step', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-home-block');
    const home = await seedPendingBlock(request, customer);
    await signIn(page, customer);
    await page.goto(`/homes/${home.homeId}`);

    const card = page.getByTestId('home-block-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId(`home-block-${home.sessionKey}`)).toContainText('2 yeni oda yerleştirilmeyi bekliyor');
    await card.getByTestId(`home-block-place-${home.sessionKey}`).click();

    await expect(page.getByTestId('home-placement')).toBeVisible();
    await expect(page.getByTestId('placement-block')).toBeVisible();
    await expect(page.getByTestId('placement-banner')).toBeVisible();
    await expect(page.getByTestId('home-block-card')).toHaveCount(0); // hidden while placing

    // "Vazgeç" with nothing changed leaves the mode; the block is still pending.
    await page.getByTestId('placement-cancel').click();
    await expect(page.getByTestId('home-placement')).toHaveCount(0);
    await expect(page.getByTestId('home-block-card')).toBeVisible();

    // Open it again for the drift fix.
    await card.getByTestId(`home-block-place-${home.sessionKey}`).click();
    await expect(page.getByTestId('placement-block')).toBeVisible();

    // "Kaymaları düzelt" (P3-5 Rev 3): the block starts 1 m beside the plan; nudge it (Shift+arrow = 5 cm) 20 times so its wall touches the salon's
    // wall (gap 0). The engine only pairs walls up to 50 cm apart and only moves a pair that is under 11 cm or over 29 cm (30-50 cm is a "thick wall"
    // it leaves alone), so it must push the block back out by about 11 cm. The block moves as ONE rigid body, the summary card names its rooms, and
    // ONE undo puts it back. The x of a block room is read from the page: the scale of the plan is the same before and after (the frame only grows).
    const room = page.locator(`[data-space-id="${home.pendingIds[0]}"]`).first();
    await page.getByTestId('home-plan').focus();
    for (let i = 0; i < 20; i++) await page.keyboard.press('Shift+ArrowLeft');
    const nudgedX = (await room.boundingBox())!.x;
    await expect(page.getByTestId('placement-undo')).toBeEnabled();
    await page.getByTestId('placement-align').click();
    await expect(page.getByTestId('placement-align-summary')).toBeVisible();
    await expect(page.getByTestId('placement-align-none')).toHaveCount(0);
    await expect(page.getByTestId(`placement-align-move-${home.pendingIds[0]}`)).toBeVisible();
    await expect(page.getByTestId(`placement-align-move-${home.pendingIds[1]}`)).toBeVisible();
    await expect.poll(async () => (await room.boundingBox())!.x).toBeGreaterThan(nudgedX + 0.5); // pushed back out of the salon's wall
    await page.getByTestId('placement-undo').click();
    await expect(page.getByTestId('placement-align-summary')).toHaveCount(0);
    await expect.poll(async () => Math.abs((await room.boundingBox())!.x - nudgedX)).toBeLessThan(0.5);
  });
});
