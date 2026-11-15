// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedWalls, wallThicknessProfile, type DollhouseInput, type DollhouseSpace, type WallThicknessProfile } from '@keyif/scene-engine';
import { emptyScene, type RoomDocument } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { resetCatalogMemory } from '../catalogMemory';
import { useEditorStore, validateEditorScene } from '../editor.store';
import { surfaceRoom } from '../surfaceProducts.fixtures';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from '../designZones/designZones.store';
import { resetWallProfileForTests, useWallProfileStore } from '../wallProfile.store';
import { DesignWallsPanel } from './DesignWallsPanel';
import { createWallZone, issuesOfLayer, setNiche } from './designWallActions';
import { resetDesignWallEditForTests, useDesignWallEdit } from './designWalls.store';
import { resetWallThicknessEditForTests } from './wallThickness.store';

vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
  unobserve() {}
} as unknown as typeof ResizeObserver;

/** LV-8k-2 web: the wall field and panel under the room's wall profile. surfaceRoom is 3.2 x 3.6; its wall 1 (x = 3.2) has a neighbour at `d`. */
const walled = (thickness: Record<number, number> = {}): RoomDocument =>
  ({ ...surfaceRoom, walls: ['w0', 'w1', 'w2', 'w3'].map((id, i) => ({ id, ...(i in thickness ? { thickness: thickness[i] } : {}) })) }) as RoomDocument;
const space = (id: string, x: number, polygon: [number, number][]): DollhouseSpace => ({
  id, levelId: 'L0', kind: 'ROOM', roomType: null, x, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `r-${id}`, name: id, floorPolygon: polygon, ceilingHeight: 2.5, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
});
const profileOf = (room: RoomDocument, d: number | null): WallThicknessProfile => {
  const home: DollhouseInput = {
    levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }],
    spaces: [space('a', 0, room.floorPolygon as [number, number][]), ...(d === null ? [] : [space('b', 3.2 + d, [[0, 0], [3, 0], [3, 3.6], [0, 3.6]])])],
    connections: [],
  };
  return wallThicknessProfile({ spaceId: 'a', room, home, shared: sharedWalls(home) })!;
};

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
const ed = () => useEditorStore.getState();
const ui = () => useDesignWallEdit.getState();
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click());
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
};
const mountPanel = async () => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <DesignWallsPanel />
      </QueryClientProvider>,
    );
  });
  await settle();
};
const load = (room: RoomDocument) =>
  ed().load({ designId: 'd', roomId: 'room', name: 'd', version: 1, room, scene: emptyScene('r'), products: [], materialColorEnabled: true, designZonesEnabled: true, designWallsEnabled: true, wallThicknessEnabled: true });
const patches = () => vi.mocked(api).mock.calls.filter(([path, o]) => path === '/rooms/room' && (o as { method?: string } | undefined)?.method === 'PATCH');
const withProfile = (room: RoomDocument, d: number | null) => act(() => useWallProfileStore.getState().setProfile(profileOf(room, d)));

beforeEach(async () => {
  resetCatalogMemory();
  resetDesignZoneEditForTests();
  resetDesignWallEditForTests();
  resetWallThicknessEditForTests();
  resetWallProfileForTests();
  useDesignZoneEdit.setState({ snapOn: true });
  await i18n.changeLanguage('tr');
  window.localStorage.clear();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
  vi.stubEnv('VITE_WALL_THICKNESS', '1');
  vi.mocked(api).mockReset().mockResolvedValue({ items: [], page: 1, pageSize: 24, total: 0 } as never);
  useEditorStore.setState({ sheet: null, readOnly: false });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetWallProfileForTests();
  ed().load({ designId: 'x', roomId: 'x', name: 'x', version: 1, room: surfaceRoom, scene: emptyScene('x'), products: [] });
});

const input = () => q('wall-thickness-input') as HTMLInputElement;

