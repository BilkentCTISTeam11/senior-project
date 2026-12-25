// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DxfParser from 'dxf-parser';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CeilingPlanRooms, DollhouseInput, PlanFurnitureInput, PlanSheet } from '@keyif/scene-engine';
import fixture from '../../../../packages/scene-engine/src/__fixtures__/ceilingHome.json';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import type { HomeDetail } from './homes.api';
import { homeKey } from './homes.api';
import { PlanExportDialog } from './PlanExportDialog';
import { ceilingPlanEnabled, PLAN_ACK_KEY, resetPlanExportAck } from './planExport';

/** PRO-V2-11 §7: the ceiling plan in the export dialog, with the engine's test home. */
const state = vi.hoisted(() => ({ pdf: undefined as unknown }));
vi.mock('./planPdf', () => ({
  loadPlanFont: async () => new Uint8Array([1]),
  planSheetsToPdf: (...args: unknown[]) => (state.pdf as (...a: unknown[]) => unknown)(...args),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o && 'room' in o ? `${key}:${String(o.room)}` : key), i18n: {} }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const answer = fixture as unknown as { input: DollhouseInput; rooms: CeilingPlanRooms };
const home = { id: 'h1', name: 'Örnek Ev', customName: 'Örnek Ev', updatedAt: '2026-12-25T10:00:00Z', createdAt: '2026-12-01T10:00:00Z', outerWallThickness: null, northAngle: null, ...answer.input } as unknown as HomeDetail;

let downloads: string[] = [];
let blobs: Blob[] = [];
beforeEach(() => {
  downloads = []; blobs = [];
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  state.pdf = vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return `blob:${blobs.length - 1}`; });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function open(props: { loadCeiling?: () => Promise<CeilingPlanRooms>; loadFurniture?: () => Promise<PlanFurnitureInput> }) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element), client = new QueryClient();
  await act(async () => { root.render(<QueryClientProvider client={client}><PlanExportDialog home={home} zeroLevelId={null} onZeroLevelChange={vi.fn()} onClose={() => undefined} {...props} /></QueryClientProvider>); });
  return { element, client, done: () => { act(() => root.unmount()); element.remove(); } };
}
const kindSelect = (el: Element) => [...el.querySelectorAll('select')].find((s) => s.querySelector('option[value="survey"], option[value="ceiling"]'));
const pick = async (el: Element, value: string) => {
  const select = [...el.querySelectorAll('select')].find((s) => s.querySelector(`option[value="${value}"]`))!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};
const download = async (el: Element, format: 'dxf' | 'pdf') => {
  const button = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(`homes.export.${format}`))!;
  await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
};
const readBlob = (b: Blob) => new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(b); });
const options = (s: HTMLSelectElement | undefined) => [...(s?.options ?? [])].map((o) => [o.value, o.textContent]);
const title = (el: Element) => el.querySelector('#plan-export-title')?.textContent;
const hint = (el: Element) => el.querySelector('#plan-export-hint')?.textContent ?? null;
const alert = (el: Element) => el.querySelector('[role="alert"]')?.textContent ?? null;

