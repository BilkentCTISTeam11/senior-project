// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PLAN_EXPORT_NOTICE } from '@keyif/scene-engine';
import { ApiError } from '../api/client';
import type * as HomesApi from './homes.api';
import type * as ApiClient from '../api/client';
import type { HomeDetail } from './homes.api';
import { AreaTableCard } from './AreaTableCard';
import { PlanExportDialog } from './PlanExportDialog';
import { PLAN_ACK_KEY, resetPlanExportAck } from './planExport';

const state = vi.hoisted(() => ({ update: undefined as unknown, pdf: undefined as unknown, api: undefined as unknown }));
vi.mock('./planPdf', () => ({
  loadPlanFont: async () => new Uint8Array([1]),
  planSheetsToPdf: (...args: unknown[]) => (state.pdf as (...a: unknown[]) => unknown)(...args),
}));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiClient>()),
  api: (path: string) => (state.api as (p: string) => unknown)(path),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));
vi.mock('./homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  updateHomePlanSettings: (...args: unknown[]) => (state.update as (...a: unknown[]) => unknown)(...args),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const poly = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]] as [number, number][];
const space = (id: string, levelId: string, name: string, x: number, extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: poly(4, 3), invalid: false, openings: [], structureOpenings: [], structures: [] },
  ...extra,
});
const home = (extra: Partial<HomeDetail> = {}): HomeDetail => ({
  id: 'h1', name: 'Çalışma Evi', customName: 'Çalışma Evi', updatedAt: '2026-11-14T10:00:00Z', createdAt: '2026-11-01T10:00:00Z',
  outerWallThickness: null, northAngle: null,
  levels: [{ id: 'l1', name: 'Zemin kat', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Birinci kat', elevation: 3, sortOrder: 1 }],
  spaces: [
    space('a', 'l1', 'Salon', 0),
    space('b', 'l1', 'Balkon', 5, { kind: 'OUTDOOR', roomType: null }),
    space('c', 'l2', 'Yatak', 0, { roomType: 'BEDROOM' }),
  ],
  connections: [],
  ...extra,
} as unknown as HomeDetail);

let downloads: { name: string; type: string; text: string }[] = [];
let blobs: Blob[] = [];
beforeEach(() => {
  downloads = []; blobs = [];
  window.localStorage.clear();
  resetPlanExportAck();
  state.update = vi.fn().mockResolvedValue({});
  state.pdf = vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
  state.api = vi.fn(async (path: string) => {
    if (path === '/users/me/professional') return { profile: { officeName: 'Atölye Ece' } };
    if (path === '/projects/p1') return { id: 'p1', name: 'Kadıköy dairesi', client: { id: 'c1', name: 'Ayşe Yılmaz' } };
    if (path === '/users/me') return { name: 'Ece Kaya' };
    throw new Error(`unexpected ${path}`);
  });
  URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return `blob:${blobs.length - 1}`; });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobs[Number(this.href.replace('blob:', ''))]!;
    downloads.push({ name: this.download, type: blob.type, text: '' });
  });
});
afterEach(() => { vi.restoreAllMocks(); });

async function mount(node: (client: QueryClient) => React.ReactElement) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  const client = new QueryClient();
  await act(async () => { root.render(<QueryClientProvider client={client}>{node(client)}</QueryClientProvider>); });
  return { element, client, done: () => { act(() => root.unmount()); element.remove(); } };
}
const readBlob = (b: Blob) => new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(b); });
const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const button = (el: Element, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
const typeInto = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const setSelect = async (select: HTMLSelectElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};
const dialog = (h: HomeDetail, onZero = vi.fn()) => mount(() => <PlanExportDialog home={h} zeroLevelId={null} onZeroLevelChange={onZero} onClose={() => undefined} />);
const ackBox = (el: Element) => el.querySelector<HTMLInputElement>('input[type="checkbox"]');

it('shows the notice and keeps the download disabled until the acknowledgement is given, then remembers it', async () => {
  const { element, done } = await dialog(home());
  expect(element.textContent).toContain(PLAN_EXPORT_NOTICE);
  expect(element.textContent).toContain('homes.export.ack');
  const dxf = button(element, 'homes.export.dxf') as HTMLButtonElement;
  expect(dxf.disabled).toBe(true);
  await click(dxf);
  expect(downloads).toHaveLength(0);
  await click(ackBox(element));
  expect(dxf.disabled).toBe(false);
  expect(window.localStorage.getItem(PLAN_ACK_KEY)).toBe('1');
  // The box stays mounted (checked, labelled "acknowledged") so focus is not lost.
  expect(ackBox(element)).not.toBeNull();
  expect(ackBox(element)!.checked).toBe(true);
  expect(element.textContent).toContain('homes.export.acked');
  done();
});

it('an earlier acknowledgement is read from localStorage: no checkbox, download enabled', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const { element, done } = await dialog(home());
  expect(ackBox(element)).toBeNull();
  expect((button(element, 'homes.export.dxf') as HTMLButtonElement).disabled).toBe(false);
  done();
});

