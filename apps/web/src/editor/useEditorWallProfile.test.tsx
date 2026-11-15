// @vitest-environment jsdom
import { act, useEffect, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CostSummary, WallThicknessProfile } from '@keyif/scene-engine';
import { RoomDocumentSchema, type Vec2 } from '@keyif/scene-schema';
import type { HomeDetail } from '../rooms/homes.api';
import { useEditorWallProfile, WallProfileSync } from './useEditorWallProfile';
import { useEditorStore } from './editor.store';
import { homeSpace, rect } from './homeStairsTestKit';
import { resetWallProfileForTests, useWallProfileStore } from './wallProfile.store';

// A plain function behind the spy (as `useEditorHomeStairs.test.tsx`): the spy only counts calls.
const home = vi.hoisted(() => ({ calls: [] as string[], reply: (() => Promise.resolve(undefined)) as () => Promise<unknown> }));
vi.mock('../api/client', () => ({ api: (path: string) => { home.calls.push(path); return home.reply(); }, isApiError: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The home: room `a` (4 x 3) and `b` whose left inner face is `d` metres right of a's right inner face. */
const homeWith = (d: number | null, updatedAt = '2026-11-15T00:00:00.000Z'): HomeDetail => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '2026-11-15T00:00:00.000Z', updatedAt,
  levels: [{ id: 'L0', name: 'Zemin', elevation: 0, sortOrder: 0 }],
  spaces: [homeSpace('a', 'L0', { polygon: rect(4, 3) }), ...(d === null ? [] : [homeSpace('b', 'L0', { polygon: rect(3, 3), x: 4 + d })])],
  connections: [],
});
const roomDoc = (polygon: Vec2[] = rect(4, 3), typed: Record<number, number> = {}) =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.6, floorPolygon: polygon,
    walls: polygon.map((_, i) => ({ id: `w${i}`, ...(typed[i] !== undefined ? { thickness: typed[i] } : {}) })),
  });

let root: Root;
let qc: QueryClient;
let latest: WallThicknessProfile | null;
function Probe() {
  const profile = useEditorWallProfile();
  useEffect(() => { latest = profile; });
  return null;
}
async function mount(roomView: Record<string, unknown> | null, live = roomDoc(), element: ReactElement = <Probe />) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  if (roomView) qc.setQueryData(['room', 'r1'], { id: 'r1', ...roomView });
  useEditorStore.setState({ roomId: 'r1', room: live });
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<QueryClientProvider client={qc}>{element}</QueryClientProvider>));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
}

beforeEach(() => {
  home.calls = [];
  latest = null;
  resetWallProfileForTests();
  useEditorStore.setState({ publicCost: null });
});
afterEach(async () => { await act(async () => root.unmount()); qc.clear(); document.body.innerHTML = ''; });

