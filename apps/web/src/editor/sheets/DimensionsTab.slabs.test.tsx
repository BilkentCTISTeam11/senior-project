// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CeilingArea, CeilingFrame, FrameStep } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { ApiError, api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useAreaHighlight } from '../areaHighlight.store';
import { useEditorStore } from '../editor.store';
import { DimensionsTab } from './DimensionsTab';
import { defaultCloudCentre } from './AreaPresets';

vi.mock('../../api/client', async (original) => ({ ...await original<typeof ApiClient>(), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.cm !== undefined || o?.count !== undefined || o?.n !== undefined ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * LV-8d-3 (8d-3b): the cove lip ("Gizli ışık dudağı") in the frame row, the cloud preset ("Asılı panel"), the "Kalınlık" field of a ceiling
 * area (flag VITE_AREA_SLABS) and what a build that cannot edit a stored thickness sends. The mocked `t` returns keys.
 */
const floorPolygon: [number, number][] = [[0, 0], [10, 0], [10, 8], [0, 8]];
const step = (run: number, drop: number, thickness?: number): FrameStep => ({ run, drop, ...(thickness !== undefined ? { thickness } : {}) });
const COVE = [step(0, 0.2), step(0.5, 0.2), step(0.07, 0.2, 0.03)];
const SALON_COVE = [step(0.4, 0.2), step(0.3, 0.2), step(0.07, 0.2, 0.03)];
const CUSTOM_COVE = [step(0.3, 0.2), step(0.2, 0.3), step(0.3, 0.3), step(0.07, 0.3, 0.03)];
const frameOf = (profile: FrameStep[]): CeilingFrame => ({ width: profile.reduce((s, e) => s + e.run, 0), elevation: Math.max(...profile.map((e) => e.drop)), profile });
const withRoom = (ceilingAreas: CeilingArea[] = [], ceilingFrame?: CeilingFrame): RoomView => ({
  designCount: 1, id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 80, ceilingHeight: 2.7, updatedAt: '2026-11-14T00:00:00Z',
  document: { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas, walls: floorPolygon.map((_, i) => ({ id: `wall-${i}` })), ...(ceilingFrame ? { ceilingFrame } : {}) },
});
const cloud = (extra: Partial<CeilingArea> = {}): CeilingArea => ({ id: 'c1', x: 4, z: 3, width: 1.2, depth: 1, elevation: 0.3, thickness: 0.05, ...extra });

let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
const flush = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const click = (el: Element) => act(() => (el as HTMLElement).click());
const setValue = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const choose = (select: HTMLSelectElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
});
/** Makes the 10 m room wider. An unchanged room sends nothing (PRO-V2-14); with a new outline the areas go out, as stored. */
const widen = () => setValue([...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].find((i) => i.value === '1000')!, '1010');
const input = (id: string) => (q(id)!.matches('input') ? (q(id) as HTMLInputElement) : q(id)!.querySelector<HTMLInputElement>('input')!);
const save = async () => { await flush(200); await click(q('room-save')!); await flush(); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = () => vi.mocked(api).mock.calls[0]![1]?.body as any;
const section = () => q('frame-section') as HTMLSelectElement;
const toggle = () => q('frame-lip-toggle') as HTMLInputElement;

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
beforeEach(() => {
  vi.stubEnv('VITE_AREA_LISTS', '1');
  vi.stubEnv('VITE_FRAME_PROFILE', '1');
  vi.stubEnv('VITE_AREA_PRESETS', '1');
  vi.stubEnv('VITE_AREA_SLABS', '1');
  useAreaHighlight.getState().clear();
});
afterEach(() => { act(() => root.unmount()); qc.clear(); document.body.innerHTML = ''; vi.unstubAllEnvs(); });

describe('cove lip: the checkbox on every option', () => {
  it('Düz çerçeve: ticking it writes the tray as a profile [{0,D},{W,D},{S,D,T}] with the 7 / 3 cm defaults and shapes 5', async () => {
    mount(withRoom());
    await click(q('area-add-frame')!);
    expect(toggle().checked).toBe(false);
    expect(q('frame-lip-fields')).toBeNull();
    await click(toggle());
    expect([input('frame-lip-run').value, input('frame-lip-thickness').value]).toEqual(['7', '3']);
    await save();
    expect(body().shapes).toBe(5);
    expect(body().ceilingFrame).toEqual({ width: 0.37, elevation: 0.15, transition: null, profile: [step(0, 0.15), step(0.3, 0.15), step(0.07, 0.15, 0.03)] });
  });

  it('Eğimli kenar + düz kenar and Çift kademe carry the lip after their last flat band', async () => {
    mount(withRoom([], { width: 0.4, elevation: 0.2 }));
    await choose(section(), 'SALON');
    await click(toggle());
    await save();
    expect(body().ceilingFrame).toMatchObject({ width: 0.77, elevation: 0.2, profile: [step(0.4, 0.2), step(0.3, 0.2), step(0.07, 0.2, 0.03)] });
    act(() => root.unmount()); qc.clear(); document.body.innerHTML = '';
    mount(withRoom([], { width: 0.4, elevation: 0.2 }));
    await choose(section(), 'DOUBLE');
    await setValue(input('frame-double-d2'), '20');
    await click(toggle());
    await setValue(input('frame-lip-run'), '8');
    await save();
    expect(body().ceilingFrame.profile).toEqual([step(0, 0.25), step(0.3, 0.25), step(0, 0.2), step(0.3, 0.2), step(0.08, 0.2, 0.03)]);
  });

  it('needs a drop of at least 15 cm: a plain message, and the save is held back', async () => {
    mount(withRoom());
    await click(q('area-add-frame')!);
    await click(toggle());
    await setValue(container.querySelectorAll<HTMLInputElement>('[data-testid="area-frame-row"] input')[1]!, '10');
    expect(q('frame-lip-drop')!.textContent).toBe('editor.ceilingFrame.profile.lip.needsDrop');
    expect(q('frame-lip-error')!.textContent).toBe('editor.ceilingFrame.profile.lip.errors.lipDrop');
    await save();
    expect(vi.mocked(api)).not.toHaveBeenCalled();
    await setValue(container.querySelectorAll<HTMLInputElement>('[data-testid="area-frame-row"] input')[1]!, '15');
    expect(q('frame-lip-drop')).toBeNull();
  });

  it('is disabled with a plain reason when the last band is not a flat solid band with width (a slope, a zero-width ledge)', async () => {
    mount(withRoom([], { width: 0.5, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.25 } }));
    expect(toggle().disabled).toBe(true);
    expect(q('frame-lip-block')!.textContent).toBe('editor.ceilingFrame.profile.lip.block.slope');
    act(() => root.unmount()); qc.clear(); document.body.innerHTML = '';
    mount(withRoom([], { width: 0.4, elevation: 0.2 }));
    await choose(section(), 'SALON');
    await setValue(input('frame-salon-ledge'), '0');
    expect(toggle().disabled).toBe(true);
    expect(q('frame-lip-block')!.textContent).toBe('editor.ceilingFrame.profile.lip.block.noLedge');
  });

  it('Özel: a Kalınlık column on the last step only (and on a step that already has one); typing it saves the slab step', async () => {
    mount(withRoom([], { width: 0.4, elevation: 0.2 }));
    await choose(section(), 'CUSTOM');
    expect(q('frame-lip')).toBeNull();
    await click(q('frame-step-add')!); // [0,20] [40,20] [30,20]
    expect(q('frame-step-0-thickness')).toBeNull();
    expect(q('frame-step-1-thickness')).toBeNull();
    await setValue(input('frame-step-2-thickness'), '3');
    await save();
    expect(body().shapes).toBe(5);
    expect(body().ceilingFrame.profile).toEqual([step(0, 0.2), step(0.4, 0.2), step(0.3, 0.2, 0.03)]);
  });
});

describe('a stored cove', () => {
  it('opens with the checkbox ticked and its own width and thickness; an untouched row sends it back as stored', async () => {
    mount(withRoom([], frameOf(COVE)));
    expect(section().value).toBe('PLAIN');
    expect(toggle().checked).toBe(true);
    expect([input('frame-lip-run').value, input('frame-lip-thickness').value]).toEqual(['7', '3']);
    expect(container.querySelectorAll<HTMLInputElement>('[data-testid="area-frame-row"] input')[0]!.value).toBe('50');
    await widen();
    await save();
    expect(body().ceilingFrame.profile).toEqual(COVE);
  });

  it('a stored salon cove opens as Eğimli kenar with the lip ticked; unticking saves the salon without the lip, shapes 5', async () => {
    mount(withRoom([], frameOf(SALON_COVE)));
    expect(section().value).toBe('SALON');
    expect(toggle().checked).toBe(true);
    await click(toggle());
    await save();
    expect(body().shapes).toBe(5);
    expect(body().ceilingFrame.profile).toEqual([step(0.4, 0.2), step(0.3, 0.2)]);
  });

  it('unticking Düz çerçeve\'s lip sends the plain frame with profile: null (and shapes 5: a thickness was stored)', async () => {
    mount(withRoom([], frameOf(COVE)));
    await click(toggle());
    await save();
    expect(body().shapes).toBe(5);
    expect(body().ceilingFrame).toEqual({ width: 0.5, elevation: 0.2, transition: null, profile: null });
  });

  it('Özel: clearing the last step\'s thickness sends thickness: null on that entry', async () => {
    mount(withRoom([], frameOf(CUSTOM_COVE)));
    expect(section().value).toBe('CUSTOM');
    expect(input('frame-step-3-thickness').value).toBe('3');
    await setValue(input('frame-step-3-thickness'), '');
    await save();
    expect(body().shapes).toBe(5);
    expect(body().ceilingFrame.profile[3]).toEqual({ run: 0.07, drop: 0.3, thickness: null });
  });

  it('flag off: the cove row is read-only and a height-only save sends no ceilingFrame key (the stored lip stays)', async () => {
    vi.stubEnv('VITE_FRAME_PROFILE', '');
    mount(withRoom([], frameOf(COVE)));
    expect(q('frame-profile-readonly')).not.toBeNull();
    expect(q('frame-lip')).toBeNull();
    await setValue(container.querySelector<HTMLInputElement>('input[min="200"]')!, '280');
    await save();
    expect(body()).not.toHaveProperty('ceilingFrame');
  });

  it('the lip rules reach the row: SLAB_NEEDS_LEDGE of a custom profile shows its own text', async () => {
    mount(withRoom([], { width: 0.4, elevation: 0.2 }));
    await choose(section(), 'CUSTOM');
    // [0,20] [40,20] -> make the lip follow a vertical step: [0,20] [7,20 + thickness]
    await setValue(input('frame-step-1-run'), '7');
    await setValue(input('frame-step-1-thickness'), '3');
    await flush(250);
    const shown = [...container.querySelectorAll('[data-testid="area-frame-row"] [role="alert"]')].map((e) => [e.getAttribute('data-code'), e.getAttribute('data-reason')]);
    expect(shown).toContainEqual(['CEILING_SLAB_INVALID', 'SLAB_NEEDS_LEDGE']);
  });
});

describe('Asılı panel (the CLOUD preset)', () => {
  const adder = async () => {
    await click(q('area-add-preset-open')!);
    await choose(q('area-preset-kind') as HTMLSelectElement, 'CLOUD');
  };
  it('the adder offers it with 120 x 120, drop 30, thickness 5, rectangular; Ekle makes one group row and saves one slab area with shapes 5', async () => {
    mount(withRoom());
    await click(q('area-add-preset-open')!);
    expect([...(q('area-preset-kind') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['PELMET', 'ISLAND', 'CLOUD']);
    await choose(q('area-preset-kind') as HTMLSelectElement, 'CLOUD');
    expect(['area-preset-width', 'area-preset-depth', 'area-preset-drop', 'area-preset-thickness'].map((id) => input(id).value)).toEqual(['120', '120', '30', '5']);
    expect((q('area-preset-shape') as HTMLSelectElement).value).toBe('RECT');
    await click(q('area-preset-apply')!);
    expect(qa('area-group-row')).toHaveLength(1);
    await save();
    expect(body().shapes).toBe(5);
    expect(body().ceilingAreas).toHaveLength(1);
    expect(body().ceilingAreas[0]).toMatchObject({ elevation: 0.3, thickness: 0.05, width: 1.2, depth: 1.2, preset: { kind: 'CLOUD', params: { drop: 0.3, thickness: 0.05, shape: 'RECT', width: 1.2, depth: 1.2 } } });
    expect(body().ceilingAreas[0].polygon).toBeUndefined();
  });

  it('Yuvarlak: a 32-corner polygon area', async () => {
    mount(withRoom());
    await adder();
    await choose(q('area-preset-shape') as HTMLSelectElement, 'ROUND');
    await click(q('area-preset-apply')!);
    await save();
    expect(body().ceilingAreas[0].polygon).toHaveLength(32);
    expect(body().ceilingAreas[0]).toMatchObject({ thickness: 0.05, preset: { params: { shape: 'ROUND' } } });
  });

  it('a cloud against a wall is refused with its own text and adds nothing', async () => {
    mount(withRoom());
    await adder();
    await setValue(input('area-preset-x'), '65'); // the centre 65 cm in: the 120 cm panel's edge is 5 cm from the wall
    await click(q('area-preset-apply')!);
    expect(q('area-preset-error')!.textContent).toBe('editor.areaPreset.errors.CLOUD_AT_WALL');
    expect(qa('area-group-row')).toHaveLength(0);
  });

  it('a thickness the rules refuse shows the slab reason text', async () => {
    mount(withRoom());
    await adder();
    await setValue(input('area-preset-thickness'), '29');
    await click(q('area-preset-apply')!);
    expect(q('area-preset-error')!.textContent).toBe('editor.ceilingArea.errors.CEILING_SLAB_INVALID.THICKNESS_RANGE');
  });

  it('the group row has the preset fields; changing thickness or shape regenerates (one undo step); remove deletes it', async () => {
    mount(withRoom());
    await adder();
    await click(q('area-preset-apply')!);
    const fields = q('area-preset-fields')!;
    expect(fields.getAttribute('data-kind')).toBe('CLOUD');
    await setValue(fields.querySelector<HTMLInputElement>('[data-testid="area-preset-thickness"]')!, '6');
    await choose(fields.querySelector<HTMLSelectElement>('[data-testid="area-preset-shape"]')!, 'ROUND');
    await click(q('area-preset-regenerate')!);
    await save();
    expect(body().ceilingAreas).toHaveLength(1);
    expect(body().ceilingAreas[0]).toMatchObject({ thickness: 0.06, preset: { params: { thickness: 0.06, shape: 'ROUND' } } });
    act(() => root.unmount()); qc.clear(); document.body.innerHTML = '';
    mount(withRoom());
    await adder();
    await click(q('area-preset-apply')!);
    await click(q('area-group-row')!.querySelector('[data-testid="area-row-delete"]')!);
    expect(qa('area-group-row')).toHaveLength(0);
    await save();
    expect(vi.mocked(api).mock.calls.length === 0 || (body().ceilingAreas ?? []).length === 0).toBe(true);
  });

  it('flag off: the adder is not offered at all', () => {
    vi.stubEnv('VITE_AREA_PRESETS', '');
    mount(withRoom());
    expect(q('area-add-preset-open')).toBeNull();
  });
});

describe('Kalınlık on a hand-drawn ceiling area (VITE_AREA_SLABS)', () => {
  const plain = (): CeilingArea => ({ id: 'p1', x: 4, z: 3, width: 1.2, depth: 1, elevation: 0.3 });
  const thicknessOf = () => input('area-row-thickness');

  it('a rectangle row has the field; typing 5 saves thickness 0.05 with shapes 5; emptying a stored one sends null', async () => {
    mount(withRoom([plain()]));
    await setValue(thicknessOf(), '5');
    await save();
    expect(body().shapes).toBe(5);
    expect(body().ceilingAreas[0]).toMatchObject({ id: 'p1', elevation: 0.3, thickness: 0.05 });
    act(() => root.unmount()); qc.clear(); document.body.innerHTML = '';
    mount(withRoom([cloud({ id: 'p1' })]));
    expect(thicknessOf().value).toBe('5');
    await setValue(thicknessOf(), '');
    await save();
    expect(body().shapes).toBe(5);
    expect(body().ceilingAreas[0].thickness).toBeNull();
  });

  it('is hidden where a slab is not allowed: a sloped edge, a ring', () => {
    mount(withRoom([{ ...plain(), transition: { kind: 'CHAMFER', run: 0.1 } }]));
    expect(q('area-row-thickness')).toBeNull();
    act(() => root.unmount()); qc.clear(); document.body.innerHTML = '';
    mount(withRoom([{ id: 'r', x: 2, z: 2, width: 4, depth: 3, elevation: 0.2, polygon: [[2, 2], [6, 2], [6, 5], [2, 5]], holes: [[[3, 3], [5, 3], [5, 4], [3, 4]]] }]));
    expect(q('area-row-thickness')).toBeNull();
  });

  it('a number the rules refuse shows the slab reason in the row', async () => {
    mount(withRoom([plain()]));
    await setValue(thicknessOf(), '29');
    await flush(250);
    const issue = container.querySelector('[data-testid="area-row-issue"]')!;
    expect(issue.getAttribute('data-code')).toBe('CEILING_SLAB_INVALID');
    expect(issue.textContent).toBe('editor.ceilingArea.errors.CEILING_SLAB_INVALID.THICKNESS_RANGE');
  });

  it('flag off: no field at all', () => {
    vi.stubEnv('VITE_AREA_SLABS', '');
    mount(withRoom([plain()]));
    expect(q('area-row-thickness')).toBeNull();
  });
});

describe('a stored thickness this build cannot edit is never lost', () => {
  it('flag off: editing the height of a cloud re-sends its thickness, with shapes 5', async () => {
    vi.stubEnv('VITE_AREA_SLABS', '');
    mount(withRoom([cloud()]));
    expect(q('area-row-thickness')).toBeNull();
    await setValue(input('area-row-height'), '25');
    await save();
    expect(body().shapes).toBe(5);
    expect(body().ceilingAreas[0]).toMatchObject({ id: 'c1', elevation: 0.25, thickness: 0.05 });
  });

  it('flag off: moving a rectangle cloud (new x) keeps the thickness', async () => {
    vi.stubEnv('VITE_AREA_SLABS', '');
    mount(withRoom([cloud()]));
    await click(q('area-row-edit')!);
    await setValue(q('area-row-rect')!.querySelector<HTMLInputElement>('input')!, '500');
    await save();
    expect(body().ceilingAreas[0]).toMatchObject({ x: 5, thickness: 0.05 });
  });

  it('the untouched dimensions-only save leaves the lists out (the server keeps them)', async () => {
    vi.stubEnv('VITE_AREA_SLABS', '');
    mount(withRoom([cloud()]));
    await setValue(container.querySelector<HTMLInputElement>('input[min="200"]')!, '280');
    await save();
    expect(body().ceilingHeight).toBe(2.8);
    expect(body().shapes).toBeUndefined();
  });
});

describe('the old single-area editor (lists flag off) shows a slab reason as text, never an i18next object', () => {
  const reject = (details: unknown[]) => vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 400, code: 'CEILING_AREA_INVALID', message: 'bad', details }));
  const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((e) => e.textContent);

  it('an area: CEILING_SLAB_INVALID with its reason maps to the reason text', async () => {
    vi.stubEnv('VITE_AREA_LISTS', '');
    mount(withRoom([cloud()]));
    reject([{ code: 'CEILING_SLAB_INVALID', reason: 'SLAB_AT_WALL', areaId: 'c1', message: 'engine text' }]);
    await setValue(container.querySelector<HTMLInputElement>('input[min="200"]')!, '280');
    await flush(250);
    await click(q('room-save')!);
    await flush(30);
    expect(alerts().join('|')).toContain('editor.ceilingArea.errors.CEILING_SLAB_INVALID.SLAB_AT_WALL');
  });

  it('the frame: a slab reason without an area id maps to the frame text', async () => {
    vi.stubEnv('VITE_AREA_LISTS', '');
    mount(withRoom([], { width: 0.4, elevation: 0.2 }));
    reject([{ code: 'CEILING_SLAB_INVALID', reason: 'SLAB_NOT_LAST', message: 'engine text' }]);
    await setValue(container.querySelector<HTMLInputElement>('input[min="200"]')!, '280');
    await flush(250);
    await click(q('room-save')!);
    await flush(30);
    expect(alerts().join('|')).toContain('editor.ceilingFrame.errors.CEILING_SLAB_INVALID.SLAB_NOT_LAST');
  });
});

describe('Asılı panel: a second panel, the group stepper', () => {
  const add = async () => {
    await click(q('area-add-preset-open')!);
    await choose(q('area-preset-kind') as HTMLSelectElement, 'CLOUD');
    await click(q('area-preset-apply')!);
  };

  it('the second panel defaults to a free spot next to the first (at least 10 cm clear of it), inside the room; both save', async () => {
    mount(withRoom());
    await add();
    await flush(250);
    await click(q('area-add-preset-open')!);
    await choose(q('area-preset-kind') as HTMLSelectElement, 'CLOUD');
    const adderField = (id: string) => q('area-preset-adder')!.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;
    const second = [Number(adderField('area-preset-x').value), Number(adderField('area-preset-z').value)];
    expect(second).not.toEqual([500, 400]); // the first panel stands at the room's centre
    await click(q('area-preset-apply')!);
    expect(qa('area-group-row')).toHaveLength(2);
    await save();
    const [a, b] = body().ceilingAreas as { x: number; z: number; width: number; depth: number }[];
    const gapX = Math.max(b!.x - (a!.x + a!.width), a!.x - (b!.x + b!.width));
    const gapZ = Math.max(b!.z - (a!.z + a!.depth), a!.z - (b!.z + b!.depth));
    expect(Math.max(gapX, gapZ)).toBeGreaterThanOrEqual(0.1 - 1e-9);
    for (const c of [a!, b!]) {
      expect(c.x).toBeGreaterThanOrEqual(0.1);
      expect(c.z).toBeGreaterThanOrEqual(0.1);
      expect(c.x + c.width).toBeLessThanOrEqual(10 - 0.1);
      expect(c.z + c.depth).toBeLessThanOrEqual(8 - 0.1);
    }
  });

  it('defaultCloudCentre: the label point when free; a spot clear of an existing panel; the label point again when nothing fits (Ekle then refuses in plain words)', () => {
    const free = { floorPolygon: floorPolygon as [number, number][], ceilingHeight: 2.7, ceilingAreas: [], raisedAreas: [] };
    expect(defaultCloudCentre(free)).toEqual([5, 4]);
    const taken = { ...free, ceilingAreas: [{ id: 'c', x: 4.4, z: 3.4, width: 1.2, depth: 1.2, elevation: 0.3, thickness: 0.05 }] };
    const next = defaultCloudCentre(taken);
    expect(next).not.toEqual([5, 4]);
    expect(Math.hypot(next[0] - 5, next[1] - 4)).toBeGreaterThanOrEqual(1.3 - 0.25);
    const tiny = { floorPolygon: [[0, 0], [1.2, 0], [1.2, 1.2], [0, 1.2]] as [number, number][], ceilingHeight: 2.7, ceilingAreas: [], raisedAreas: [] };
    expect(defaultCloudCentre(tiny)).toEqual([0.6, 0.6]);
  });

  it('the group stepper: a drop that leaves less than 2 cm of air shows the THICKNESS_RANGE text; the drop field follows the stepper both ways', async () => {
    mount(withRoom());
    await add();
    const row = q('area-group-row')!;
    const stepper = row.querySelector<HTMLInputElement>('[data-testid="area-row-height"]')!;
    const dropField = () => row.querySelector<HTMLInputElement>('[data-testid="area-preset-drop"]')!;
    expect(dropField().value).toBe('30');
    await setValue(stepper, '6'); // 6 - 5 = 1 cm of air
    await flush(250);
    expect(dropField().value).toBe('6');
    const issue = row.querySelector('[data-testid="area-row-issue"]')!;
    expect(issue.getAttribute('data-code')).toBe('CEILING_SLAB_INVALID');
    expect(issue.textContent).toBe('editor.ceilingArea.errors.CEILING_SLAB_INVALID.THICKNESS_RANGE');
    await setValue(stepper, '20');
    await flush(250);
    expect(dropField().value).toBe('20');
    expect(row.querySelector('[data-testid="area-row-issue"]')).toBeNull();
    // and the other way: the drop field moves the stepper
    await setValue(dropField(), '25');
    expect(stepper.value).toBe('25');
  });
});

describe('a thickness typed with a decimal is not rewritten by editing a neighbour field', () => {
  it('3.5 cm stays 3.5 (and saves 0.035) when only the height changes; the lip thickness too', async () => {
    mount(withRoom([cloud({ id: 'p1', thickness: 0.035 })]));
    expect(input('area-row-thickness').value).toBe('3.5');
    await setValue(input('area-row-height'), '28');
    expect(input('area-row-thickness').value).toBe('3.5');
    await save();
    expect(body().ceilingAreas[0]).toMatchObject({ elevation: 0.28, thickness: 0.035 });
    act(() => root.unmount()); qc.clear(); document.body.innerHTML = '';
    mount(withRoom([], frameOf([step(0, 0.2), step(0.5, 0.2), step(0.07, 0.2, 0.035)])));
    expect(input('frame-lip-thickness').value).toBe('3.5');
    await setValue(input('frame-lip-run'), '8');
    await save();
    expect(body().ceilingFrame.profile[2]).toMatchObject({ run: 0.08, thickness: 0.035 });
  });
});

describe('a slab that gets a slope loses its thickness in the same step', () => {
  it('choosing Eğimli on a cloud row clears the Kalınlık text and says so once; the save sends thickness null', async () => {
    mount(withRoom([cloud({ id: 'p1' })]));
    expect(input('area-row-thickness').value).toBe('5');
    const row = q('area-row')!;
    await click(row.querySelector('input[type="radio"][value="CHAMFER"]') ?? row.querySelectorAll('input[type="radio"]')[1]!);
    expect(q('area-row-slab-cleared')?.textContent).toBe('editor.areaList.slabCleared');
    expect(q('area-row-thickness')).toBeNull(); // not allowed with a slope any more
    await flush(250);
    await save();
    expect(body().ceilingAreas[0].thickness).toBeNull();
  });
});

describe('a thickness that cannot stay can always be emptied', () => {
  it('a stored slab with a slope still shows the field; emptying it saves thickness null', async () => {
    mount(withRoom([cloud({ id: 'p1', transition: { kind: 'CHAMFER', run: 0.1 } })]));
    expect(input('area-row-thickness').value).toBe('5');
    await setValue(input('area-row-thickness'), '');
    await save();
    expect(body().ceilingAreas[0].thickness).toBeNull();
  });
  it('an untouched stored lip under 15 cm saves (the save is not held back)', async () => {
    mount(withRoom([], frameOf([step(0, 0.12), step(0.5, 0.12), step(0.07, 0.12, 0.03)])));
    expect(q('frame-lip-drop')).toBeNull();
    await widen();
    await save();
    expect(body().ceilingFrame.profile[2]).toMatchObject({ thickness: 0.03 });
  });
});
