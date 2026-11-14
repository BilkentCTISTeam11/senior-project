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

describe('LV-8b step 2: ceiling rings and the shapes marker', () => {
  const CRING: CeilingArea = { id: 'cr', x: 1, z: 1, width: 4, depth: 3, elevation: 0.3, polygon: [[1, 1], [5, 1], [5, 4], [1, 4]], holes: [[[2, 2], [2, 3], [4, 3], [4, 2]]] };
  const plainCeiling: CeilingArea = { id: 'pc', x: 1, z: 1, width: 2, depth: 2, elevation: 0.2 };
  const edit = async (cm: string) => {
    const input = q('area-list-ceiling')!.querySelector<HTMLInputElement>('[data-testid="area-row-height"]')!;
    setValue(input, cm);
    await save();
  };

  it('a ceiling ring row shows its hint, is saved with its holes and the marker 3', async () => {
    mount(doc([], [CRING]));
    expect(q('area-row-ring')?.textContent).toContain('editor.areaList.ringHint');
    expect(q('area-row-scanned')).toBeNull();
    await edit('25');
    expect(body().shapes).toBe(3);
    expect(body().ceilingAreas[0]).toMatchObject({ id: 'cr', elevation: 0.25, holes: CRING.holes, polygon: CRING.polygon });
  });

  it('with the ring gate on (flag) the marker is 3 even without a ring in the draft', async () => {
    vi.stubEnv('VITE_CEILING_HOLES', '1');
    mount(doc([], [plainCeiling]));
    await edit('25');
    expect(body().shapes).toBe(3);
  });

  it('a room without a ceiling ring keeps shapes: 2 (an 8a-compatible payload)', async () => {
    mount(doc([], [plainCeiling]));
    await edit('25');
    expect(body().shapes).toBe(2);
    expect(body().ceilingAreas[0]).not.toHaveProperty('holes');
  });
});