describe('field states under a wall profile', () => {
  it('a free wall with a typed value: editable, the typed value, the 8k-1 hint and the typed niche cap', async () => {
    const room = walled({ 1: 0.3 });
    load(room);
    await withProfile(room, 0.45); // the neighbour is too far to merge
    act(() => ui().openPanel('w1'));
    await mountPanel();
    expect(input().value).toBe('30');
    expect(input().disabled).toBe(false);
    expect(q('wall-thickness-hint')).not.toBeNull();
    expect(q('wall-thickness-shared')).toBeNull();
    expect(q('wall-thickness-niche')!.textContent).toContain('Bu duvarda niş en çok 25 cm');
  });

  it('a free wall without a value: the default', async () => {
    const room = walled();
    load(room);
    await withProfile(room, 0.2);
    act(() => ui().openPanel('w0')); // the top wall has no neighbour
    await mountPanel();
    expect(input().value).toBe('10');
    expect(input().disabled).toBe(false);
    expect(q('wall-thickness-niche')!.textContent).toContain('en çok 8 cm');
  });

  it('a shared wall: read-only, the derived thickness, "Komşu odayla ortak duvar", niche limit 8 cm', async () => {
    const room = walled();
    load(room);
    await withProfile(room, 0.2);
    act(() => ui().openPanel('w1'));
    await mountPanel();
    expect(input().value).toBe('20');
    expect(input().disabled).toBe(true);
    expect(q('wall-thickness')!.textContent).toContain('Komşu odayla ortak duvar');
    expect(q('wall-thickness-shared')!.textContent).toContain('yaklaşık 20 cm');
    expect(q('wall-thickness-inactive')).toBeNull();
    expect(q('wall-thickness-hint')).toBeNull();
    expect(q('wall-thickness-niche')!.textContent).toContain('Ortak duvarda niş en çok 8 cm');
    expect((q('wall-thickness-default') as HTMLButtonElement).disabled).toBe(true);
    expect(patches()).toHaveLength(0);
  });

  it('a shared wall with a stored typed value: the value is said to be unused, the niche limit is still 8 cm, and "Varsayılan" still clears it', async () => {
    const room = walled({ 1: 0.4 });
    load(room);
    await withProfile(room, 0.2);
    act(() => ui().openPanel('w1'));
    await mountPanel();
    expect(input().value).toBe('20');
    expect(q('wall-thickness-inactive')!.textContent).toContain('Yazdığınız 40 cm, komşu oda varken kullanılmıyor');
    expect(q('wall-thickness-niche')!.textContent).toContain('en çok 8 cm');
    act(() => void createWallZone('w1', { u0: 0.5, u1: 1.5, y0: 0.4, y1: 2 }));
    await settle();
    expect(q('wall-niche-cap')!.textContent).toContain('En fazla 8 cm (duvar gövdesi 10 cm');
    expect((q('wall-thickness-default') as HTMLButtonElement).disabled).toBe(false);
    await click(q('wall-thickness-default'));
    await settle();
    expect(patches().at(-1)![1]).toMatchObject({ body: { wallThickness: [{ wallId: 'w1', thickness: null }] } });
  });

  it('no profile (standalone room, public share, failed fetch, unsaved outline edit): exactly the 8k-1 field, a typed value is editable and gives the typed cap', async () => {
    load(walled({ 1: 0.4 }));
    act(() => ui().openPanel('w1'));
    await mountPanel();
    expect(input().value).toBe('40');
    expect(input().disabled).toBe(false);
    expect(q('wall-thickness-shared')).toBeNull();
    expect(q('wall-thickness-niche')!.textContent).toContain('en çok 25 cm');
  });

  it('English texts exist', async () => {
    await i18n.changeLanguage('en');
    const room = walled({ 1: 0.4 });
    load(room);
    await withProfile(room, 0.2);
    act(() => ui().openPanel('w1'));
    await mountPanel();
    expect(q('wall-thickness')!.textContent).toContain('shared with the neighbouring room');
    expect(q('wall-thickness-inactive')!.textContent).toContain('40 cm');
    expect(q('wall-thickness-niche')!.textContent).toContain('shared wall can be at most 8 cm');
    await i18n.changeLanguage('tr');
  });

  it('the flag off: no field, with or without a profile', async () => {
    vi.stubEnv('VITE_WALL_THICKNESS', '');
    const room = walled({ 1: 0.4 });
    load(room);
    await withProfile(room, 0.2);
    act(() => ui().openPanel('w1'));
    await mountPanel();
    expect(q('design-walls-panel')).not.toBeNull();
    expect(q('wall-thickness')).toBeNull();
    expect(ed().room!.walls![1]).toEqual({ id: 'w1', thickness: 0.4 });
  });
});

