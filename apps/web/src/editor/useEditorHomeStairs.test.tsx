// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_ROOM_STAIR_VIEW, type RoomStairView } from '@keyif/scene-engine';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import type { CostSummary } from '@keyif/scene-engine';
import { editorHomeStairsCacheSize, resetEditorHomeStairsCache, useEditorHomeStairs } from './useEditorHomeStairs';
import { useEditorStore } from './editor.store';
import { rect, STRAIGHT, testHome } from './homeStairsTestKit';

// A plain function behind the spy: the spy only counts calls (vitest keeps every rejection a mock returns).
const home = vi.hoisted(() => ({ calls: [] as string[], reply: (() => Promise.resolve(undefined)) as () => Promise<unknown> }));
vi.mock('../api/client', () => ({ api: (path: string) => { home.calls.push(path); return home.reply(); }, isApiError: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roomDoc = (polygon = rect(3, 3)) =>
  RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.6, floorPolygon: polygon });

let root: Root;
let qc: QueryClient;
let latest: RoomStairView;
function Probe() {
  const view = useEditorHomeStairs();
  useEffect(() => { latest = view; });
  return null;
}
async function mount(roomView: Record<string, unknown> | null, livePolygon = rect(3, 3), settle = true) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  if (roomView) qc.setQueryData(['room', 'r1'], { id: 'r1', ...roomView });
  useEditorStore.setState({ roomId: 'r1', room: roomDoc(livePolygon) });
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<QueryClientProvider client={qc}><Probe /></QueryClientProvider>));
  // The query resolves, then the view is computed in a timer after the paint.
  if (settle) await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
}
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeEach(() => {
  home.calls = [];
  resetEditorHomeStairsCache();
  useEditorStore.setState({ publicCost: null });
});
afterEach(async () => { await act(async () => root.unmount()); qc.clear(); document.body.innerHTML = ''; });

