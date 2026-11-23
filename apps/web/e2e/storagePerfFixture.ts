import { expect, type Page } from '@playwright/test';
import { startStorage, storageItems, store } from './storageEditor';

/**
 * CV3-09 §10 scene fixture `storage-perf`: a 4.0 x 3.5 m bedroom with a 3.4 m sliding wardrobe (3 panels, wall 1), a 2.4 m hinged
 * wardrobe (3 modules of 0.8 m, wall 2), a 2.4 m open bookcase wall (3 modules of 0.8 m, filled, wall 3) and a TV unit (wall 4).
 * It is built through the real tool flow (hub, wall pick, Oluştur) and then sized with the store's own module actions, so it is
 * exactly what a person can make; the owner's local perf design is not touched.
 */
export const STORAGE_PERF_ROOM = { width: 4, depth: 3.5, ceilingHeight: 2.6, name: 'Yatak odası (storage-perf)' } as const;

export interface PerfFixture {
  sliding: string[];
  hinged: string[];
  bookcase: string[];
  tv: string[];
}

async function create(page: Page, card: 'wardrobe' | 'bookcase' | 'tv', wall: number, pick?: (sheet: ReturnType<Page['getByTestId']>) => Promise<void>) {
  const before = new Set((await storageItems(page)).map((i) => i.id));
  const sheet = await startStorage(page, card, wall);
  await pick?.(sheet);
  await sheet.getByTestId('storage-create').click();
  await expect(sheet.getByTestId('storage-run')).toBeVisible();
  await sheet.getByRole('button', { name: 'Kapat', exact: true }).first().click();
  await expect(page.getByTestId('storage-sheet')).toBeHidden();
  return (await storageItems(page)).filter((i) => !before.has(i.id)).map((i) => i.id);
}

const call = async (page: Page, expression: string, arg?: unknown) => {
  const result = await store<{ ok?: boolean; refusal?: unknown } | undefined>(page, `return ${expression};`, arg);
  expect(result?.ok, JSON.stringify(result)).toBe(true);
};

export async function buildStoragePerfScene(page: Page): Promise<PerfFixture> {
  // Wall 1: the sliding wardrobe, narrowed to 3.4 m with three panels.
  const sliding = await create(page, 'wardrobe', 1, (sheet) => sheet.getByTestId('storage-type').getByRole('radio', { name: 'Sürgülü' }).click());
  while (sliding.length > 1) await call(page, 's.getState().removeModule(arg)', sliding.pop());
  // The 3.4 m width needs the wide sliding template (2.3-3.6 m, 3 or 4 panels): switch the module to it first.
  await call(
    page,
    `(() => { const st = s.getState(); const wide = [...st.templates.entries()].find(([, e]) => e.moduleType === 'STORAGE_SLIDING' && e.revisions.get(e.currentRev)?.params.width.min >= 2.3);
       return wide ? st.changeModuleTemplate(arg, wide[0]) : { ok: false, refusal: 'no wide sliding template' }; })()`,
    sliding[0],
  );
  await call(page, 's.getState().resizeModule(arg, { width: 3.4 })', sliding[0]);
  await call(page, 's.getState().setModuleConfig(arg, { options: { panels: 3 } })', sliding[0]);
  // Wall 2: the hinged wardrobe, three modules of 0.8 m.
  const hinged = await create(page, 'wardrobe', 2);
  while (hinged.length > 3) {
    await call(page, 's.getState().removeModule(arg)', hinged.pop());
  }
  for (const id of hinged) await call(page, 's.getState().resizeModule(arg, { width: 0.8 })', id);
  // Wall 3: the bookcase wall (fill on by default), three modules of 0.8 m.
  const bookcase = await create(page, 'bookcase', 3);
  while (bookcase.length > 3) await call(page, 's.getState().removeModule(arg)', bookcase.pop());
  for (const id of bookcase) await call(page, 's.getState().resizeModule(arg, { width: 0.8 })', id);
  // Wall 4: the TV unit.
  const tv = await create(page, 'tv', 4);
  for (const id of tv) await call(page, 's.getState().resizeModule(arg, { width: 1.6 })', id);
  const blocks = await store<string[]>(page, "return s.getState().validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)");
  expect(blocks).toEqual([]);
  return { sliding, hinged, bookcase, tv };
}