it('works when localStorage throws (acknowledgement holds for the page only)', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  resetPlanExportAck();
  const { element, done } = await dialog(home());
  await click(ackBox(element));
  expect((button(element, 'homes.export.dxf') as HTMLButtonElement).disabled).toBe(false);
  done();
});

it('"all levels" downloads one DXF per level with the folded file names; one level downloads only that file', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const { element, done } = await dialog(home());
  await click(button(element, 'homes.export.dxf'));
  await vi.waitFor(() => expect(downloads).toHaveLength(2));
  expect(downloads.map((d) => d.name)).toEqual(['calisma-evi-zemin-kat-rolove-taslak.dxf', 'calisma-evi-birinci-kat-rolove-taslak.dxf']);
  expect(downloads.every((d) => d.type === 'application/dxf')).toBe(true);
  const text = await readBlob(blobs[0]!);
  expect(text).toContain('AC1015');
  expect(text).toContain('SECTION');
  downloads = [];
  const selects = element.querySelectorAll('select');
  await setSelect(selects[0] as HTMLSelectElement, 'l2');
  await click(button(element, 'homes.export.dxf'));
  expect(downloads.map((d) => d.name)).toEqual(['calisma-evi-birinci-kat-rolove-taslak.dxf']);
  done();
});

it('the ±0,00 choice is reported and defaults to the entrance (here the lowest) level', async () => {
  const onZero = vi.fn();
  const { element, done } = await dialog(home(), onZero);
  const zero = element.querySelectorAll('select')[1] as HTMLSelectElement;
  expect(zero.value).toBe('l1');
  await setSelect(zero, 'l2');
  expect(onZero).toHaveBeenCalledWith('l2');
  done();
});

it('persists the outer wall thickness (cm → m) through PATCH with baseUpdatedAt before downloading, ', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const { element, client, done } = await dialog(home());
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  await typeInto(element.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!, '25');
  await click(button(element, 'homes.export.dxf'));
  expect(state.update).toHaveBeenCalledWith('h1', { outerWallThickness: 0.25 }, '2026-11-14T10:00:00Z');
  expect(invalidate).toHaveBeenCalled();
  await vi.waitFor(() => expect(downloads).toHaveLength(2));
  done();
});

it('an unchanged thickness is not written again; clearing a stored one sends null', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const first = await dialog(home({ outerWallThickness: 0.3 }));
  expect(first.element.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!.value).toBe('30');
  await click(button(first.element, 'homes.export.dxf'));
  expect(state.update).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(button(first.element, 'homes.export.dxf').hasAttribute('disabled')).toBe(false));
  await typeInto(first.element.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!, '');
  await click(button(first.element, 'homes.export.dxf'));
  expect(state.update).toHaveBeenCalledWith('h1', { outerWallThickness: null }, '2026-11-14T10:00:00Z');
  await vi.waitFor(() => expect(downloads).toHaveLength(4)); // let the staggered downloads finish before the next test
  first.done();
});

it('an out-of-range thickness shows the error and neither writes nor downloads', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const { element, done } = await dialog(home());
  for (const bad of ['3', '101', 'abc']) {
    await typeInto(element.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!, bad);
    await click(button(element, 'homes.export.dxf'));
    expect(element.textContent).toContain('homes.export.outerWallInvalid');
  }
  expect(state.update).not.toHaveBeenCalled();
  expect(downloads).toHaveLength(0);
  done();
});

