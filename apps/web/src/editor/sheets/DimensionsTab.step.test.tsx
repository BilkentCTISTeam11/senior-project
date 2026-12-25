// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { ApiError, api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { DimensionsTab } from './DimensionsTab';
import { moveStepPoint, type StepDraft } from './CeilingStepPicker';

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
const stepArea = {
  id: 'step1', x: 0, z: 0, width: 4, depth: 3, elevation: 0.15,
  polygon: [[0, 0], [4, 0], [0, 3]] as [number, number][], split,
};
const base: RoomView = {
  designCount: 1, id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 12, ceilingHeight: 2.7,
  updatedAt: '2026-11-02T00:00:00Z', document: {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  },
};
const withStep: RoomView = { ...base, document: { ...base.document, ceilingAreas: [stepArea] } };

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
const chooseSide = (index: number) => act(() => container.querySelectorAll<HTMLInputElement>('input[type="radio"]')[index]!.click());
const save = async () => { await click('editor.applyDimensions'); await flush(); };
const body = () => vi.mocked(api).mock.calls[0]![1]?.body as { ceilingAreas: typeof stepArea[]; ceilingHeight: number; name?: string };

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

describe('LV-5c-m2: diagonal ceiling step in the Ölçüler tab', () => {
  it('two taps, the lower side and the drop save a ceiling area with split and polygon', async () => {
    mount(base);
    await click('editor.ceilingArea.add');
    await click('editor.ceilingArea.modeStep');
    expect(container.textContent).toContain('editor.ceilingStep.tapHint');
    tapPlan(3.95, 0.04); // snaps to the corner (4, 0)
    tapPlan(0.03, 2.97); // snaps to the corner (0, 3)
    expect(container.querySelector('[data-testid="ceiling-step-cut"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid^="ceiling-step-side-"]')).toHaveLength(2);
    await click('editor.applyDimensions'); // no side yet: the button is disabled, nothing is sent
    expect(api).not.toHaveBeenCalled();
    await chooseSide(0);
    await save();
    expect(api).toHaveBeenCalledTimes(1);
    const [area] = body().ceilingAreas;
    expect(area!.split).toEqual(split);
    expect(area!.polygon).toHaveLength(3);
    expect(area!.elevation).toBeCloseTo(0.15);
  });

  it('lets the cm distance from the nearest corner move a point along its wall', async () => {
    mount(base);
    await click('editor.ceilingArea.add');
    await click('editor.ceilingArea.modeStep');
    tapPlan(4, 0);
    tapPlan(0, 3);
    // Point 1 is the start corner of wall 2 (4, 0 -> 4, 3): 50 cm from that corner is (4, 0.5).
    const fields = container.querySelectorAll<HTMLInputElement>('input[max="150"]');
    expect(fields).toHaveLength(2);
    setValue(fields[0]!, '50');
    await chooseSide(0);
    await save();
    expect(body().ceilingAreas[0]!.split.a).toEqual([4, 0.5]);
  });

  it('changing only the ceiling height or the name keeps the split', async () => {
    mount(withStep);
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
    setValue(inputs.find((i) => i.value === '270')!, '300');
    setValue(container.querySelector<HTMLInputElement>('input[maxlength="80"]')!, 'Yeni ad');
    await save();
    expect(body().ceilingHeight).toBe(3);
    expect(body().name).toBe('Yeni ad');
    expect(body().ceilingAreas).toHaveLength(1);
    expect(body().ceilingAreas[0]!.split).toEqual(split);
    expect(body().ceilingAreas[0]!.polygon).toHaveLength(3);
  });

  it('removing the step sends an empty ceilingAreas, not a rectangle', async () => {
    mount(withStep);
    await click('editor.ceilingArea.remove');
    await save();
    expect(body().ceilingAreas).toEqual([]);
  });

  it('maps a 400 CEILING_SPLIT_INVALID to "no longer fits" with move and remove options', async () => {
    mount(withStep);
    vi.mocked(api).mockRejectedValueOnce(new ApiError({
      statusCode: 400, code: 'CEILING_AREA_INVALID', message: 'invalid',
      details: [{ code: 'CEILING_SPLIT_INVALID', message: 'x', areaId: 'step1' }],
    }));
    await save();
    expect(container.textContent).toContain('editor.ceilingStep.errors.CEILING_SPLIT_INVALID');
    expect(button('editor.applyDimensions').getAttribute('aria-disabled')).toBe('true');
    await click('editor.ceilingStep.move');
    expect(container.textContent).toContain('editor.ceilingStep.tapHint');
    expect(container.textContent).not.toContain('editor.ceilingStep.errors.CEILING_SPLIT_INVALID');
  });

  it('remove from the error clears the step', async () => {
    mount(withStep);
    vi.mocked(api).mockRejectedValueOnce(new ApiError({
      statusCode: 400, code: 'CEILING_AREA_INVALID', message: 'invalid',
      details: [{ code: 'CEILING_SPLIT_INVALID', message: 'x' }],
    }));
    await save();
    await click('editor.ceilingStep.remove');
    vi.mocked(api).mockClear();
    await save();
    expect(body().ceilingAreas).toEqual([]);
  });

  it('maps taps through the screen matrix when the box shape differs from the viewBox (letterboxing)', async () => {
    mount(base);
    await click('editor.ceilingArea.add');
    await click('editor.ceilingArea.modeStep');
    const svg = container.querySelector<SVGSVGElement>('[data-testid="ceiling-step-plan"]')!;
    // 100 px per unit, drawn at (20, 10): the inverse maps a screen point to room metres (viewBox starts at -0.3, -0.3).
    svg.getScreenCTM = () => ({ inverse: () => ({ a: 0.01, b: 0, c: 0, d: 0.01, e: -0.5, f: -0.4 }) }) as unknown as DOMMatrix;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 999, height: 111, right: 999, bottom: 111, x: 0, y: 0, toJSON: () => ({}) });
    const tapAt = (x: number, z: number) => act(() => {
      svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: (x + 0.3) * 100 + 20, clientY: (z + 0.3) * 100 + 10 }));
    });
    tapAt(4, 0);
    tapAt(0, 3);
    await chooseSide(0);
    await save();
    expect(body().ceilingAreas[0]!.split).toEqual(split);
  });

  it('tells the user when the two points do not divide the room', async () => {
    mount(base);
    await click('editor.ceilingArea.add');
    await click('editor.ceilingArea.modeStep');
    tapPlan(1, 0);
    tapPlan(3, 0); // both on the same wall: the line runs along it
    expect(container.textContent).toContain('editor.ceilingStep.errors.NO_SPLIT');
    expect(container.textContent).not.toContain('editor.ceilingStep.errors.CEILING_SPLIT_INVALID');
    expect(button('editor.applyDimensions').getAttribute('aria-disabled')).toBe('true');
  });

  it('keeps the saved line exactly: a height change sends the same a and b', async () => {
    const odd = { a: [4, 0.123456] as [number, number], b: [0.0001, 2.9876] as [number, number], side: 1 as const };
    mount({ ...base, document: { ...base.document, ceilingAreas: [{ ...stepArea, split: odd }] } });
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
    setValue(inputs.find((i) => i.value === '270')!, '280');
    await save();
    expect(body().ceilingAreas[0]!.split).toEqual(odd);
  });

  it('shows a point as off-wall once a resize leaves it behind', async () => {
    const slanted = { a: [4, 0.5] as [number, number], b: [0, 2] as [number, number], side: 1 as const };
    mount({ ...base, document: { ...base.document, ceilingAreas: [{ ...stepArea, split: slanted }] } });
    const width = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].find((i) => i.value === '400')!;
    setValue(width, '600'); // the wall at x = 4 moves to x = 6: point 1 (4, 0.5) is no longer on a wall
    expect(container.textContent).toContain('editor.ceilingStep.pointOpen');
  });

  it('re-derives the dropped region when the rectangle is resized with a step active', async () => {
    const vertical = { a: [2, 0] as [number, number], b: [2, 3] as [number, number], side: -1 as const };
    mount({ ...base, document: { ...base.document, ceilingAreas: [{
      ...stepArea, x: 2, width: 2, polygon: [[2, 0], [4, 0], [4, 3], [2, 3]] as [number, number][], split: vertical }] } });
    const width = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].find((i) => i.value === '400')!;
    setValue(width, '600');
    await save();
    const sent = body().ceilingAreas[0]!;
    expect(sent.split).toEqual(vertical);
    expect(Math.max(...sent.polygon.map((p) => p[0]))).toBeCloseTo(6);
  });

  it('switching step -> area -> step never saves a stale split', async () => {
    mount(withStep);
    await click('editor.ceilingArea.modeArea');
    vi.mocked(api).mockResolvedValue({ ...base, document: { ...base.document, ceilingAreas: [{ id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.15 }] } });
    await save();
    expect(body().ceilingAreas[0]!.split).toBeUndefined();
    expect(body().ceilingAreas[0]!.polygon).toBeUndefined();
    vi.mocked(api).mockClear();
    await click('editor.ceilingArea.modeStep');
    expect(container.textContent).toContain('editor.ceilingStep.tapHint');
    expect(button('editor.applyDimensions').getAttribute('aria-disabled')).toBe('true');
  });

  it('a free outline the room no longer holds offers removal, which sends []', async () => {
    const free = { id: 'free', x: 0, z: 0, width: 4, depth: 3, elevation: 0.15, polygon: [[0, 0], [4, 0], [0, 3]] as [number, number][] };
    mount({ ...base, document: { ...base.document, ceilingAreas: [free] } });
    vi.mocked(api).mockRejectedValueOnce(new ApiError({
      statusCode: 400, code: 'CEILING_AREA_INVALID', message: 'invalid',
      details: [{ code: 'CEILING_POLYGON_INVALID', message: 'x' }],
    }));
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
    setValue(inputs.find((i) => i.value === '270')!, '300');
    await save();
    expect(container.textContent).toContain('editor.ceilingArea.outlineGone');
    vi.mocked(api).mockClear();
    await act(async () => { [...container.querySelectorAll('button')].filter((b) => b.textContent === 'editor.ceilingArea.remove').at(-1)!.click(); });
    await save();
    expect(body().ceilingAreas).toEqual([]);
  });

  it('flips the side with the direction of the line so the same piece stays selected', () => {
    const draft: StepDraft = { id: 'x', a: { p: [1, 1] }, b: { p: [3, 1] }, side: 1, elevation: '15' };
    expect(moveStepPoint(draft, 'a', { p: [4, 1] }).side).toBe(-1);
    expect(moveStepPoint(draft, 'a', { p: [0.5, 1] }).side).toBe(1);
    expect(moveStepPoint({ ...draft, side: -1 }, 'b', { p: [0, 1] }).side).toBe(1);
  });

  it('offers a keyboard path: pick a wall and a distance to place a point', async () => {
    mount(base);
    await click('editor.ceilingArea.add');
    await click('editor.ceilingArea.modeStep');
    const place = (wall: string, distance: string) => {
      const select = container.querySelector<HTMLSelectElement>('select')!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, wall);
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const distanceInput = [...container.querySelectorAll<HTMLInputElement>('fieldset input[type="number"]')][0]!;
      setValue(distanceInput, distance);
      return click('editor.ceilingStep.place');
    };
    await place('1', '0'); // wall 2 starts at (4, 0)
    await place('3', '0'); // wall 4 starts at (0, 3)
    await chooseSide(0);
    await save();
    expect(body().ceilingAreas[0]!.split).toEqual(split);
  });
});
