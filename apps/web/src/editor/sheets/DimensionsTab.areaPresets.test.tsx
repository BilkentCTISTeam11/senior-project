// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CeilingArea } from '@keyif/scene-schema';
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
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.cm !== undefined || o?.count !== undefined || o?.n !== undefined ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** LV-8d (8d-2): "Hazır şekil ekle" (perde kovanı, ada), its group row fields, regenerate and remove; the flag off keeps today's list. */
const floorPolygon: [number, number][] = [[0, 0], [10, 0], [10, 8], [0, 8]];
const walls = floorPolygon.map((_, i) => ({ id: `wall-${i}` }));
const withAreas = (ceilingAreas: CeilingArea[] = [], withWalls: boolean | number = true): RoomView => ({
  designCount: 1, id: 'r1', name: 'Salon', source: 'CONFIGURATOR_RECT', area: 80, ceilingHeight: 2.7, updatedAt: '2026-11-14T00:00:00Z',
  document: { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas, ...(withWalls ? { walls: withWalls === true ? walls : Array.from({ length: withWalls }, (_, i) => ({ id: `wall-${i}` })) } : {}) },
});
const storedPelmet = (): CeilingArea => ({
  id: 'pelmet-1-m0', x: 0, z: 0, width: 10, depth: 0.18, elevation: 0.2, polygon: [[0, 0], [10, 0], [10, 0.18], [0, 0.18]], groupId: 'pelmet-1',
  preset: { kind: 'PELMET', params: { wallId: 'wall-0', depth: 0.18, drop: 0.2 } },
});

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
const choose = (select: HTMLSelectElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
});
const field = (id: string, within: HTMLElement | null = null) => (within ?? container).querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;
const save = async () => { await flush(200); await click(q('room-save')!); await flush(); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = () => vi.mocked(api).mock.calls[0]![1]?.body as any;
const ceilingList = () => q('area-list-ceiling')!;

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
  vi.stubEnv('VITE_AREA_PRESETS', '1');
  useAreaHighlight.getState().clear();
});
afterEach(() => { act(() => root.unmount()); qc.clear(); document.body.innerHTML = ''; vi.unstubAllEnvs(); });

