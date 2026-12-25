// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CeilingArea, RaisedArea } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useAreaHighlight } from '../areaHighlight.store';
import { useEditorStore } from '../editor.store';
import { DimensionsTab } from './DimensionsTab';

vi.mock('../../api/client', async (original) => ({ ...await original<typeof ApiClient>(), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.cm !== undefined || o?.count !== undefined || o?.levels !== undefined ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const floorPolygon: [number, number][] = [[0, 0], [10, 0], [10, 8], [0, 8]];
const doc = (raisedAreas: RaisedArea[] = [], ceilingAreas: CeilingArea[] = []): RoomView => ({
  designCount: 1, id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 80, ceilingHeight: 2.7, updatedAt: '2026-11-14T00:00:00Z',
  document: { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas, ceilingAreas },
});
const ring: RaisedArea = { id: 'ring', x: 1, z: 1, width: 3, depth: 2, elevation: 0.3, polygon: [[1, 1], [4, 1], [4, 3], [1, 3]], holes: [[[2, 1.5], [3, 1.5], [3, 2.5], [2, 2.5]]] };
const grid = <T extends RaisedArea>(n: number, size: number, step: number, elevation: number): T[] =>
  Array.from({ length: n }, (_, i) => ({ id: `a${i}`, x: (i % 10) * step, z: Math.floor(i / 10) * step, width: size, depth: size, elevation: elevation + (i % 2) * 0.05 }) as T);

let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
const flush = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const click = (el: Element) => act(() => (el as HTMLElement).click());
const setValue = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
/** Makes the 10 m room wider. An unchanged room sends nothing (PRO-V2-14); with a new outline the areas go out, as stored. */
const widen = () => setValue([...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].find((i) => i.value === '1000')!, '1010');
const save = async () => { await flush(200); await click(q('room-save')!); await flush(); };
const body = () => vi.mocked(api).mock.calls[0]![1]?.body as Record<string, unknown> & { raisedAreas: Record<string, unknown>[]; ceilingAreas: Record<string, unknown>[] };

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
beforeEach(() => { vi.stubEnv('VITE_AREA_LISTS', '1'); useAreaHighlight.getState().clear(); });
afterEach(() => { act(() => root.unmount()); qc.clear(); document.body.innerHTML = ''; vi.unstubAllEnvs(); });

describe('LV-8a step 3: the support gate', () => {
  it('gate off: the single-area editor, no list buttons, and no `shapes` in the payload', async () => {
    vi.stubEnv('VITE_AREA_LISTS', '');
    mount(doc([{ id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 }]));
    expect(q('area-add-buttons')).toBeNull();
    expect(q('area-list-raised')).toBeNull();
    expect(container.querySelector('[data-testid="raised-mode-rect"]')).not.toBeNull();
    await widen();
    await save();
    expect(body()).not.toHaveProperty('shapes');
    expect(body().raisedAreas).toHaveLength(1);
  });

  it('gate on: list sections and add buttons; an empty room saves a rectangle with shapes 2 and baseUpdatedAt', async () => {
    mount(doc());
    expect(qa('area-add-buttons')).toHaveLength(2);
    await click(q('area-list-raised')!.querySelector('[data-testid="area-add-rect"]')!);
    expect(qa('area-row')).toHaveLength(1);
    await save();
    expect(body().shapes).toBe(2);
    expect(body().baseUpdatedAt).toBe('2026-11-14T00:00:00Z');
    expect(body().raisedAreas[0]).toMatchObject({ split: null, elevation: 0.15 });
    expect(body().ceilingAreas).toEqual([]);
  });
});

describe('LV-8a step 3: the lists', () => {
  it('renders 32 raised and 64 ceiling rows in scrolling lists', () => {
    mount(doc(grid(32, 0.5, 0.6, 0.1), grid<RaisedArea>(64, 0.3, 0.35, 0.1) as CeilingArea[]));
    expect(q('area-list-raised')!.querySelectorAll('[data-testid="area-row"]')).toHaveLength(32);
    expect(q('area-list-ceiling')!.querySelectorAll('[data-testid="area-row"]')).toHaveLength(64);
    const list = q('area-list-ceiling')!.querySelector<HTMLElement>('[data-testid="area-list-rows"]')!;
    expect(list.className).toContain('overflow-y-auto');
    expect(list.style.touchAction).toBe('pan-y');
    expect(q('area-list-raised')!.querySelector<HTMLButtonElement>('[data-testid="area-add-rect"]')!.disabled).toBe(true);
  });

  it('a row tap writes the highlight store; a ring row is height + delete only and saves byte-identical', async () => {
    mount(doc([ring, { id: 'a', x: 6, z: 6, width: 1, depth: 1, elevation: 0.1 }]));
    const rows = qa('area-row');
    expect(rows[0]!.querySelector('[data-testid="area-row-scanned"]')).not.toBeNull();
    expect(rows[0]!.querySelector('[data-testid="area-row-edit"]')).toBeNull();
    await click(rows[1]!.querySelector('[data-testid="area-row-name"]')!);
    expect(useAreaHighlight.getState().ids).toEqual(['a']);
    await click(rows[1]!.querySelector('[data-testid="area-row-up"]')!); // lists change, so they go out in full
    await save();
    expect(JSON.stringify(body().raisedAreas[0])).toBe(JSON.stringify(ring));
    expect(body().raisedAreas[1]).toMatchObject({ id: 'a', elevation: 0.11 });
  });

  it('the height stepper changes one row by 1 cm and Geri al restores it', async () => {
    mount(doc([{ id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 }]));
    await click(q('area-row-up')!);
    expect(q('area-row-height')!.querySelector('input')?.value ?? (q('area-row-height') as HTMLInputElement).value).toBe('11');
    await click(q('area-undo')!);
    expect((q('area-row-height') as HTMLInputElement).value).toBe('10');
  });

  it('delete removes only that row', async () => {
    mount(doc([{ id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 }, { id: 'b', x: 3, z: 3, width: 1, depth: 1, elevation: 0.2 }]));
    await click(qa('area-row-delete')[0]!);
    await save();
    expect(body().raisedAreas.map((a) => a.id)).toEqual(['b']);
  });

  it('a grouped set is one row; detach turns it into plain rows and the save drops groupId and preset', async () => {
    const members = grid(3, 0.5, 0.6, 0.1).map((a, i) => ({ ...a, groupId: 'grp', ...(i === 0 ? { preset: { kind: 'KASET', params: {} } } : {}) }));
    mount(doc(members));
    expect(qa('area-group-row')).toHaveLength(1);
    expect(qa('area-row')).toHaveLength(0);
    await click(q('area-group-detach')!);
    await click(q('area-group-detach-confirm')!);
    expect(qa('area-row')).toHaveLength(3);
    await save();
    for (const a of body().raisedAreas) { expect(a).not.toHaveProperty('groupId'); expect(a).not.toHaveProperty('preset'); }
  });

  it('Basamak ekle: two taps, the side and the rise add a step row and show the resulting level', async () => {
    mount(doc());
    const section = q('area-list-raised')!;
    await click(section.querySelector('[data-testid="area-add-step-open"]')!);
    const svg = section.querySelector<SVGSVGElement>('[data-testid="ceiling-step-plan"]')!;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1060, height: 860, right: 1060, bottom: 860, x: 0, y: 0, toJSON: () => ({}) });
    const tap = (x: number, z: number) => act(() => { svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: (x + 0.3) * 100, clientY: (z + 0.3) * 100 })); });
    tap(3, 0.02);
    tap(3, 7.98);
    await click(section.querySelector('[data-testid="ceiling-step-picker"] input[type="radio"]')!);
    expect(q('area-add-step-levels')?.textContent).toContain('15');
    await click(q('area-add-step-apply')!);
    expect(qa('area-row')).toHaveLength(1);
    await save();
    expect(body().raisedAreas[0]).toMatchObject({ elevation: 0.15 });
    expect(body().raisedAreas[0]).toHaveProperty('split');
  });

  it('a missing baseUpdatedAt blocks a marked save', async () => {
    const room = doc();
    delete (room as { updatedAt?: string }).updatedAt;
    mount(room);
    await click(q('area-list-raised')!.querySelector('[data-testid="area-add-rect"]')!);
    await save();
    expect(api).not.toHaveBeenCalled();
    expect(container.textContent).toContain('editor.areaList.baseMissing');
  });
});

