// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveSplitRegion } from '@keyif/scene-engine';
import type { RaisedArea } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { ApiError, api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { DimensionsTab } from './DimensionsTab';

vi.mock('../../api/client', async (original) => ({
  ...await original<typeof ApiClient>(), api: vi.fn(),
}));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const floorPolygon: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const split = { a: [4, 0] as [number, number], b: [0, 3] as [number, number], side: 1 as const };
const region = deriveSplitRegion(floorPolygon, split);
if (!region.ok) throw new Error('fixture line must cut the room');
const sideArea: RaisedArea = {
  id: 'side1', x: 0, z: 0, width: 4, depth: 3, elevation: 0.15, polygon: region.polygon, split,
};
const rectArea: RaisedArea = { id: 'rect1', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 };
const door = { id: 'door1', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' as const };
const base: RoomView = {
  designCount: 1, id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 12, ceilingHeight: 2.7,
  updatedAt: '2026-11-02T00:00:00Z', document: {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  },
};
const withSide: RoomView = { ...base, document: { ...base.document, raisedAreas: [sideArea] } };
const withRect: RoomView = { ...base, document: { ...base.document, raisedAreas: [rectArea] } };
const withDoor: RoomView = { ...withSide, document: { ...withSide.document, openings: [door] } };

let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text)!;
const click = (text: string) => act(() => button(text).click());
const setValue = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const chooseSide = (index: number) => act(() => container.querySelectorAll<HTMLInputElement>('[data-testid="ceiling-step-picker"] input[type="radio"]')[index]!.click());
const chooseMode = (mode: 'rect' | 'side') => act(() => container.querySelector<HTMLInputElement>(`[data-testid="raised-mode-${mode}"]`)!.click());
const save = async () => { await click('editor.applyDimensions'); await flush(); };
type Body = { raisedAreas: (RaisedArea & { split: unknown })[]; ceilingHeight: number; name?: string; openings?: { id: string; sillHeight: number; height: number }[] };
const body = () => vi.mocked(api).mock.calls[0]![1]?.body as Body;
const input = (value: string) => [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].find((i) => i.value === value)!;

function mount(room: RoomView) {
  vi.mocked(api).mockReset().mockResolvedValue(room);
  useEditorStore.setState({ roomId: room.id, room: room.document, dirty: false });
  qc = new QueryClient();
  qc.setQueryData(['room', room.id], room);
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>);
  });
}
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  document.body.innerHTML = '';
});

/** The plan is 4.6 x 3.6 view units (0.3 m padding); 100 px per unit. */
const tapPlan = (x: number, z: number) => act(() => {
  const svg = container.querySelector<SVGSVGElement>('[data-testid="ceiling-step-plan"]')!;
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 460, height: 360, right: 460, bottom: 360, x: 0, y: 0, toJSON: () => ({}) });
  svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: (x + 0.3) * 100, clientY: (z + 0.3) * 100 }));
});

