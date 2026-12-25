// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, type CeilingArea, type RaisedArea, type RoomOpening } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useAreaHighlight } from '../areaHighlight.store';
import { useAreaEdit, resetAreaEditForTests } from '../areaEdit.store';
import { useEditorStore } from '../editor.store';
import { planMapper } from '../areaEdit/planMapper';
import { FloorPlanView } from '../FloorPlanView';
import { DimensionsTab } from './DimensionsTab';

vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const floorPolygon: [number, number][] = [[0, 0], [10, 0], [10, 8], [0, 8]];
const door = (id: string, offset: number): RoomOpening => ({ id, wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset, swing: 'NONE' }) as RoomOpening;
const doc = (raisedAreas: RaisedArea[] = [], ceilingAreas: CeilingArea[] = [], openings: RoomOpening[] = []): RoomView => ({
  designCount: 1, id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 80, ceilingHeight: 2.7, updatedAt: '2026-11-14T00:00:00Z',
  document: { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7, openings, capturedObjects: [], raisedAreas, ceilingAreas },
});
const A: RaisedArea = { id: 'A', x: 0, z: 0, width: 3, depth: 2, elevation: 0.2 };
const B: RaisedArea = { id: 'B', x: 6, z: 0, width: 3, depth: 2, elevation: 0.3 };

let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
const flush = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const click = (el: Element) => act(() => (el as HTMLElement).click());
const save = async () => { await flush(200); await click(q('room-save')!); await flush(); };
const body = () => vi.mocked(api).mock.calls[0]![1]?.body as Record<string, unknown> & { openings?: { id: string; sillHeight: number }[]; raisedAreas: Record<string, unknown>[]; shapes?: number };
const ptr = (type: string, x: number, y: number) => Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 }), { pointerId: 1, pointerType: 'mouse', isPrimary: true });
const svgBox = () => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000, x: 0, y: 0, toJSON: () => ({}) });