describe('LV-8a step 3: base version, group heights, unmarked saves', () => {
  it('a refetch between editing and saving does not smuggle a fresh base: the seeded updatedAt is sent', async () => {
    mount(doc());
    await click(q('area-list-raised')!.querySelector('[data-testid="area-add-rect"]')!);
    act(() => qc.setQueryData(['room', 'r1'], { ...doc(), updatedAt: '2026-11-15T00:00:00Z' }));
    await save();
    expect(body().shapes).toBe(2);
    expect(body().baseUpdatedAt).toBe('2026-11-14T00:00:00Z');
  });

  it('a pristine draft follows a change of the room underneath; a dirty one is kept', async () => {
    const a: RaisedArea = { id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 };
    mount(doc());
    act(() => useEditorStore.setState({ room: { ...doc([a]).document } }));
    await flush();
    expect(qa('area-row')).toHaveLength(1);
    await click(q('area-list-ceiling')!.querySelector('[data-testid="area-add-rect"]')!);
    act(() => useEditorStore.setState({ room: { ...doc([a, { ...a, id: 'b', x: 3 }]).document } }));
    await flush();
    expect(qa('area-row')).toHaveLength(2); // 1 raised (kept) + 1 ceiling row just added
    expect(q('area-list-raised')!.querySelectorAll('[data-testid="area-row"]')).toHaveLength(1);
  });

  it('group members at different heights: no stepper, read-only text', () => {
    const m = (id: string, elevation: number): RaisedArea => ({ id, x: Number(id.slice(1)) * 0.6, z: 0, width: 0.5, depth: 0.5, elevation, groupId: 'grp' });
    mount(doc([m('g0', 0.1), m('g1', 0.2)]));
    expect(q('area-group-mixed')).not.toBeNull();
    expect(q('area-row-height')).toBeNull();
  });

  it('group members at one height keep the stepper', () => {
    const m = (id: string): RaisedArea => ({ id, x: Number(id.slice(1)) * 0.6, z: 0, width: 0.5, depth: 0.5, elevation: 0.1, groupId: 'grp' });
    mount(doc([m('g0'), m('g1')]));
    expect(q('area-group-mixed')).toBeNull();
    expect(q('area-row-height')).not.toBeNull();
  });

  it('a dimensions-only save stays unmarked even in list mode, with today\'s payload', async () => {
    mount(doc([{ id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 }]));
    await widen();
    await save();
    expect(body()).not.toHaveProperty('shapes');
    expect(body().raisedAreas).toEqual([{ id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1, split: null }]);
  });

  it('deleting a highlighted row clears the highlight', async () => {
    mount(doc([{ id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 }]));
    await click(q('area-row-name')!);
    expect(useAreaHighlight.getState().ids).toEqual(['a']);
    await click(q('area-row-delete')!);
    expect(useAreaHighlight.getState().ids).toEqual([]);
  });
});