it('a 409 HOME_CHANGED on the thickness write downloads nothing and reloads the home', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  state.update = vi.fn().mockRejectedValue(new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'x' }));
  const { element, client, done } = await dialog(home());
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  await typeInto(element.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!, '20');
  await click(button(element, 'homes.export.dxf'));
  expect(element.textContent).toContain('homes.changed');
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
  expect(downloads).toHaveLength(0);
  done();
});

it('the area table groups rooms (indoor, open, circulation) with subtotals, the total and the net area label', async () => {
  const { element, done } = await mount(() => <AreaTableCard home={home()} zeroLevelId={null} />);
  const groups = [...element.querySelectorAll<HTMLElement>('tbody[data-group]')];
  expect(groups.map((g) => g.dataset.group)).toEqual(['INDOOR', 'OUTDOOR']);
  expect(groups[0]!.querySelectorAll('[data-testid="area-row"]')).toHaveLength(2);
  expect(groups[1]!.querySelectorAll('[data-testid="area-row"]')).toHaveLength(1);
  // 4 x 3 = 12,00 per room: indoor subtotal 24,00, open 12,00, the total counts the indoor rooms only.
  expect(groups[0]!.querySelector('[data-testid="area-subtotal"]')!.textContent).toContain('24,00');
  expect(groups[1]!.querySelector('[data-testid="area-subtotal"]')!.textContent).toContain('12,00');
  expect(element.querySelector('[data-testid="area-total"]')!.textContent).toContain('24,00');
  expect(element.querySelector('[data-testid="area-total"]')!.textContent).not.toContain('36,00');
  expect(element.textContent).toContain('taramadan net alan');
  expect(element.textContent).toContain(PLAN_EXPORT_NOTICE);
  done();
});

it('the CSV download needs the acknowledgement and is named <home>-alan-tablosu.csv (UTF-8 with BOM, ; separated)', async () => {
  const { element, done } = await mount(() => <AreaTableCard home={home()} zeroLevelId={null} />);
  const csv = button(element, 'homes.export.csv') as HTMLButtonElement;
  expect(csv.disabled).toBe(true);
  await click(ackBox(element));
  expect(csv.disabled).toBe(false);
  await click(csv);
  expect(downloads).toHaveLength(1);
  expect(downloads[0]!.name).toBe('calisma-evi-alan-tablosu.csv');
  expect(downloads[0]!.type).toBe('text/csv;charset=utf-8');
  const text = await readBlob(blobs[0]!);
  const bytes = await new Promise<number[]>((res) => { const r = new FileReader(); r.onload = () => res([...new Uint8Array(r.result as ArrayBuffer).slice(0, 3)]); r.readAsArrayBuffer(blobs[0]!); });
  expect(bytes).toEqual([0xef, 0xbb, 0xbf]);
  expect(text).toContain('Salon');
  expect(text).toContain(';');
  expect(text).toContain('12,00');
  done();
});

it('a failed (not 409) thickness save warns but still downloads every file', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  state.update = vi.fn().mockRejectedValue(new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'x' }));
  const { element, done } = await dialog(home());
  await typeInto(element.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!, '20');
  await click(button(element, 'homes.export.dxf'));
  await vi.waitFor(() => expect(downloads).toHaveLength(2));
  expect(element.textContent).toContain('homes.export.saveFailed');
  done();
});

it('schedules the revocation of every object URL about 10 s after the download', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const timeouts = vi.spyOn(globalThis, 'setTimeout');
  const { element, done } = await dialog(home());
  await click(button(element, 'homes.export.dxf'));
  await vi.waitFor(() => expect(downloads).toHaveLength(2));
  expect(timeouts.mock.calls.filter((c) => c[1] === 10_000).length).toBe(2);
  done();
});

const focusables = (root: Element) => [...root.querySelectorAll<HTMLElement>('button:not([disabled]), select, input, [href], [tabindex]:not([tabindex="-1"])')];
const key = (target: EventTarget, k: string, shift = false) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true, cancelable: true })); });