function mount(room: RoomView) {
  vi.mocked(api).mockReset().mockResolvedValue(room);
  useEditorStore.setState({ roomId: room.id, room: room.document, scene: emptyScene('r1'), dirty: false });
  qc = new QueryClient();
  qc.setQueryData(['room', room.id], room);
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc}>
        <DimensionsTab />
        <FloorPlanView />
      </QueryClientProvider>,
    );
  });
}
const px = (x: number, z: number) => planMapper(q('floor-plan') as unknown as SVGSVGElement).toScreen([x, z]);
let box: typeof SVGSVGElement.prototype.getBoundingClientRect;
beforeEach(() => {
  box = SVGSVGElement.prototype.getBoundingClientRect;
  SVGSVGElement.prototype.getBoundingClientRect = svgBox as never;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
  vi.stubEnv('VITE_AREA_LISTS', '1');
  vi.stubEnv('VITE_AREA_EDIT', '1');
  resetAreaEditForTests();
  useAreaHighlight.getState().clear();
});
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  document.body.innerHTML = '';
  SVGSVGElement.prototype.getBoundingClientRect = box;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('LV-8b step 3: the plan editor in the Ölçüler tab (flag editor.areaEdit on)', () => {
  it('a plan drag writes the list draft: the row shows the new numbers and the marked save sends them', async () => {
    mount(doc([A]));
    await flush();
    expect(useAreaEdit.getState().draftRoom?.raisedAreas).toHaveLength(1);
    await click(q('area-row')!.querySelector('[data-testid="area-row-name"]')!); // a row tap selects the zone in the plan
    expect(useAreaEdit.getState().selected).toEqual({ kind: 'raised', id: 'A' });
    const handle = container.querySelector<SVGGElement>('[data-handle="corner:2"]')!;
    const from = px(3, 2);
    const to = px(4.5, 3);
    await act(async () => void handle.dispatchEvent(ptr('pointerdown', from.x, from.y)));
    await act(async () => void handle.dispatchEvent(ptr('pointermove', to.x, to.y)));
    await act(async () => void handle.dispatchEvent(ptr('pointerup', to.x, to.y)));
    await flush();
    // the row (the single source of truth) shows the new rectangle in cm, and the plan draws it
    await click(q('area-row-edit')!);
    const inputs = [...q('area-row-rect')!.querySelectorAll('input')].map((i) => (i as HTMLInputElement).value);
    expect(inputs).toEqual(['0', '0', '450', '300']);
    expect(container.querySelector('[data-testid="raised-area-plan"] rect')!.getAttribute('width')).toBe('4.5');
    // undo / redo (toolbar of the plan and the list share the history)
    await click(q('area-undo')!);
    expect(useAreaEdit.getState().draftRoom!.raisedAreas[0]!.width).toBe(3);
    await click(q('area-redo')!);
    expect(useAreaEdit.getState().draftRoom!.raisedAreas[0]!.width).toBeCloseTo(4.5, 9);
    await save();
    expect(body().shapes).toBe(2);
    expect(body().raisedAreas[0]).toMatchObject({ id: 'A', x: 0, z: 0, width: 4.5, depth: 3, split: null });
    // after the save the history starts fresh (no undo across it)
    expect(useAreaEdit.getState().history!.past).toHaveLength(0);
  });

  it('the step picker names the wall instead of "cm from the corner" (wallLabels), and the row offers conversions', async () => {
    mount(doc([A]));
    await flush();
    await click(q('area-add-step-open')!);
    // place a point with the picker's typed path would need taps; the prop itself is what changes the label:
    expect(container.innerHTML).not.toContain('areaList.stepPicker.fromCorner');
    expect(q('area-row-convert-toFree')).not.toBeNull();
    expect(q('area-row-convert-toSplit')).not.toBeNull();
    await click(q('area-row-convert-toFree')!);
    await flush();
    expect(q('area-row-scanned')).not.toBeNull(); // now a free shape: height and delete only
    expect(q('area-row-convert-toRect')).not.toBeNull();
  });

  it('per-area door lift: lifting A lifts only the doors under A, onto A\'s floor; unlifting before save changes nothing', async () => {
    mount(doc([A, B], [], [door('d1', 1), door('d2', 7)]));
    await flush();
    const toggles = qa('raised-doors-toggle');
    expect(toggles).toHaveLength(2);
    await click(toggles[0]!);
    expect(qa('raised-doors-toggle')[0]!.textContent).toContain('doorsCancel');
    expect(qa('raised-doors-toggle')[1]!.textContent).toContain('doorsAction');
    await save();
    const openings = body().openings!;
    expect(openings.find((o) => o.id === 'd1')!.sillHeight).toBe(0.2);
    expect(openings.find((o) => o.id === 'd2')!.sillHeight).toBe(0);
  });

  it('toggling the lift on and off again before the save sends no openings at all', async () => {
    mount(doc([A, B], [], [door('d1', 1), door('d2', 7)]));
    await flush();
    await click(qa('raised-doors-toggle')[0]!);
    await click(qa('raised-doors-toggle')[0]!);
    await save();
    // Back to the stored room: there is nothing to send at all (PRO-V2-14).
    expect(api).not.toHaveBeenCalled();
  });
});

describe('LV-8b step 3: flag off = today', () => {
  it('nothing is stored, no handle appears on a row tap, the global lift boolean still lifts every area', async () => {
    vi.stubEnv('VITE_AREA_EDIT', '');
    mount(doc([A, B], [], [door('d1', 1), door('d2', 7)]));
    await flush();
    expect(useAreaEdit.getState().history).toBeNull();
    expect(useAreaEdit.getState().draftRoom).toBeNull();
    await click(qa('area-row')[0]!.querySelector('[data-testid="area-row-name"]')!);
    expect(container.querySelector('[data-testid="area-handle"]')).toBeNull();
    expect(container.querySelector('[data-testid="area-edit-toolbar"]')).toBeNull();
    expect(q('area-row-convert-toFree')).toBeNull();
    expect(q('area-redo')).toBeNull();
    await click(qa('raised-doors-note')[0]!.querySelector('button')!);
    await save();
    const openings = body().openings!;
    expect(openings.find((o) => o.id === 'd1')!.sillHeight).toBe(0.2);
    expect(openings.find((o) => o.id === 'd2')!.sillHeight).toBe(0.3); // the global lift: both doors
  });
});