describe('niche validation under a wall profile (stored deeper niche, new niche, save gate)', () => {
  const validate = () => validateEditorScene(ed().room!, ed().scene!, ed().products, ed().validationBaseline, ed().surfaceValidationBaseline, ed().customFurnitureBaseline);
  const blocks = () => validate().issues.filter((i) => i.code === 'WALL_ZONE_NICHE_TOO_DEEP');

  it('a new 20 cm niche on a shared wall with a 40 cm typed value is refused live (BLOCK) and by the save gate; on a free wall it is accepted', async () => {
    const room = walled({ 1: 0.4, 3: 0.4 });
    load(room);
    await withProfile(room, 0.2);
    act(() => ui().openPanel('w1'));
    await mountPanel();
    const shared = createWallZone('w1', { u0: 0.5, u1: 1.5, y0: 0.4, y1: 2 })!;
    act(() => void setNiche(shared, 20));
    await settle();
    expect(issuesOfLayer(ed().scene!.designZones!).find((i) => i.code === 'WALL_ZONE_NICHE_TOO_DEEP')).toMatchObject({ severity: 'BLOCK', details: { max: 0.08 } });
    expect(blocks().map((i) => i.severity)).toEqual(['BLOCK']);
    // without the profile the 8k-1 cap (0.25) lets it through: the hazard this part closes
    act(() => useWallProfileStore.getState().setProfile(null));
    expect(blocks()).toEqual([]);
    // a free wall (3) keeps its typed cap even with the profile
    await withProfile(room, 0.2);
    act(() => void setNiche(shared, null));
    const free = createWallZone('w3', { u0: 0.5, u1: 1.5, y0: 0.4, y1: 2 })!;
    act(() => void setNiche(free, 20));
    await settle();
    expect(issuesOfLayer(ed().scene!.designZones!).filter((i) => i.code === 'WALL_ZONE_NICHE_TOO_DEEP')).toEqual([]);
  });

  it('a stored deeper niche on a wall that became shared is a WARNING (drawn at the cap), never deleted, and the room edit is not blocked', async () => {
    const room = walled({ 1: 0.4 });
    load(room);
    act(() => ui().openPanel('w1'));
    await mountPanel();
    act(() => void setNiche(createWallZone('w1', { u0: 0.5, u1: 1.5, y0: 0.4, y1: 2 })!, 20));
    await settle();
    // the stored layer (baseline) already has it: a neighbour arrives
    act(() => useEditorStore.setState({ designZonesBaseline: ed().scene!.designZones }));
    await withProfile(room, 0.2);
    const issues = issuesOfLayer(ed().scene!.designZones!).filter((i) => i.code === 'WALL_ZONE_NICHE_TOO_DEEP');
    expect(issues.map((i) => i.severity)).toEqual(['WARNING']);
    // the save gate: a stored 0.23 niche on a now-shared wall only warns, so saving unrelated edits is never trapped
    const gate = () => validateEditorScene(ed().room!, ed().scene!, ed().products, ed().validationBaseline, ed().surfaceValidationBaseline, ed().customFurnitureBaseline).issues.filter((i) => i.code === 'WALL_ZONE_NICHE_TOO_DEEP');
    expect(gate().map((i) => i.severity)).toEqual(['WARNING']);
    expect(ed().scene!.designZones).toHaveLength(1);
    expect((ed().scene!.designZones![0] as { niche?: number }).niche).toBe(0.2);
  });

  it('the stored 0.23 niche on a now-shared wall only warns; changing it to a deeper one there (or adding a new one) is a BLOCK', async () => {
    const room = walled({ 1: 0.4 });
    load(room);
    act(() => ui().openPanel('w1'));
    await mountPanel();
    const id = createWallZone('w1', { u0: 0.5, u1: 1.5, y0: 0.4, y1: 2 })!;
    act(() => void setNiche(id, 23));
    await settle();
    act(() => useEditorStore.setState({ designZonesBaseline: ed().scene!.designZones }));
    await withProfile(room, 0.2);
    const gate = () => validateEditorScene(ed().room!, ed().scene!, ed().products, ed().validationBaseline, ed().surfaceValidationBaseline, ed().customFurnitureBaseline).issues.filter((i) => i.code === 'WALL_ZONE_NICHE_TOO_DEEP');
    expect(gate().map((i) => i.severity)).toEqual(['WARNING']);
    act(() => void setNiche(id, 24)); // changed: a deeper niche on the shared wall
    await settle();
    expect(gate().map((i) => i.severity)).toEqual(['BLOCK']);
    act(() => void setNiche(id, 23));
    const added = createWallZone('w1', { u0: 2, u1: 3, y0: 0.4, y1: 2 })!;
    act(() => void setNiche(added, 15)); // a new niche
    await settle();
    expect(gate().map((i) => i.severity).sort()).toEqual(['BLOCK', 'WARNING']);
  });
});