describe('useEditorWallProfile (LV-8k-2)', () => {
  it('a neighbour 0.2 m away: the right wall is shared, with the derived thickness and the typed value inactive', async () => {
    home.reply = () => Promise.resolve(homeWith(0.2));
    await mount({ homeId: 'h1', spaceId: 'a' }, roomDoc(rect(4, 3), { 1: 0.4 }));
    expect(home.calls).toContain('/homes/h1');
    expect(latest!.walls.map((w) => w.shared)).toEqual([false, true, false, false]);
    expect(latest!.walls[1]).toMatchObject({ source: 'SHARED', typed: 0.4, inactiveTyped: true });
    expect(latest!.walls[1]!.derived).toBeCloseTo(0.2, 6);
  });

  it('no profile: a standalone room (no request), a failed fetch, a space the home does not hold', async () => {
    await mount({ homeId: null, spaceId: null });
    expect(home.calls).not.toContain('/homes/h1');
    expect(latest).toBeNull();
    await act(async () => root.unmount());
    home.reply = () => Promise.reject({ status: 500 });
    await mount({ homeId: 'h1', spaceId: 'a' });
    expect(latest).toBeNull();
    await act(async () => root.unmount());
    home.reply = () => Promise.reject({ status: 403 });
    await mount({ homeId: 'h1', spaceId: 'a' });
    expect(latest).toBeNull();
    await act(async () => root.unmount());
    home.reply = () => Promise.resolve(homeWith(0.2));
    await mount({ homeId: 'h1', spaceId: 'nope' });
    expect(latest).toBeNull();
  });

  it('the public share view sends no request and has no profile, even with the room in the cache', async () => {
    home.reply = () => Promise.resolve(homeWith(0.2));
    useEditorStore.setState({ publicCost: {} as CostSummary });
    await mount({ homeId: 'h1', spaceId: 'a' });
    expect(home.calls).toEqual([]);
    expect(latest).toBeNull();
  });

  it('stale frame: while the home stores another polygon than the editor shows (an unsaved outline edit) there is no profile; it is back once they agree', async () => {
    home.reply = () => Promise.resolve(homeWith(0.2));
    await mount({ homeId: 'h1', spaceId: 'a' }, roomDoc(rect(4, 3.5)));
    expect(latest).toBeNull();
    await act(async () => { useEditorStore.setState({ room: roomDoc(rect(4, 3)) }); });
    expect(latest!.walls[1]!.shared).toBe(true);
    await act(async () => { useEditorStore.setState({ room: roomDoc(rect(4, 3.2)) }); });
    expect(latest).toBeNull();
  });

  it('a wall thickness PATCH (the live room changes) refreshes the typed value', async () => {
    home.reply = () => Promise.resolve(homeWith(null));
    await mount({ homeId: 'h1', spaceId: 'a' }, roomDoc(rect(4, 3), { 0: 0.25 }));
    expect(latest!.walls[0]).toMatchObject({ typed: 0.25, source: 'TYPED', shared: false });
    await act(async () => { useEditorStore.setState({ room: roomDoc(rect(4, 3), { 0: 0.3 }) }); });
    expect(latest!.walls[0]).toMatchObject({ typed: 0.3, effective: 0.3 });
  });

  it('the store keeps the SAME profile object while a recompute is equal (a refetch that changed nothing), and replaces it when the content changes', async () => {
    home.reply = () => Promise.resolve(homeWith(0.2));
    await mount({ homeId: 'h1', spaceId: 'a' }, roomDoc(rect(4, 3), { 1: 0.4 }), <WallProfileSync />);
    const first = useWallProfileStore.getState().profile!;
    expect(first.walls[1]!.shared).toBe(true);
    home.reply = () => Promise.resolve(homeWith(0.2, '2026-11-15T01:00:00.000Z'));
    await act(async () => { await qc.invalidateQueries({ queryKey: ['homes', 'h1'] }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(home.calls.filter((c) => c === '/homes/h1')).toHaveLength(2);
    expect(useWallProfileStore.getState().profile).toBe(first);
    await act(async () => { useEditorStore.setState({ room: roomDoc(rect(4, 3), { 1: 0.5 }) }); });
    expect(useWallProfileStore.getState().profile).not.toBe(first);
    expect(useWallProfileStore.getState().profile!.walls[1]).toMatchObject({ typed: 0.5, shared: true });
  });

  it('the neighbour leaves at the next home refetch: the typed value is active again', async () => {
    home.reply = () => Promise.resolve(homeWith(0.2));
    await mount({ homeId: 'h1', spaceId: 'a' }, roomDoc(rect(4, 3), { 1: 0.4 }));
    expect(latest!.walls[1]!.inactiveTyped).toBe(true);
    home.reply = () => Promise.resolve(homeWith(2, '2026-11-15T01:00:00.000Z'));
    await act(async () => { await qc.invalidateQueries({ queryKey: ['homes', 'h1'] }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(latest!.walls[1]).toMatchObject({ shared: false, source: 'TYPED', effective: 0.4, inactiveTyped: false });
  });

  it('WallProfileSync publishes the profile to the store and clears it on unmount; it renders nothing without a query client', async () => {
    home.reply = () => Promise.resolve(homeWith(0.2));
    await mount({ homeId: 'h1', spaceId: 'a' }, roomDoc(rect(4, 3), { 1: 0.4 }), <WallProfileSync />);
    expect(useWallProfileStore.getState().profile!.walls[1]!.shared).toBe(true);
    await act(async () => root.unmount());
    expect(useWallProfileStore.getState().profile).toBeNull();
    const bare = createRoot(document.createElement('div'));
    await act(async () => bare.render(<WallProfileSync />));
    await act(async () => bare.unmount());
    root = createRoot(document.createElement('div')); // afterEach unmounts it
  });
});