describe('LV-4m-3: raised side in the Ölçüler tab', () => {
  it('two taps, the high side and the height save a raised area with split, polygon and rectangle', async () => {
    mount(base);
    await click('editor.raisedArea.add');
    await chooseMode('side');
    expect(container.textContent).toContain('editor.raisedSide.tapHint');
    tapPlan(3.95, 0.04);
    tapPlan(0.03, 2.97);
    expect(container.textContent).toContain('editor.raisedSide.pickSide');
    await chooseSide(0);
    setValue(input('15'), '20');
    await save();
    expect(api).toHaveBeenCalledTimes(1);
    const [area] = body().raisedAreas;
    expect(area!.split).toEqual(split);
    expect(area!.polygon).toEqual(region.ok ? region.polygon : []);
    expect(area).toMatchObject({ x: 0, z: 0, width: 4, depth: 3 });
    expect(area!.elevation).toBeCloseTo(0.2);
  });

  it('opens a stored side in side mode with the line kept, and a name or ceiling change leaves it out of the request', async () => {
    mount(withSide);
    expect(container.querySelector('[data-testid="ceiling-step-picker"]')).not.toBeNull();
    expect(container.querySelector<HTMLInputElement>('[data-testid="raised-mode-side"]')!.checked).toBe(true);
    expect(container.querySelector('[data-testid="ceiling-step-cut"]')).not.toBeNull();
    setValue(input('270'), '300');
    setValue(container.querySelector<HTMLInputElement>('input[maxlength="80"]')!, 'Yeni ad');
    await save();
    expect(body().ceilingHeight).toBe(3);
    expect(body().name).toBe('Yeni ad');
    expect(body()).not.toHaveProperty('raisedAreas'); // PRO-V2-14: unchanged, so not sent; the server keeps it
  });

  it('a wall resize that the line no longer fits shows the gone alert with move/remove and blocks the save', async () => {
    mount(withSide);
    setValue(input('400'), '200');
    await flush();
    expect(container.textContent).toContain('editor.raisedSide.gone');
    expect(button('editor.raisedSide.move')).toBeDefined();
    expect(button('editor.raisedSide.remove')).toBeDefined();
    await save();
    expect(api).not.toHaveBeenCalled();
    await click('editor.raisedSide.remove');
    await save();
    expect(body().raisedAreas).toEqual([]);
  });

  it('rect mode sends split: null so a former side becomes a rectangle', async () => {
    mount(withSide);
    await chooseMode('rect');
    await save();
    expect(body().raisedAreas).toHaveLength(1);
    expect(body().raisedAreas[0]!.split).toBeNull();
    expect(body().raisedAreas[0]!.polygon).toBeUndefined();
    expect(body().raisedAreas[0]!.elevation).toBeCloseTo(0.15);
  });

  it('switching from a stored rectangle to a raised side shows the replacement notice', async () => {
    mount(withRect);
    expect(container.textContent).not.toContain('editor.raisedSide.replacesRect');
    await chooseMode('side');
    expect(container.textContent).toContain('editor.raisedSide.replacesRect');
  });

  it('shows the server codes as texts, and the split code as the gone alert', async () => {
    mount(withSide);
    vi.mocked(api).mockRejectedValueOnce(new ApiError({
      statusCode: 400, code: 'RAISED_AREA_INVALID', message: 'raw server text',
      details: [{ code: 'RAISED_POLYGON_INVALID', message: 'raw server text', areaId: 'side1' }],
    }));
    setValue(input('270'), '300');
    await save();
    expect(container.textContent).toContain('editor.raisedArea.errors.RAISED_POLYGON_INVALID');
    expect(container.textContent).not.toContain('raw server text');
    mount(withSide);
    vi.mocked(api).mockRejectedValueOnce(new ApiError({
      statusCode: 400, code: 'RAISED_AREA_INVALID', message: 'raw server text',
      details: [{ code: 'RAISED_SPLIT_INVALID', message: 'raw server text', areaId: 'side1' }],
    }));
    setValue(input('270'), '300');
    await save();
    expect(container.textContent).toContain('editor.raisedSide.gone');
    expect(container.textContent).not.toContain('raw server text');
  });

  it('notes a door that starts below the raised floor and the action puts it on the floor in the same save', async () => {
    mount(withDoor);
    expect(container.querySelector('[data-testid="raised-doors-note"]')).not.toBeNull();
    expect(container.textContent).toContain('editor.raisedSide.doorsNote');
    await click('editor.raisedSide.doorsAction');
    expect(container.textContent).toContain('editor.raisedSide.doorsPending');
    await save();
    const [sent] = body().openings!;
    expect(sent).toMatchObject({ id: 'door1', height: 2.1 });
    expect(sent!.sillHeight).toBeCloseTo(0.15);
    expect(body()).not.toHaveProperty('raisedAreas'); // the side itself was not changed
  });

  it('shows no door note without a door on the raised side', async () => {
    mount(withSide);
    expect(container.querySelector('[data-testid="raised-doors-note"]')).toBeNull();
  });

  it('a NEW line that does not cut the room shows the plain error text, blocks the save, and is no gone alert', async () => {
    mount(base);
    await click('editor.raisedArea.add');
    await chooseMode('side');
    tapPlan(2, 0);
    tapPlan(2.05, 0);
    expect(container.textContent).toContain('editor.raisedArea.errors.RAISED_SPLIT_INVALID');
    expect(container.textContent).not.toContain('editor.raisedSide.gone');
    await save();
    expect(api).not.toHaveBeenCalled();
  });

  it('a saved line that no longer fits is announced once: the gone alert, not also a field error', async () => {
    mount(withSide);
    setValue(input('400'), '200');
    await flush();
    await save();
    expect(container.textContent).not.toContain('editor.raisedArea.errors.RAISED_SPLIT_INVALID');
    expect(container.textContent!.split('editor.raisedSide.gone').length - 1).toBe(1);
  });

  it('puts focus in the picker after every Move (a stale resize, then a server split error)', async () => {
    mount(withSide);
    setValue(input('400'), '200');
    await flush();
    await click('editor.raisedSide.move');
    const picker = () => container.querySelector<HTMLElement>('[data-testid="ceiling-step-picker"]')!;
    expect(picker().contains(document.activeElement)).toBe(true);
    // Back to a fitting room with a drawn line, then the server says the line is invalid: Move again.
    setValue(input('200'), '400');
    tapPlan(3.95, 0.04);
    tapPlan(0.03, 2.97);
    await chooseSide(0);
    vi.mocked(api).mockRejectedValueOnce(new ApiError({
      statusCode: 400, code: 'RAISED_AREA_INVALID', message: 'x', details: [{ code: 'RAISED_SPLIT_INVALID', message: 'x' }],
    }));
    await save();
    expect(container.textContent).toContain('editor.raisedSide.gone');
    act(() => button('editor.applyDimensions').focus());
    expect(picker().contains(document.activeElement)).toBe(false);
    await click('editor.raisedSide.move');
    expect(picker().contains(document.activeElement)).toBe(true);
  });

  it('a rename-only edit sends neither the stored side nor the stored rectangle (float noise and an odd height are no change)', async () => {
    const noisy: RaisedArea = {
      ...sideArea, elevation: 0.155, polygon: sideArea.polygon!.map(([x, z]) => [x + 1e-6, z - 1e-6] as [number, number]),
    };
    mount({ ...base, document: { ...base.document, raisedAreas: [noisy] } });
    setValue(container.querySelector<HTMLInputElement>('input[maxlength="80"]')!, 'Yeni ad');
    await save();
    expect(body()).not.toHaveProperty('raisedAreas');
    act(() => root.unmount());
    const rect: RaisedArea = { id: 'rect1', x: 0.123, z: 0.2, width: 1.004, depth: 1, elevation: 0.155 };
    mount({ ...base, document: { ...base.document, raisedAreas: [rect] } });
    setValue(container.querySelector<HTMLInputElement>('input[maxlength="80"]')!, 'Yeni ad 2');
    await save();
    expect(body()).not.toHaveProperty('raisedAreas');
  });

  it('keeps the previous rectangle when switching rect, side, rect in one session', async () => {
    mount(base);
    await click('editor.raisedArea.add');
    setValue(input('15'), '25');
    await chooseMode('side');
    await chooseMode('rect');
    expect(input('25')).toBeDefined();
  });

  it('lifts the openings in the same save as a rectangle resize', async () => {
    const wallDoor = { ...door, id: 'door2', wallIndex: 1, offset: 2 };
    mount({ ...withDoor, document: { ...withDoor.document, openings: [door, wallDoor] } });
    setValue(input('400'), '500');
    await click('editor.raisedSide.doorsAction');
    await save();
    const sent = body().openings!;
    expect(sent.map((o) => o.id).sort()).toEqual(['door1', 'door2']);
    expect(sent.find((o) => o.id === 'door1')!.sillHeight).toBeCloseTo(0.15);
    expect(body().raisedAreas[0]!.split).toEqual(split);
  });

  it('cancelling the lift, or a 409 reload, drops the pending lift', async () => {
    mount(withDoor);
    await click('editor.raisedSide.doorsAction');
    await click('editor.raisedSide.doorsCancel');
    expect(container.textContent).not.toContain('editor.raisedSide.doorsPending');
    await click('editor.raisedSide.doorsAction');
    const fresh = { ...withDoor, updatedAt: 'new' };
    vi.mocked(api).mockReset()
      .mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' }))
      .mockResolvedValue(fresh);
    await save();
    expect(container.textContent).not.toContain('editor.raisedSide.doorsPending');
    expect(container.querySelector('[data-testid="ceiling-step-picker"]')).not.toBeNull();
    setValue(input('270'), '300');
    await save();
    const last = vi.mocked(api).mock.calls.at(-1)![1]?.body as Body;
    expect(last.ceilingHeight).toBe(3);
    expect(last.openings).toBeUndefined();
    expect(last).not.toHaveProperty('raisedAreas');
  });

  it('has the same raisedSide keys in tr and en (plural forms aside) and the new error texts', () => {
    const keys = (o: Record<string, unknown>) => Object.keys(o).map((k) => k.replace(/_(one|other)$/, '')).sort();
    const trSide = tr.editor.raisedSide as Record<string, unknown>;
    const enSide = en.editor.raisedSide as Record<string, unknown>;
    expect([...new Set(keys(trSide))]).toEqual([...new Set(keys(enSide))]);
    expect(Object.keys(trSide).sort()).toEqual(Object.keys(enSide).sort());
    for (const code of ['RAISED_SPLIT_INVALID', 'RAISED_POLYGON_INVALID']) {
      expect((tr.editor.raisedArea.errors as Record<string, string>)[code]).toBeTruthy();
      expect((en.editor.raisedArea.errors as Record<string, string>)[code]).toBeTruthy();
    }
  });
});
