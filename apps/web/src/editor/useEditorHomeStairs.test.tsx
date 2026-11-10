// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_ROOM_STAIR_VIEW, type RoomStairView } from '@keyif/scene-engine';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { useEditorHomeStairs } from './useEditorHomeStairs';
import { useEditorStore } from './editor.store';
import { rect, testHome } from './homeStairsTestKit';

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
async function mount(roomView: Record<string, unknown>, livePolygon = rect(3, 3)) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  qc.setQueryData(['room', 'r1'], { id: 'r1', ...roomView });
  useEditorStore.setState({ roomId: 'r1', room: roomDoc(livePolygon) });
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<QueryClientProvider client={qc}><Probe /></QueryClientProvider>));
  // The query resolves, then the view is computed in a timer after the paint.
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
}

beforeEach(() => { home.calls = []; });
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
});
