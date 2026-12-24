import { expect, test, type Page } from '@playwright/test';

/**
 * P3-2f5 (ClickUp z8tj1ht05d, spec §8.5): resizing a rectangular room keeps every door on its wall and at the same
 * place in the room. The room is stored with vertex 0 at the max corner (4, 3), so the old rebuild from the min corner
 * renumbered every wall and the doors jumped. No catalogue needed; a fresh user, its room and design are deleted after.
 */

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
type Opening = { id: string; wallIndex: number; offset: number; width: number };
type Room = { document: { floorPolygon: [number, number][]; openings: Opening[] } };

async function setup(page: Page) {
  const email = `resize-openings-${stamp()}@test.local`;
  // The throwaway user stays (there is no account delete path); its email is logged so it can be found later.
  test.info().annotations.push({ type: 'e2e-user', description: email });
  console.log(`e2e user: ${email}`);
  const auth = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Resize Openings', email, password: 'password123', privacyConsent: true },
  });
  expect(auth.ok()).toBeTruthy();
  const { accessToken } = (await auth.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  // CCW with vertex 0 at (4, 3): wall 0 runs (4, 3) -> (0, 3) (its start corner moves with the width), wall 3 runs
  // (4, 0) -> (4, 3) (it moves out as a whole, its length is the depth).
  const door = { type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' };
  const room = await page.request.post('/api/v1/rooms/polygon', {
    headers,
    data: {
      name: `ZZ resize openings ${stamp()}`,
      ceilingHeight: 2.7,
      floorPolygon: [[4, 3], [0, 3], [0, 0], [4, 0]],
      openings: [
        { ...door, wallIndex: 0, offset: 1 },
        { ...door, wallIndex: 3, offset: 1 },
      ],
    },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const made = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Resize openings' } });
  expect(made.ok()).toBeTruthy();
  const { id: designId } = (await made.json()) as { id: string };
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  return { roomId, designId, headers };
}

/** World point of an opening's start, and the length of its wall. */
const startOf = (room: Room['document'], o: Opening): [number, number] => {
  const a = room.floorPolygon[o.wallIndex]!;
  const b = room.floorPolygon[(o.wallIndex + 1) % room.floorPolygon.length]!;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [a[0] + ((b[0] - a[0]) / length) * o.offset, a[1] + ((b[1] - a[1]) / length) * o.offset];
};

test('growing a rectangular room keeps every door on its wall and at the same place in the room', async ({ page }) => {
  test.setTimeout(90_000);
  const { roomId, designId, headers } = await setup(page);
  try {
    const before = ((await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as Room).document;
    expect(before.floorPolygon[0]).toEqual([4, 3]);
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Odayı özelleştir' }).click();
    const sheet = page.getByRole('dialog', { name: 'Odayı özelleştir' });
    await sheet.getByRole('spinbutton', { name: 'Genişlik (cm)' }).first().fill('500');
    await sheet.getByRole('spinbutton', { name: 'Derinlik (cm)' }).first().fill('350');
    await sheet.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
    await expect(sheet.getByText('Oda ölçüleri güncellendi.')).toBeVisible();

    const after = ((await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as Room).document;
    expect(after.floorPolygon).toEqual([[5, 3.5], [0, 3.5], [0, 0], [5, 0]]);
    expect(after.openings.map((o) => o.id)).toEqual(before.openings.map((o) => o.id));
    for (const o of after.openings) {
      const was = before.openings.find((b) => b.id === o.id)!;
      expect(o.wallIndex).toBe(was.wallIndex);
    }
    // Wall 0 grew by 1 m at its moving start: the door is re-based by +1 m and keeps its x in the room (z follows
    // the wall out to 3.5).
    const top = after.openings.find((o) => o.wallIndex === 0)!;
    expect(top.offset).toBeCloseTo(2, 6);
    expect(startOf(after, top)[0]).toBeCloseTo(startOf(before, before.openings.find((o) => o.wallIndex === 0)!)[0], 6);
    // Wall 3 moved out to x = 5 and starts at the fixed z = 0: the door keeps its offset and its z.
    const side = after.openings.find((o) => o.wallIndex === 3)!;
    expect(side.offset).toBeCloseTo(1, 6);
    expect(startOf(after, side)[1]).toBeCloseTo(1, 6);
  } finally {
    expect((await page.request.delete(`/api/v1/designs/${designId}`, { headers })).ok()).toBeTruthy();
    expect((await page.request.delete(`/api/v1/rooms/${roomId}`, { headers })).ok()).toBeTruthy();
    // Both are gone for their owner afterwards.
    expect((await page.request.get(`/api/v1/designs/${designId}`, { headers })).status()).toBe(404);
    expect((await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).status()).toBe(404);
  }
});