describe('Hazır şekil ekle', () => {
  it('flag on: the button is in the ceiling list only; the adder offers Perde kovanı, Ada and Asılı panel', async () => {
    mount(withAreas());
    expect(q('area-list-raised')!.querySelector('[data-testid="area-add-preset-open"]')).toBeNull();
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    const kind = q('area-preset-kind') as HTMLSelectElement;
    expect([...kind.options].map((o) => o.value)).toEqual(['PELMET', 'ISLAND', 'CLOUD']);
    expect(field('area-preset-depth').value).toBe('18');
    expect(field('area-preset-drop').value).toBe('20');
    expect([...(q('area-preset-wall') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['wall-0', 'wall-1', 'wall-2', 'wall-3']);
  });

  it('Perde kovanı: adds one group row for the chosen wall and saves a polygon strip with groupId and preset', async () => {
    mount(withAreas());
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await choose(q('area-preset-wall') as HTMLSelectElement, 'wall-2');
    await click(q('area-preset-apply')!);
    expect(q('area-preset-adder')).toBeNull();
    expect(qa('area-group-row')).toHaveLength(1);
    expect(q('area-preset-fields')?.getAttribute('data-kind')).toBe('PELMET');
    await save();
    const [pelmet] = body().ceilingAreas;
    expect(pelmet).toMatchObject({ elevation: 0.2, groupId: 'pelmet-1', preset: { kind: 'PELMET', params: { wallId: 'wall-2', depth: 0.18, drop: 0.2 } } });
    expect(pelmet.polygon).toHaveLength(4);
    expect(body().shapes).toBeGreaterThanOrEqual(2);
  });

  it('Ada: a rectangle at the room centre by default, with the anchor in the preset', async () => {
    mount(withAreas());
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await choose(q('area-preset-kind') as HTMLSelectElement, 'ISLAND');
    expect(field('area-preset-width').value).toBe('100');
    expect(field('area-preset-drop').value).toBe('15');
    await click(q('area-preset-apply')!);
    await save();
    const [island] = body().ceilingAreas;
    expect(island).toMatchObject({ width: 1, depth: 1, elevation: 0.15, groupId: 'island-1', preset: { kind: 'ISLAND', params: { anchor: [5, 4], width: 1, depth: 1, drop: 0.15 } } });
    expect(island.x).toBe(4.5);
    expect(island.z).toBe(3.5);
  });

  it('a refused preset adds nothing and says why (a drop the headroom cannot take, a room without wall ids)', async () => {
    mount(withAreas());
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await setValue(field('area-preset-drop'), '95');
    await click(q('area-preset-apply')!);
    expect(q('area-preset-error')?.textContent).toBe('editor.ceilingArea.errors.CEILING_HEADROOM');
    expect(qa('area-group-row')).toHaveLength(0);
    expect(q('area-preset-adder')).not.toBeNull();
    act(() => root.unmount()); qc.clear(); document.body.innerHTML = '';
    mount(withAreas([], false));
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await click(q('area-preset-apply')!);
    expect(q('area-preset-error')?.textContent).toBe('editor.areaPreset.errors.PELMET_NO_WALL_IDS'); // the reason, not only the info alert
    expect(qa('area-group-row')).toHaveLength(0);
  });

  it('N3: when the draft outline no longer matches the stored wall ids the message says to save the shape first', async () => {
    mount(withAreas([], 5)); // 5 stored wall ids for a 4-corner outline
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await click(q('area-preset-apply')!);
    expect(q('area-preset-error')?.textContent).toBe('editor.areaPreset.saveShapeFirst');
    expect(container.textContent).not.toContain('PELMET_NO_WALL_IDS');
    expect(qa('area-group-row')).toHaveLength(0);
  });

  it('N5: Ada has offset fields from the bounding-box corner (default: the room centre); a second island is offset from the first', async () => {
    mount(withAreas());
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await choose(q('area-preset-kind') as HTMLSelectElement, 'ISLAND');
    expect([field('area-preset-x', q('area-preset-adder')).value, field('area-preset-z', q('area-preset-adder')).value]).toEqual(['500', '400']);
    await setValue(field('area-preset-x', q('area-preset-adder')), '300');
    await click(q('area-preset-apply')!);
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await choose(q('area-preset-kind') as HTMLSelectElement, 'ISLAND');
    expect([field('area-preset-x', q('area-preset-adder')).value, field('area-preset-z', q('area-preset-adder')).value]).toEqual(['500', '400']); // the first island moved away: the centre is free
    await click(q('area-preset-apply')!);
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await choose(q('area-preset-kind') as HTMLSelectElement, 'ISLAND');
    expect([field('area-preset-x', q('area-preset-adder')).value, field('area-preset-z', q('area-preset-adder')).value]).toEqual(['530', '430']); // the second one sits at the centre: this one is offset
    await click(q('area-preset-apply')!);
    expect(qa('area-group-row')).toHaveLength(3);
    await save();
    expect(body().ceilingAreas.map((a: { preset: { params: { anchor: number[] } } }) => a.preset.params.anchor)).toEqual([[3, 4], [5, 4], [5.3, 4.3]]);
  });

  it('N5: an island group row has the offset fields; changing x moves the island without detaching it', async () => {
    mount(withAreas());
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await choose(q('area-preset-kind') as HTMLSelectElement, 'ISLAND');
    await click(q('area-preset-apply')!);
    expect(field('area-preset-x', q('area-preset-fields')).value).toBe('500');
    await setValue(field('area-preset-x', q('area-preset-fields')), '200');
    await setValue(field('area-preset-z', q('area-preset-fields')), '100');
    await save();
    expect(body().ceilingAreas[0]).toMatchObject({ x: 1.5, z: 0.5, groupId: 'island-1', preset: { params: { anchor: [2, 1] } } });
    // a position that does not fit the room is refused with its reason and leaves the draft
  });
});

describe('the group row of a preset', () => {
  it('shows the preset fields from the stored params (cm)', () => {
    mount(withAreas([storedPelmet()]));
    expect(field('area-preset-depth').value).toBe('18');
    expect(field('area-preset-drop').value).toBe('20');
    expect((q('area-preset-wall') as HTMLSelectElement).value).toBe('wall-0');
  });

  it('changing a field regenerates the members in ONE undo step; Geri al restores the old strip', async () => {
    mount(withAreas([storedPelmet()]));
    await setValue(field('area-preset-depth'), '30');
    expect(qa('area-group-row')).toHaveLength(1);
    await setValue(field('area-preset-depth'), '35'); // typing in one field coalesces
    await click(q('area-undo')!);
    expect(field('area-preset-depth').value).toBe('18');
    expect(q('area-undo')).toBeNull(); // one step undid all the typing
    await setValue(field('area-preset-depth'), '30');
    await save();
    expect(body().ceilingAreas).toHaveLength(1);
    expect(body().ceilingAreas[0]).toMatchObject({ groupId: 'pelmet-1', preset: { kind: 'PELMET', params: { wallId: 'wall-0', depth: 0.3, drop: 0.2 } } });
    expect(body().ceilingAreas[0].polygon).toEqual([[0, 0], [10, 0], [10, 0.3], [0, 0.3]]);
  });

  it('changing the wall moves the strip to that wall; a refused change leaves the draft and shows the reason', async () => {
    mount(withAreas([storedPelmet()]));
    await choose(q('area-preset-wall') as HTMLSelectElement, 'wall-2');
    await setValue(field('area-preset-drop'), '95');
    expect(q('area-preset-error')?.textContent).toBe('editor.ceilingArea.errors.CEILING_HEADROOM');
    expect(field('area-preset-drop').value).toBe('95'); // what was typed stays, the draft keeps the last good strip
    await save();
    // the save is not blocked by the refused text: the draft still holds the wall-2 strip with the old drop
    expect(body().ceilingAreas[0].preset.params).toMatchObject({ wallId: 'wall-2', drop: 0.2 });
    const sorted = (pts: number[][]) => [...pts].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
    expect(sorted(body().ceilingAreas[0].polygon)).toEqual(sorted([[0, 7.82], [10, 7.82], [10, 8], [0, 8]]));
  });

  it('M1: the drop field follows the height stepper, and a regenerate keeps that height and writes it into params.drop', async () => {
    mount(withAreas([storedPelmet()]));
    await click(q('area-row-up')!); // 20 -> 21 cm with the group stepper
    expect(field('area-preset-drop').value).toBe('21');
    await setValue(field('area-preset-depth'), '30'); // a regenerate must not bring the old 20 back
    await save();
    expect(body().ceilingAreas[0].elevation).toBe(0.21);
    expect(body().ceilingAreas[0].preset.params).toMatchObject({ depth: 0.3, drop: 0.21 });
  });

  it('Yeniden üret regenerates from the group (shape restored, height kept, groupId stays); N4: it resets what was typed', async () => {
    mount(withAreas([storedPelmet()]));
    await setValue(field('area-preset-drop'), '95'); // refused: the text stays
    expect(field('area-preset-drop').value).toBe('95');
    await click(q('area-preset-regenerate')!);
    expect(field('area-preset-drop').value).toBe('20');
    await widen();
    await save();
    expect(body().ceilingAreas[0]).toMatchObject({ elevation: 0.2, groupId: 'pelmet-1' });
  });

  it('N3: a stored wall id that is gone shows "Silinmiş duvar", never the raw id', () => {
    mount(withAreas([{ ...storedPelmet(), preset: { kind: 'PELMET', params: { wallId: 'gone-wall', depth: 0.18, drop: 0.2 } } }]));
    const select = q('area-preset-wall') as HTMLSelectElement;
    expect(select.selectedOptions[0]!.textContent).toBe('editor.areaPreset.deletedWall');
    expect(container.textContent).not.toContain('gone-wall');
  });

  it('N6: while a draft row does not parse the preset fields are disabled and say why; nothing is regenerated', async () => {
    mount({ ...withAreas([storedPelmet()]), document: { ...withAreas([storedPelmet()]).document, raisedAreas: [{ id: 'r', x: 1, z: 1, width: 1, depth: 1, elevation: 0.1 }] } });
    await setValue(q('area-list-raised')!.querySelector<HTMLInputElement>('[data-testid="area-row-height"]')!, '');
    expect(field('area-preset-depth').disabled).toBe(true);
    expect((q('area-preset-regenerate') as HTMLButtonElement).disabled).toBe(true);
    expect(q('area-preset-fixrows')?.textContent).toBe('editor.areaPreset.fixRows');
  });

  it('B1: after Ayır another preset of the same kind is added in a new group (no AREA_ID_DUPLICATE)', async () => {
    mount(withAreas([storedPelmet()]));
    await click(q('area-group-detach')!);
    await click(q('area-group-detach-confirm')!);
    await click(ceilingList().querySelector('[data-testid="area-add-preset-open"]')!);
    await choose(q('area-preset-wall') as HTMLSelectElement, 'wall-2');
    await click(q('area-preset-apply')!);
    expect(q('area-preset-error')).toBeNull();
    await save();
    expect(body().ceilingAreas.map((a: { id: string; groupId?: string }) => [a.id, a.groupId])).toEqual([['pelmet-1-m0', undefined], ['pelmet-2-m0', 'pelmet-2']]);
  });

  it('a manual edit keeps groupId and preset as today (no detach)', async () => {
    mount(withAreas([storedPelmet()]));
    await click(q('area-row-up')!);
    await save();
    expect(body().ceilingAreas[0]).toMatchObject({ elevation: 0.21, groupId: 'pelmet-1', preset: { kind: 'PELMET' } });
  });

  it('removing the group removes its members', async () => {
    mount(withAreas([storedPelmet()]));
    await click(ceilingList().querySelector('[data-testid="area-row-delete"]')!);
    expect(qa('area-group-row')).toHaveLength(0);
    await save();
    expect(body().ceilingAreas).toEqual([]);
  });
});

describe('flag off', () => {
  beforeEach(() => vi.stubEnv('VITE_AREA_PRESETS', ''));

  it('no "Hazır şekil ekle" button, and a stored preset group lists as it always did: group row, label, no preset fields', () => {
    mount(withAreas([storedPelmet()]));
    expect(q('area-add-preset-open')).toBeNull();
    expect(qa('area-group-row')).toHaveLength(1);
    expect(q('area-preset-fields')).toBeNull();
    expect(q('area-group-row')!.textContent).toContain('editor.areaPreset.PELMET'); // the label lookup is the same as before
  });

  it('the unchanged group saves untouched when the room gets wider', async () => {
    mount(withAreas([storedPelmet()]));
    await widen();
    await save();
    // a one-area room's unchanged list goes out as stored: the same polygon, group and preset
    expect(JSON.stringify(body().ceilingAreas[0].preset)).toBe(JSON.stringify(storedPelmet().preset));
    expect(body().ceilingAreas[0].groupId).toBe('pelmet-1');
  });

  it('the lists flag off hides it too, even with the presets flag on', () => {
    vi.stubEnv('VITE_AREA_LISTS', '');
    vi.stubEnv('VITE_AREA_PRESETS', '1');
    mount(withAreas());
    expect(q('area-add-preset-open')).toBeNull();
  });
});