describe('LV-8a step 3: the owner\'s three cases through the UI', () => {
  const section = () => q('area-list-raised')!;
  const addStepUi = async (a: [number, number], b: [number, number], radio: number) => {
    await click(section().querySelector('[data-testid="area-add-step-open"]')!);
    const svg = section().querySelector<SVGSVGElement>('[data-testid="ceiling-step-plan"]')!;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1060, height: 860, right: 1060, bottom: 860, x: 0, y: 0, toJSON: () => ({}) });
    const tap = ([x, z]: [number, number]) => act(() => { svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: (x + 0.3) * 100, clientY: (z + 0.3) * 100 })); });
    tap(a);
    tap(b);
    await click(section().querySelectorAll('[data-testid="ceiling-step-picker"] input[type="radio"]')[radio]!);
  };
  const heights = () => qa('area-row-height').map((i) => (i as HTMLInputElement).value);

  it('(1) parallel steps: two taps each, rows at 15 and 30 cm', async () => {
    mount(doc());
    await addStepUi([3, 0.02], [3, 7.98], 1);
    await click(q('area-add-step-apply')!);
    await addStepUi([6, 0.02], [6, 7.98], 1);
    expect(q('area-add-step-levels')?.textContent).toContain('15');
    await click(q('area-add-step-apply')!);
    expect(heights().sort()).toEqual(['15', '30']);
    await save();
    expect(body().raisedAreas).toHaveLength(2);
    expect(body().shapes).toBe(2);
  });

  it('(2) step + platform: two rectangles flush against each other save', async () => {
    mount(doc());
    const add = () => click(section().querySelector('[data-testid="area-add-rect"]')!);
    const fill = (row: Element, values: string[], height: string) => {
      const inputs = [...row.querySelectorAll<HTMLInputElement>('[data-testid="area-row-rect"] input')];
      values.forEach((v, i) => setValue(inputs[i]!, v));
      setValue(row.querySelector<HTMLInputElement>('[data-testid="area-row-height"]')!, height);
    };
    await add();
    await click(qa('area-row-edit')[0]!);
    fill(qa('area-row')[0]!, ['0', '0', '200', '100'], '40');
    await add();
    await click(qa('area-row-edit')[1]!);
    fill(qa('area-row')[1]!, ['0', '100', '200', '50'], '20');
    await save();
    expect(api).toHaveBeenCalledTimes(1);
    expect(body().raisedAreas.map((a) => a.elevation)).toEqual([0.4, 0.2]);
  });

  it('(3) two non-crossing diagonals are accepted, a crossing one is refused with its code', async () => {
    mount(doc());
    await addStepUi([0.02, 3], [3, 0.02], 0);
    await click(q('area-add-step-apply')!);
    await addStepUi([0.02, 6], [6, 0.02], 1);
    expect(q('area-add-step-error')).toBeNull();
    await click(q('area-add-step-apply')!);
    expect(qa('area-row').length).toBeGreaterThanOrEqual(2);
    await addStepUi([0.02, 0.02], [9.98, 7.98], 0);
    expect(q('area-add-step-error')?.getAttribute('data-code')).toBe('RAISED_BAND_LINES_CROSS');
  });
});

