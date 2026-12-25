// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CeilingArea, RaisedArea, RoomDocument, Vec2 } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { ApiError, api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { refreshRoom } from '../refreshRoom';
import { item, resetStore } from '../roomHeight.testFixtures';
import { DimensionsTab } from './DimensionsTab';

/**
 * PRO-V2-14: the form shows whole centimetres, a room may hold millimetres. A field nobody changed is not sent, or is sent as it is
 * stored; the text on the screen is never read back as the size of the room.
 */
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RECT: Vec2[] = [[0, 0], [3.855, 0], [3.855, 2.998], [0, 2.998]];
const FREE: Vec2[] = [[0, 0], [3.855, 0], [3.123, 2.998], [0, 2.998]];
const documentOf = (floorPolygon: Vec2[], extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.753,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...extra,
});
const viewOf = (document: RoomDocument, extra: Partial<RoomView> = {}): RoomView => ({
  designCount: 1, id: 'room', name: 'Salon', source: document.source, area: 11.5, ceilingHeight: document.ceilingHeight,
  updatedAt: '2026-12-25T00:00:00Z', document, ...extra,
});

let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
/** The room the API holds. */
let onServer: RoomDocument;
const flush = (ms = 10) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const setValue = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const numbers = () => [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
const nameInput = () => container.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
const field = (label: string) => [...container.querySelectorAll('label')].find((l) => l.textContent?.includes(label))!.querySelector('input')
  ?? document.getElementById([...container.querySelectorAll('label')].find((l) => l.textContent?.includes(label))!.htmlFor) as HTMLInputElement;
const save = async () => { act(() => container.querySelector<HTMLButtonElement>('[data-testid="room-save"]')!.click()); await flush(); };
const bodyOf = (call = 0) => vi.mocked(api).mock.calls[call]![1]!.body as Record<string, unknown>;

/** The tab on a room, with an API that stores what is sent and keeps the rest, as the server does. */
function mount(document: RoomDocument, items = [] as Parameters<typeof resetStore>[0]) {
  const view = viewOf(document);
  onServer = document;
  vi.mocked(api).mockReset().mockImplementation(async (_path, options) => {
    const { name, baseUpdatedAt: _base, wallIds: _ids, ...sent } = options!.body as Record<string, unknown>;
    const next = { ...onServer, ...JSON.parse(JSON.stringify(sent)) } as RoomDocument;
    if (!next.ceilingFrame) delete next.ceilingFrame;
    return viewOf(next, { updatedAt: '2026-12-25T00:00:01Z', ...(name ? { name: name as string } : {}) });
  });
  resetStore(items, document);
  qc = new QueryClient();
  qc.setQueryData(['room', 'room'], view);
  container = window.document.createElement('div');
  window.document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>);
  });
}
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  window.document.body.innerHTML = '';
  vi.unstubAllEnvs();
});

const PURE_RENAME = { name: 'Yeni ad', baseUpdatedAt: '2026-12-25T00:00:00Z' };
const defined = (body: Record<string, unknown>) => JSON.parse(JSON.stringify(body)) as Record<string, unknown>;