describe('useEditorHomeStairs (P3-6i)', () => {
  it('a room without a home fetches nothing and has no stairs', async () => {
    await mount({ homeId: null, spaceId: null });
    expect(home.calls).toEqual([]);
    expect(latest).toBe(EMPTY_ROOM_STAIR_VIEW);
  });

  it('a failed home fetch means no stairs, asked once (no retry), and never throws', async () => {
    home.reply = () => Promise.reject({ status: 500 });
    await mount({ homeId: 'h1', spaceId: 'b' });
    expect(home.calls).toEqual(['/homes/h1']);
  });

  it('a home with a stair gives the upper room its stair, guard-less role and the stairwell ring', async () => {
    home.reply = () => Promise.resolve(testHome());
    await mount({ homeId: 'h1', spaceId: 'b' });
    expect(latest.stairs.map((s) => s.role)).toEqual(['upper']);
    expect(latest.floorRings).toHaveLength(1);
    expect(latest.frame.position).toEqual([0, -2.8, 0]);
    expect(latest.planStairs.map((p) => p.role)).toEqual(['down']);
  });

  it('the lower room gets the stair and a ceiling ring', async () => {
    home.reply = () => Promise.resolve(testHome());
    await mount({ homeId: 'h1', spaceId: 'a' }, rect(4, 3));
    expect(latest.stairs.map((s) => s.role)).toEqual(['lower']);
    expect(latest.ceilingRings).toHaveLength(1);
    expect(latest.floorRings).toHaveLength(0);
  });

  it('stale frame: the home stores another polygon than the editor shows, so nothing is drawn; it draws again once they agree', async () => {
    home.reply = () => Promise.resolve(testHome());
    await mount({ homeId: 'h1', spaceId: 'b' }, rect(3, 3.5));
    expect(latest).toBe(EMPTY_ROOM_STAIR_VIEW);
    await act(async () => { useEditorStore.setState({ room: roomDoc(rect(3, 3)) }); });
    expect(latest.stairs).toHaveLength(1);
    await act(async () => { useEditorStore.setState({ room: roomDoc(rect(3, 3.2)) }); });
    expect(latest).toBe(EMPTY_ROOM_STAIR_VIEW);
  });

  it('a home that does not hold the space gives no stairs', async () => {
    home.reply = () => Promise.resolve(testHome());
    await mount({ homeId: 'h1', spaceId: 'nope' });
    expect(latest).toBe(EMPTY_ROOM_STAIR_VIEW);
  });

  it('the public share view (publicCost set) sends no request at all: no room, no home, no stairs', async () => {
    home.reply = () => Promise.resolve(testHome());
    useEditorStore.setState({ publicCost: {} as CostSummary });
    await mount(null);
    expect(home.calls).toEqual([]);
    expect(latest).toBe(EMPTY_ROOM_STAIR_VIEW);
    await act(async () => root.unmount());
    // Even with the room already in the cache (a visitor who is also the owner) the home is not read.
    await mount({ homeId: 'h1', spaceId: 'b' });
    expect(home.calls).toEqual([]);
    expect(latest).toBe(EMPTY_ROOM_STAIR_VIEW);
    root = createRoot(document.createElement('div')); // afterEach unmounts it
  });

  it('the authenticated editor (publicCost null) does fetch the room', async () => {
    home.reply = () => Promise.resolve(testHome());
    await mount(null);
    expect(home.calls).toContain('/rooms/r1');
  });

  it('a refetch that changed nothing stair-related keeps the SAME view object; a real change replaces it', async () => {
    home.reply = () => Promise.resolve(testHome());
    await mount({ homeId: 'h1', spaceId: 'b' });
    const first = latest;
    expect(first.stairs).toHaveLength(1);
    // A room PATCH elsewhere bumps the home's updatedAt; the stairs are the same.
    home.reply = () => Promise.resolve(testHome({ updatedAt: '2026-11-10T01:00:00.000Z' }));
    await act(async () => { await qc.invalidateQueries({ queryKey: ['homes', 'h1'] }); });
    await settled();
    expect(home.calls.filter((c) => c === '/homes/h1')).toHaveLength(2);
    expect(latest).toBe(first);
    // The stair itself changes: a new object.
    home.reply = () => Promise.resolve(testHome({ updatedAt: '2026-11-10T02:00:00.000Z', params: { ...STRAIGHT, riserCount: 15 } }));
    await act(async () => { await qc.invalidateQueries({ queryKey: ['homes', 'h1'] }); });
    await settled();
    expect(latest).not.toBe(first);
    expect(latest.stairs).toHaveLength(1);
  });

  it('a fresh mount (2D/3D toggle) gets the remembered view on its very first render, no empty tick', async () => {
    home.reply = () => Promise.resolve(testHome());
    await mount({ homeId: 'h1', spaceId: 'b' });
    const first = latest;
    await act(async () => root.unmount());
    latest = EMPTY_ROOM_STAIR_VIEW;
    await mount({ homeId: 'h1', spaceId: 'b' }, rect(3, 3), false);
    expect(latest).toBe(first);
  });

  it('two mounted hooks (plan and viewport) share one view object', async () => {
    home.reply = () => Promise.resolve(testHome());
    await mount({ homeId: 'h1', spaceId: 'b' });
    const seen: RoomStairView[] = [];
    function Second() {
      const view = useEditorHomeStairs();
      useEffect(() => { seen.push(view); });
      return null;
    }
    await act(async () => root.render(<QueryClientProvider client={qc}><Probe /><Second /></QueryClientProvider>));
    expect(seen.at(-1)).toBe(latest);
    expect(latest.stairs).toHaveLength(1);
  });

  it('keeps at most 8 remembered views', async () => {
    home.reply = () => Promise.resolve(testHome());
    for (let i = 0; i < 10; i++) {
      await mount({ homeId: `h${i}`, spaceId: 'b' });
      await act(async () => root.unmount());
    }
    expect(editorHomeStairsCacheSize()).toBe(8);
    root = createRoot(document.createElement('div'));
  });
});