it('moves focus into the dialog on open and gives it back to the opener on close', async () => {
  const opener = document.createElement('button');
  document.body.appendChild(opener);
  opener.focus();
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  const client = new QueryClient();
  const render = (open: boolean) => act(async () => { root.render(<QueryClientProvider client={client}>{open && <PlanExportDialog home={home()} zeroLevelId={null} onZeroLevelChange={() => undefined} onClose={() => undefined} />}</QueryClientProvider>); });
  await render(true);
  const dlg = element.querySelector('[role="dialog"]')!;
  expect(dlg.contains(document.activeElement)).toBe(true);
  await render(false);
  expect(document.activeElement).toBe(opener);
  act(() => root.unmount());
  element.remove(); opener.remove();
});

it('traps Tab inside the dialog (both directions)', async () => {
  const { element, done } = await dialog(home());
  const dlg = element.querySelector('[role="dialog"]')!;
  const items = focusables(dlg);
  items[items.length - 1]!.focus();
  await key(document, 'Tab');
  expect(document.activeElement).toBe(items[0]);
  await key(document, 'Tab', true);
  expect(document.activeElement).toBe(items[items.length - 1]);
  (document.activeElement as HTMLElement).blur();
  await key(document, 'Tab');
  expect(dlg.contains(document.activeElement)).toBe(true);
  done();
});

it('closes on Escape pressed anywhere in the document, and stops listening after it closed', async () => {
  const onClose = vi.fn();
  const { done } = await mount(() => <PlanExportDialog home={home()} zeroLevelId={null} onZeroLevelChange={() => undefined} onClose={onClose} />);
  (document.activeElement as HTMLElement).blur();
  await key(document.body, 'Escape');
  expect(onClose).toHaveBeenCalledTimes(1);
  done();
  await key(document.body, 'Escape');
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('ticking the acknowledgement keeps focus on the (still mounted) checkbox', async () => {
  const { element, done } = await dialog(home());
  const box = ackBox(element)!;
  box.focus();
  await click(box);
  expect(ackBox(element)).toBe(box);
  expect(document.activeElement).toBe(box);
  done();
});

// PRO-V1-3: the same dialog opened from a home design with its furniture.
const furnitureItem = { spaceId: 'a', itemId: 'it-1', productId: 'p1', variantId: null, name: 'Kanepe', variantName: null, vendorName: 'Ahşap Atölye', x: 2, y: 0, z: 1.5, w: 2, d: 0.9, h: 0.8, r: 0.3 };

it('with furniture: loads it once per download, draws it on the I-FURN layers with the legend, and names the files "-mobilya"', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const load = vi.fn().mockResolvedValue({ items: [furnitureItem], unknownProducts: 0 });
  const { element, done } = await mount(() => <PlanExportDialog home={home()} zeroLevelId={null} onZeroLevelChange={vi.fn()} onClose={() => undefined} loadFurniture={load} />);
  expect(element.textContent).toContain('homeDesigns.furniturePlan.title');
  await click(button(element, 'homes.export.dxf'));
  await vi.waitFor(() => expect(downloads).toHaveLength(2));
  expect(load).toHaveBeenCalledTimes(1);
  expect(downloads.map((d) => d.name)).toEqual(['calisma-evi-zemin-kat-mobilya.dxf', 'calisma-evi-birinci-kat-mobilya.dxf']);
  const ground = await readBlob(blobs[0]!);
  expect(ground).toContain('I-FURN--E-');
  expect(ground).toContain('Kanepe');
  const upper = await readBlob(blobs[1]!);
  expect(upper).not.toContain('\nKanepe\n'); // the sofa stands on the ground floor only
  done();
});

it('with furniture: a failed load downloads nothing and shows the error', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const load = vi.fn().mockRejectedValue(new Error('boom'));
  const { element, done } = await mount(() => <PlanExportDialog home={home()} zeroLevelId={null} onZeroLevelChange={vi.fn()} onClose={() => undefined} loadFurniture={load} />);
  await click(button(element, 'homes.export.dxf'));
  await vi.waitFor(() => expect(element.querySelector('[role="alert"]')).not.toBeNull());
  expect(load).toHaveBeenCalledTimes(1);
  expect(downloads).toHaveLength(0);
  done();
});