describe('only the name was changed', () => {
  it('a rectangle of 3855 x 2998 mm, 2753 mm high, goes out as a rename and keeps its size', async () => {
    mount(documentOf(RECT));
    expect(numbers().map((i) => i.value)).toEqual(['386', '300', '275']);
    setValue(nameInput(), 'Yeni ad');
    await save();
    expect(defined(bodyOf())).toEqual(PURE_RENAME);
    expect(useEditorStore.getState().room!.floorPolygon).toEqual(RECT);
    expect(useEditorStore.getState().room!.ceilingHeight).toBe(2.753);
  });

  it('a free-form room goes out as a rename', async () => {
    mount(documentOf(FREE));
    setValue(nameInput(), 'Yeni ad');
    await save();
    expect(defined(bodyOf())).toEqual(PURE_RENAME);
  });

  it('walking through the wall fields of a free-form room without typing changes nothing', async () => {
    mount(documentOf(FREE));
    for (const input of numbers().slice(0, FREE.length)) {
      act(() => { input.focus(); });
      act(() => { input.blur(); });
    }
    setValue(nameInput(), 'Yeni ad');
    await save();
    expect(defined(bodyOf())).toEqual(PURE_RENAME);
  });

  it('a scanned room with wall ids, wall colours and stored areas goes out as a rename', async () => {
    const raised: RaisedArea = { id: 'r', x: 0.013, z: 0.027, width: 1.234, depth: 0.996, elevation: 0.153 };
    const dropped: CeilingArea = { id: 'c', x: 1.503, z: 1.007, width: 1.004, depth: 1.002, elevation: 0.147, transition: { kind: 'CHAMFER', run: 0.104 } };
    mount(documentOf(RECT, {
      source: 'CAPTURE', originClass: 'A', walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
      surfaceColors: { walls: [{ wallIndex: 0, colorHex: '#1122aa' }] }, raisedAreas: [raised], ceilingAreas: [dropped],
    }));
    setValue(nameInput(), 'Yeni ad');
    await save();
    expect(defined(bodyOf())).toEqual(PURE_RENAME);
    expect(useEditorStore.getState().room!.surfaceColors).toEqual({ walls: [{ wallIndex: 0, colorHex: '#1122aa' }] });
  });

  it('a stored ceiling frame, a stored step line and a list of areas do not go out with the name', async () => {
    const frame = { width: 0.304, elevation: 0.153, transition: { kind: 'FULL' as const } };
    const split = { a: [3.855, 0] as Vec2, b: [0, 2.998] as Vec2, side: 1 as const };
    const step: CeilingArea = { id: 's', x: 0, z: 0, width: 3.855, depth: 2.998, elevation: 0.153, polygon: [[0, 2.998], [0, 0], [3.855, 0]], split };
    const several: RaisedArea[] = [0, 1].map((i) => ({ id: `r${i}`, x: 0.003 + i * 1.5, z: 0, width: 1.004, depth: 1, elevation: 0.153 }));
    for (const extra of [{ ceilingFrame: frame }, { ceilingAreas: [step] }, { raisedAreas: several }] as Partial<RoomDocument>[]) {
      mount(documentOf(RECT, extra));
      setValue(nameInput(), 'Yeni ad');
      await save();
      expect(defined(bodyOf())).toEqual(PURE_RENAME);
      act(() => root.unmount());
      window.document.body.innerHTML = '';
    }
    mount(documentOf(RECT));
  });

  it('furniture standing flush with the far wall stays valid', async () => {
    // 3853 mm wide: read back as 385 cm the wall would come 3 mm into the wardrobe standing against it.
    const flush = item('w', 'wardrobe', { position: { x: 3.853 - 0.3, y: 0, z: 1.5 }, rotationY: -Math.PI / 2 });
    mount(documentOf([[0, 0], [3.853, 0], [3.853, 2.998], [0, 2.998]]), [flush]);
    setValue(nameInput(), 'Yeni ad');
    await save();
    expect(api).toHaveBeenCalledTimes(1);
    expect(defined(bodyOf())).toEqual(PURE_RENAME);
    expect(useEditorStore.getState().validation?.ok ?? true).toBe(true);
  });
});

describe('nothing was changed', () => {
  it('sends nothing and says that the sizes are saved', async () => {
    mount(documentOf(RECT));
    await save();
    expect(api).not.toHaveBeenCalled();
    expect(container.textContent).toContain('editor.dimensionsSaved');
  });
});