describe('the ceiling plan in the export dialog', () => {
  it('the flag is on with "1" only', () => {
    expect([undefined, '', '0', 'true', '1'].map((v) => ceilingPlanEnabled(v))).toEqual([false, false, false, false, true]);
  });

  it('without it the dialog is today’s: no choice of a sheet on the home page, and in a design only for the PDF', async () => {
    const survey = await open({});
    expect(kindSelect(survey.element)).toBeUndefined();
    await pick(survey.element, 'pdf');
    expect(kindSelect(survey.element)).toBeUndefined();
    survey.done();
    const design = await open({ loadFurniture: vi.fn() });
    expect(kindSelect(design.element)).toBeUndefined();
    await pick(design.element, 'pdf');
    expect(options(kindSelect(design.element))).toEqual([['furniture', 'homes.export.sheetFurniture'], ['survey', 'homes.export.sheetSurvey']]);
    design.done();
  });

  it('with it the sheet is chosen for both formats, and the default stays', async () => {
    const survey = await open({ loadCeiling: vi.fn() });
    expect(options(kindSelect(survey.element))).toEqual([['survey', 'homes.export.sheetSurvey'], ['ceiling', 'homes.export.sheetCeiling']]);
    expect(kindSelect(survey.element)!.value).toBe('survey');
    expect(survey.element.textContent).not.toContain('homes.export.ceilingHint');
    survey.done();
    const design = await open({ loadCeiling: vi.fn(), loadFurniture: vi.fn() });
    expect(options(kindSelect(design.element)).map(([v]) => v)).toEqual(['furniture', 'survey', 'ceiling']);
    expect(kindSelect(design.element)!.value).toBe('furniture');
    design.done();
  });

  it('the title and the hint follow the chosen sheet, on the home page and in a design', async () => {
    const survey = await open({ loadCeiling: vi.fn() });
    expect([title(survey.element), hint(survey.element)]).toEqual(['homes.export.title', null]);
    await pick(survey.element, 'ceiling');
    expect([title(survey.element), hint(survey.element)]).toEqual(['homes.export.ceilingTitle', 'homes.export.ceilingHint']);
    expect(kindSelect(survey.element)!.getAttribute('aria-describedby')).toBe('plan-export-hint');
    survey.done();
    const design = await open({ loadCeiling: vi.fn(), loadFurniture: vi.fn() });
    const furniture = ['homeDesigns.furniturePlan.title', 'homeDesigns.furniturePlan.hint'];
    expect([title(design.element), hint(design.element)]).toEqual(furniture);
    await pick(design.element, 'ceiling');
    expect([title(design.element), hint(design.element)]).toEqual(['homes.export.ceilingTitle', 'homes.export.ceilingHint']);
    expect(design.element.textContent).not.toContain('homeDesigns.furniturePlan');
    await pick(design.element, 'survey');
    expect([title(design.element), hint(design.element)]).toEqual(['homes.export.title', null]);
    await pick(design.element, 'furniture');
    expect([title(design.element), hint(design.element)]).toEqual(furniture);
    design.done();
  });

  it('without the ceiling plan the title of a design stays as it was, whatever sheet its PDF is', async () => {
    const { element, done } = await open({ loadFurniture: vi.fn() });
    await pick(element, 'pdf');
    await pick(element, 'survey');
    expect(title(element)).toBe('homeDesigns.furniturePlan.title');
    done();
  });

  it('the survey does not ask for the rooms, and the ceiling does not ask for the furniture', async () => {
    const loadCeiling = vi.fn().mockResolvedValue(answer.rooms), loadFurniture = vi.fn();
    const survey = await open({ loadCeiling });
    await download(survey.element, 'dxf');
    await vi.waitFor(() => expect(downloads).toEqual(['ornek-ev-zemin-rolove-taslak.dxf', 'ornek-ev-birinci-kat-rolove-taslak.dxf']));
    expect(loadCeiling).not.toHaveBeenCalled();
    survey.done();
    downloads = [];
    const design = await open({ loadCeiling, loadFurniture });
    await pick(design.element, 'ceiling');
    await download(design.element, 'dxf');
    await vi.waitFor(() => expect(downloads).toHaveLength(2));
    expect(loadFurniture).not.toHaveBeenCalled();
    expect(loadCeiling).toHaveBeenCalledTimes(1);
    design.done();
  });

  it('DXF: a file for each level that reads back with its layers, line types, texts and symbols', async () => {
    const { element, done } = await open({ loadCeiling: async () => answer.rooms });
    await pick(element, 'ceiling');
    await download(element, 'dxf');
    await vi.waitFor(() => expect(downloads).toEqual(['ornek-ev-zemin-tavan.dxf', 'ornek-ev-birinci-kat-tavan.dxf']));
    interface Read { type: string; layer: string; lineType?: string; text?: string; name?: string; vertices?: { x: number; y: number }[]; startPoint?: { x: number; y: number }; endPoint?: { x: number; y: number }; position?: { x: number; y: number } }
    const dxf = new DxfParser().parseSync(await readBlob(blobs[0]!))!;
    const entities = dxf.entities as unknown as Read[], tables = dxf.tables as unknown as { layer: { layers: object }; lineType: { lineTypes: object } };
    expect(Object.keys(tables.layer.layers)).toEqual(expect.arrayContaining(['A-CLNG--E-', 'A-CLNG--T-', 'E-LITELDE-', 'E-LITE--E-']));
    expect(Object.keys(tables.lineType.lineTypes)).toContain('DASHDOT');
    const plain = (t: string) => t.replace(/\\U\+([0-9A-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    const texts = entities.filter((e) => e.type === 'TEXT').map((e) => plain(e.text!));
    for (const t of ['Çalışma', 'Banyo', 'h=2,30–2,60', 'h=2,58', 'TAVAN LEJANDI', 'MERDİVEN BOŞLUĞU', 'Örnek Ev - Zemin - Tavan planı']) expect(texts).toContain(t);
    const symbols = entities.filter((e) => e.type === 'INSERT' && e.name!.startsWith('TAVAN'));
    expect(symbols.filter((s) => s.name === 'TAVAN_SPOT')).toHaveLength(3);
    expect(entities.filter((e) => e.lineType === 'DASHDOT')).toHaveLength(5);
    // Çalışma's corner is 7.30 m down the page: its area, spot and slot at coordinates written by hand, y up.
    const close = (p: { x: number; y: number }, x: number, y: number) => Math.abs(p.x - x) < 0.01 && Math.abs(p.y - y) < 0.01;
    const has = (corners: [number, number][], layer: string) => entities.some((e) => e.layer === layer && e.vertices?.length === corners.length && corners.every(([x, y]) => e.vertices!.some((v) => close(v, x, y))));
    expect(has([[3100, -7700], [4300, -7700], [4300, -8600], [3100, -8600]], 'A-CLNG--E-')).toBe(true);
    expect(has([[1500, -9900], [1500, -11300]], 'E-LITELDE-')).toBe(true);
    expect(symbols.some((s) => close(s.position!, 600, -10900))).toBe(true);
    done();
  });

  it('PDF: a page for each level, named as a ceiling plan', async () => {
    const { element, done } = await open({ loadCeiling: async () => answer.rooms });
    await pick(element, 'ceiling');
    await pick(element, 'pdf');
    await download(element, 'pdf');
    await vi.waitFor(() => expect(downloads).toEqual(['ornek-ev-tavan-pafta.pdf']));
    const [sheets, , info] = (state.pdf as ReturnType<typeof vi.fn>).mock.calls[0] as [PlanSheet[], unknown, { title: string }];
    expect(info.title).toBe('Örnek Ev – Tavan planı');
    expect(sheets.map((s) => s.items.flatMap((i) => (i.kind === 'text' && i.text.startsWith('Tavan planı –') ? [i.text] : [])))).toEqual([['Tavan planı – Zemin'], ['Tavan planı – Birinci kat']]);
    done();
  });

  it.each<[string, () => Promise<CeilingPlanRooms>, string]>([
    ['the read fails', () => Promise.reject(new Error('boom')), 'homes.export.ceilingLoadFailed'],
    ['the answer has another format', async () => ({ ...answer.rooms, format: 'home-plan-rooms@2' }), 'homes.export.ceilingLoadFailed'],
    ['a room could not be read', async () => ({ ...answer.rooms, rooms: answer.rooms.rooms.map((r) => (r.spaceId === 'mutfak' ? { ...r, invalid: 'SCENE', scene: null } : r)) }), 'homes.export.ceilingRoomInvalid:Mutfak'],
  ])('%s: nothing is downloaded, and the dialog says why', async (_name, loadCeiling, text) => {
    const { element, done } = await open({ loadCeiling });
    await pick(element, 'ceiling');
    for (const format of ['dxf', 'pdf'] as const) {
      await pick(element, format);
      await download(element, format);
      await vi.waitFor(() => expect(alert(element)).toBe(text));
    }
    expect(downloads).toEqual([]);
    done();
  });

  it.each<[string, (rooms: CeilingPlanRooms['rooms']) => CeilingPlanRooms['rooms']]>([
    ['an outline is not the home’s', (all) => all.map((r) => (r.spaceId === 'hol' ? { ...r, document: { ...r.document!, floorPolygon: [[0, 0], [5, 0], [5, 2.4], [0, 2.4]] } } : r))],
    ['a placed room is missing', (all) => all.filter((r) => r.spaceId !== 'hol')],
    ['there is a room more', (all) => [...all, { ...all[0]!, spaceId: 'new' }]],
  ])('%s: the home changed, and it is loaded again', async (_name, change) => {
    const { element, client, done } = await open({ loadCeiling: async () => ({ ...answer.rooms, rooms: change(answer.rooms.rooms) }) });
    const refresh = vi.spyOn(client, 'invalidateQueries');
    await pick(element, 'ceiling');
    await download(element, 'dxf');
    await vi.waitFor(() => expect(alert(element)).toBe('homes.changed'));
    expect(refresh).toHaveBeenCalledWith({ queryKey: homeKey('h1') });
    expect(downloads).toEqual([]);
    done();
  });

  it('the button shows that it is busy before the drawing starts, which holds the page', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
    const { element, done } = await open({ loadCeiling: async () => answer.rooms });
    const button = () => [...element.querySelectorAll('button')].find((b) => b.textContent?.includes('homes.export.dxf'))!;
    await pick(element, 'ceiling');
    await download(element, 'dxf');
    // The rooms are there; the work waits for a frame with the busy button.
    expect(frames).toHaveLength(1);
    expect(button().disabled).toBe(true);
    expect(button().querySelector('.animate-spin')).not.toBeNull();
    expect(downloads).toEqual([]);
    await act(async () => { frames[0]!(0); });
    await vi.waitFor(() => expect(downloads).toHaveLength(2));
    await vi.waitFor(() => expect(button().disabled).toBe(false));
    done();
  });

  it('a tab in the background gets no frames, and the file is made all the same', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const { element, done } = await open({ loadCeiling: async () => answer.rooms });
    await pick(element, 'ceiling');
    await download(element, 'dxf');
    await vi.waitFor(() => expect(downloads).toHaveLength(2));
    done();
  });

  it('its texts are in both languages', () => {
    for (const locale of [tr, en]) {
      const own = (locale as unknown as { homes: { export: Record<string, string> } }).homes.export;
      for (const key of ['sheetCeiling', 'ceilingTitle', 'ceilingHint', 'ceilingLoadFailed', 'ceilingRoomInvalid', 'ceilingDrawFailed']) expect(own[key], key).toBeTruthy();
      expect(own.ceilingRoomInvalid).toContain('{{room}}');
      expect(own.ceilingDrawFailed).toContain('{{room}}');
    }
  });
});