const formatSelect = (el: Element) => [...el.querySelectorAll('select')].find((s) => s.querySelector('option[value="pdf"]'))!;
const selectWith = (el: Element, value: string) => [...el.querySelectorAll('select')].find((s) => s.querySelector(`option[value="${value}"]`))!;
type SheetText = { kind: string; text?: string };

it('PDF: one rölöve page per level at A3 1/50, the title block prefilled from the project, the profile and the home, then downloaded', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const { element, done } = await dialog(home({ project: { id: 'p1', name: 'Kadıköy dairesi' } } as Partial<HomeDetail>));
  expect(element.textContent).not.toContain('homes.export.paper');
  await setSelect(formatSelect(element), 'pdf');
  expect(element.textContent).toContain('homes.export.printHint');
  expect(selectWith(element, 'furniture')).toBeUndefined(); // no sheet choice without a design
  await vi.waitFor(() => {
    const values = [...element.querySelectorAll<HTMLInputElement>('input[maxlength="60"]')].map((i) => i.value);
    expect(values).toEqual(['Kadıköy dairesi', 'Ayşe Yılmaz', 'Atölye Ece', '0']);
  });
  const revision = [...element.querySelectorAll<HTMLInputElement>('input[maxlength="60"]')][3]!;
  await typeInto(revision, 'B');
  await click(button(element, 'homes.export.pdf'));
  await vi.waitFor(() => expect(downloads).toHaveLength(1));
  expect(downloads[0]).toMatchObject({ name: 'calisma-evi-rolove-pafta.pdf', type: 'application/pdf' });
  const [sheets, , meta] = (state.pdf as ReturnType<typeof vi.fn>).mock.calls[0]! as [{ width: number; height: number; items: SheetText[] }[], unknown, { title: string }];
  expect(sheets).toHaveLength(2);
  expect([sheets[0]!.width, sheets[0]!.height]).toEqual([420, 297]);
  const texts = sheets[0]!.items.flatMap((i) => (i.kind === 'text' ? [i.text] : []));
  expect(texts).toEqual(expect.arrayContaining(['Kadıköy dairesi', 'Ayşe Yılmaz', 'Atölye Ece', 'B', 'Rölöve planı – Zemin kat', '1/50', '1/2']));
  expect(meta.title).toBe('Çalışma Evi – Rölöve planı');
  done();
});

it('PDF: a level that does not fit the paper at the scale is refused with the sizes, nothing is written or downloaded', async () => {
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  const long = home();
  (long.spaces[0] as unknown as { room: { floorPolygon: [number, number][] } }).room.floorPolygon = [[0, 0], [30, 0], [30, 3], [0, 3]];
  const { element, done } = await dialog(long);
  await setSelect(formatSelect(element), 'pdf');
  await setSelect(selectWith(element, 'A4'), 'A4');
  await click(button(element, 'homes.export.pdf'));
  await vi.waitFor(() => expect(element.textContent).toContain('homes.export.doesNotFit'));
  expect(element.textContent).toContain('homes.export.fitTryBoth'); // A4 at 1/50: both a smaller scale and a larger paper are left
  expect(state.pdf).not.toHaveBeenCalled();
  expect(downloads).toHaveLength(0);
  // Another level clears the message about the old one.
  await setSelect(selectWith(element, 'all'), 'l2');
  expect(element.textContent).not.toContain('homes.export.doesNotFit');
  await setSelect(selectWith(element, 'all'), 'all');
  await click(button(element, 'homes.export.pdf'));
  await vi.waitFor(() => expect(element.textContent).toContain('homes.export.doesNotFit'));
  // A choice that changes the layout clears the message.
  // 1/20 is only for the unfolding of a wall (PRO-V2-13).
  expect([...selectWith(element, '100').options].map((o) => o.textContent)).toEqual(['1/50', '1/100']);
  await setSelect(selectWith(element, '100'), '100');
  expect(element.textContent).not.toContain('homes.export.doesNotFit');
  done();
});