describe('one field was changed', () => {
  it('the width: the depth and the ceiling keep their millimetres', async () => {
    mount(documentOf(RECT));
    setValue(numbers()[0]!, '400');
    await save();
    expect(bodyOf().floorPolygon).toEqual([[0, 0], [4, 0], [4, 2.998], [0, 2.998]]);
    expect(defined(bodyOf())).not.toHaveProperty('ceilingHeight');
  });

  it('the ceiling: the outline and the wall ids stay out of the request', async () => {
    mount(documentOf(RECT, { walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] }));
    setValue(numbers()[2]!, '260');
    await save();
    expect(defined(bodyOf())).toEqual({ ceilingHeight: 2.6, baseUpdatedAt: '2026-12-25T00:00:00Z' });
  });

  it('a change of less than half a centimetre is a change', async () => {
    mount(documentOf(RECT));
    setValue(numbers()[2]!, '275.4');
    await save();
    expect(bodyOf().ceilingHeight).toBeCloseTo(2.754, 9);
  });

  it('a value typed and put back to what was shown is not a change', async () => {
    mount(documentOf(RECT));
    setValue(numbers()[0]!, '400');
    setValue(numbers()[0]!, '386');
    setValue(nameInput(), 'Yeni ad');
    await save();
    expect(defined(bodyOf())).toEqual(PURE_RENAME);
  });

  it('one wall of a free-form room: every corner but the moved one stays', async () => {
    mount(documentOf(FREE));
    const input = numbers()[0]!;
    setValue(input, '400');
    act(() => { input.focus(); });
    act(() => { input.blur(); });
    await save();
    expect(bodyOf().floorPolygon).toEqual([[0, 0], [4, 0], [3.123, 2.998], [0, 2.998]]);
    expect(defined(bodyOf())).not.toHaveProperty('ceilingHeight');
  });

  it('a second save after the first sends only what was changed since', async () => {
    mount(documentOf(RECT));
    setValue(numbers()[0]!, '400.3');
    await save();
    expect(numbers()[0]!.value).toBe('400');
    setValue(nameInput(), 'Yeni ad');
    await save();
    expect(defined(bodyOf(1))).toEqual({ name: 'Yeni ad', baseUpdatedAt: '2026-12-25T00:00:01Z' });
  });

  it('after a conflict an untouched ceiling follows the fresh room and is not sent back', async () => {
    mount(documentOf(RECT));
    const fresh = viewOf(documentOf(RECT, { ceilingHeight: 3.002 }), { updatedAt: '2026-12-25T00:00:05Z' });
    vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' })).mockResolvedValueOnce(fresh);
    setValue(numbers()[0]!, '400');
    await save();
    expect(numbers().map((i) => i.value)).toEqual(['400', '300', '300']);
    await save();
    expect(defined(bodyOf(2))).toMatchObject({ floorPolygon: [[0, 0], [4, 0], [4, 2.998], [0, 2.998]], baseUpdatedAt: '2026-12-25T00:00:05Z' });
    expect(defined(bodyOf(2))).not.toHaveProperty('ceilingHeight');
  });
});

describe('after a conflict', () => {
  it('an area nobody edited follows the fresh room', async () => {
    const raised: RaisedArea = { id: 'r', x: 0.013, z: 0.027, width: 1.234, depth: 0.996, elevation: 0.153 };
    mount(documentOf(RECT, { raisedAreas: [raised] }));
    const fresh = viewOf(documentOf(RECT, { raisedAreas: [{ ...raised, elevation: 0.302 }] }), { updatedAt: '2026-12-25T00:00:05Z' });
    vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' })).mockResolvedValueOnce(fresh);
    setValue(nameInput(), 'Yeni ad');
    await save();
    expect(field('editor.raisedArea.elevation').value).toBe('30');
    await save();
    expect(defined(bodyOf(2))).toEqual({ name: 'Yeni ad', baseUpdatedAt: '2026-12-25T00:00:05Z' });
  });
});