describe('LV-3s: the provenance line of a scanned area', () => {
  const scanned = (origin: NonNullable<RaisedArea['origin']>, id = 'ring'): RaisedArea => ({ ...ring, id, origin });
  it('shows "measured" for a depth extractor (lv...) and "corrected by hand" after a person changed it', () => {
    mount(doc([scanned({ source: 'SCAN', scanElevation: 0.304, analysis: 'lv2-1' })]));
    expect(q('area-row-origin')?.textContent).toBe('editor.areaList.originScanned|{"cm":30}');
    act(() => root.unmount());
    qc.clear();
    document.body.innerHTML = '';
    mount(doc([scanned({ source: 'USER', scanElevation: 0.304, analysis: 'lv2-1' })]));
    expect(q('area-row-origin')?.textContent).toBe('editor.areaList.originEdited|{"cm":30}');
  });

  it('shows nothing for an M8-11 box, a hand-drawn area or a scan without a reading', () => {
    mount(doc([scanned({ source: 'SCAN', confidence: 'LOW', scanElevation: 0.3, analysis: 'm8-11' }), { ...ring, id: 'by-hand' }, scanned({ source: 'SCAN', analysis: 'lv2-1' }, 'noelev')]));
    expect(qa('area-row')).toHaveLength(3);
    expect(q('area-row-origin')).toBeNull();
  });

  it('the draft carries origin untouched: an unedited scanned row is sent back as stored', async () => {
    const origin = { source: 'SCAN', scanElevation: 0.304, analysis: 'lv2-1' } as const;
    mount(doc([scanned(origin)]));
    await widen();
    await save();
    expect(body().raisedAreas[0]).toMatchObject({ id: 'ring', origin });
  });
});