/** Another save of this page was refused because another device had changed the room, and the newer room was taken in. */
describe('the room was changed on another device and reloaded here', () => {
  const RELOADED = '2026-12-25T00:00:05Z';
  const raised: RaisedArea = { id: 'r', x: 0.013, z: 0.027, width: 1.234, depth: 0.996, elevation: 0.153 };
  const dropped: CeilingArea = { id: 'c', x: 0.503, z: 0.507, width: 1.004, depth: 1.002, elevation: 0.147 };
  const reload = async (extra: Partial<RoomDocument>) => {
    onServer = documentOf(RECT, extra);
    vi.mocked(api).mockResolvedValueOnce(viewOf(onServer, { updatedAt: RELOADED }));
    await act(async () => { await refreshRoom(qc, 'room'); });
    vi.mocked(api).mockClear();
  };
  const rename = async () => { setValue(nameInput(), 'Yeni ad'); await save(); return defined(bodyOf()); };

  it('the old heights do not go out with a new name', async () => {
    mount(documentOf(RECT, { raisedAreas: [raised], ceilingAreas: [dropped] }));
    await reload({ raisedAreas: [{ ...raised, elevation: 0.302 }], ceilingAreas: [{ ...dropped, elevation: 0.253 }] });
    expect(field('editor.raisedArea.elevation').value).toBe('30');
    expect(field('editor.ceilingArea.elevation').value).toBe('25');
    expect(await rename()).toEqual({ name: 'Yeni ad', baseUpdatedAt: RELOADED });
  });

  it('areas added there survive a rename', async () => {
    mount(documentOf(RECT));
    await reload({ raisedAreas: [raised], ceilingAreas: [dropped] });
    expect(await rename()).toEqual({ name: 'Yeni ad', baseUpdatedAt: RELOADED });
    expect(useEditorStore.getState().room).toMatchObject({ raisedAreas: [raised], ceilingAreas: [dropped] });
  });

  it('an area removed there does not come back with a rename', async () => {
    mount(documentOf(RECT, { raisedAreas: [raised], ceilingFrame: { width: 0.304, elevation: 0.153 } }));
    await reload({});
    expect(await rename()).toEqual({ name: 'Yeni ad', baseUpdatedAt: RELOADED });
  });

  it('an edited draft stays, and the section nobody edited follows the room', async () => {
    mount(documentOf(RECT, { raisedAreas: [raised], ceilingAreas: [dropped] }));
    setValue(field('editor.raisedArea.elevation'), '20');
    await reload({ raisedAreas: [{ ...raised, elevation: 0.302 }], ceilingAreas: [{ ...dropped, elevation: 0.253 }] });
    expect(field('editor.raisedArea.elevation').value).toBe('20');
    await save();
    expect(defined(bodyOf())).toEqual({
      baseUpdatedAt: RELOADED, raisedAreas: [{ ...raised, elevation: 0.2, split: null }], ceilingAreas: [{ ...dropped, elevation: 0.253, transition: null }], ceilingFrame: null,
    });
  });

  it('a height typed and put back to what was shown is not an edit', async () => {
    mount(documentOf(RECT, { raisedAreas: [raised], ceilingAreas: [dropped] }));
    for (const label of ['editor.raisedArea.elevation', 'editor.ceilingArea.elevation']) {
      const input = field(label);
      const before = input.value;
      setValue(input, '99');
      setValue(field(label), before);
    }
    await reload({ raisedAreas: [{ ...raised, elevation: 0.302 }], ceilingAreas: [{ ...dropped, elevation: 0.253 }] });
    expect(await rename()).toEqual({ name: 'Yeni ad', baseUpdatedAt: RELOADED });
  });

  it('a removed area stays removed', async () => {
    mount(documentOf(RECT, { ceilingAreas: [dropped] }));
    act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'editor.ceilingArea.remove')!.click());
    await reload({ ceilingAreas: [{ ...dropped, elevation: 0.253 }] });
    await save();
    expect(bodyOf().ceilingAreas).toEqual([]);
  });
});

describe('one number of a stored area was changed', () => {
  const dropped: CeilingArea = { id: 'c', x: 0.503, z: 0.507, width: 1.004, depth: 1.002, elevation: 0.147 };

  it('dropped ceiling rectangle: the other four numbers stay', async () => {
    mount(documentOf(RECT, { ceilingAreas: [dropped] }));
    setValue(field('editor.ceilingArea.elevation'), '20');
    await save();
    expect(bodyOf().ceilingAreas).toEqual([{ ...dropped, elevation: 0.2, transition: null }]);
    expect(defined(bodyOf())).not.toHaveProperty('floorPolygon');
  });

  it('ceiling frame: the border width stays when the drop is changed', async () => {
    mount(documentOf(RECT, { ceilingFrame: { width: 0.304, elevation: 0.153 } }));
    setValue(field('editor.ceilingFrame.elevation'), '20');
    await save();
    expect(bodyOf().ceilingFrame).toEqual({ width: 0.304, elevation: 0.2, transition: null });
  });

  it('ceiling step: its height stays when the room gets wider', async () => {
    const split = { a: [2, 0] as Vec2, b: [0, 2.998] as Vec2, side: 1 as const };
    const step: CeilingArea = { id: 's', x: 0, z: 0, width: 2, depth: 2.998, elevation: 0.153, polygon: [[0, 0], [2, 0], [0, 2.998]], split };
    mount(documentOf(RECT, { ceilingAreas: [step] }));
    setValue(numbers()[0]!, '400');
    await save();
    expect(bodyOf().ceilingAreas).toMatchObject([{ id: 's', elevation: 0.153, split }]);
  });

  it('raised area: the other four numbers stay', async () => {
    const raised: RaisedArea = { id: 'r', x: 0.013, z: 0.027, width: 1.234, depth: 0.996, elevation: 0.153 };
    mount(documentOf(RECT, { raisedAreas: [raised] }));
    setValue(field('editor.raisedArea.elevation'), '20');
    await save();
    expect(bodyOf().raisedAreas).toEqual([{ ...raised, elevation: 0.2, split: null }]);
  });
});
