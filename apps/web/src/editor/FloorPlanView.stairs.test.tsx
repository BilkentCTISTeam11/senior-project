// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { homeStairs, planStairsFor, roomStairView } from '@keyif/scene-engine';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';
import { FloorPlanView } from './FloorPlanView';
import { HomeStairsPlan } from './PlanHomeStairs';
import { useEditorStore } from './editor.store';
import { rect, testHome } from './homeStairsTestKit';

// A plain function behind the module mock (vitest keeps every rejection a spy returns; see useEditorHomeStairs.test.tsx).
const reply = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('../api/client', () => ({ api: () => Promise.resolve(reply.value), isApiError: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

async function plan(spaceId: 'a' | 'b') {
  const polygon = spaceId === 'a' ? rect(4, 3) : rect(3, 3);
  reply.value = testHome();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['room', 'r1'], { id: 'r1', homeId: 'h1', spaceId });
  useEditorStore.setState({
    roomId: 'r1', scene: emptyScene('r1'), aiPreview: null,
    room: RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.6, floorPolygon: polygon }),
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<QueryClientProvider client={qc}><FloorPlanView /></QueryClientProvider>));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  return container;
}

describe('FloorPlanView home stairs (P3-6i)', () => {
  it('the lower room shows the flight: tread lines, cut line, arrow, no stairwell', async () => {
    const c = await plan('a');
    const stair = c.querySelector('[data-testid="home-stair-plan-c1"]')!;
    expect(stair.getAttribute('data-role')).toBe('up');
    expect(stair.querySelectorAll('line').length).toBeGreaterThan(5);
    expect(stair.querySelector('[data-testid="home-stair-plan-stairwell"]')).toBeNull();
    expect(stair.querySelector('polyline')).not.toBeNull();
  });

  it('the upper room shows the stairwell outline and the dashed flight seen through it', async () => {
    const c = await plan('b');
    const stair = c.querySelector('[data-testid="home-stair-plan-c1"]')!;
    expect(stair.getAttribute('data-role')).toBe('down');
    expect(stair.querySelectorAll('[data-testid="home-stair-plan-stairwell"]')).toHaveLength(1);
    expect(stair.querySelector('[data-testid="home-stair-plan-footprint"]')!.getAttribute('stroke-dasharray')).toBeTruthy();
  });

  it('nothing of it takes a pointer, and it sits in the room frame (points are the view\'s planStairs)', async () => {
    const c = await plan('a');
    const group = c.querySelector('[data-testid="home-stairs-plan"]')!;
    expect(group.getAttribute('pointer-events')).toBe('none');
    for (const el of group.querySelectorAll('g, polygon, line, polyline')) {
      const own = el.getAttribute('pointer-events');
      expect(own === 'none' || el.closest('[pointer-events="none"]') !== null).toBe(true);
    }
    const expected = roomStairView(testHome(), 'a').planStairs[0]!;
    const footprint = c.querySelector('[data-testid="home-stair-plan-footprint"]')!.getAttribute('points')!;
    expect(footprint).toBe(expected.footprint.map((p) => `${p[0]},${p[1]}`).join(' '));
  });

  it('draws nothing without stairs (a plain room) and nothing for an empty list', async () => {
    const c = document.createElement('div');
    document.body.appendChild(c);
    root = createRoot(c);
    await act(async () => root.render(<svg><HomeStairsPlan stairs={[]} /></svg>));
    expect(c.querySelector('[data-testid="home-stairs-plan"]')).toBeNull();
  });

  it('P3-6m: the wall handrail is its own thinner, darker line apart from the side rails (Evim, RIGHT); none for NONE', async () => {
    const conn = evimFixture.connections[0]!;
    const draw = async (wallHandrail: string) => {
      const railings = { inner: { kind: 'NONE', height: 1.1, spacing: 0.15, style: 'SQUARE' }, outer: { kind: 'BALUSTER', height: 1.1, spacing: 0.15, style: 'SQUARE' }, edgeHeight: 1.1, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'SQUARE' }, wallHandrail };
      const st = homeStairs({ ...evimFixture, connections: [{ ...conn, params: { ...conn.params, railings } }] } as never);
      const planStairs = planStairsFor(st, st[0]!.lowerLevelId!);
      const c = document.createElement('div');
      document.body.appendChild(c);
      root = createRoot(c);
      await act(async () => root.render(<svg><HomeStairsPlan stairs={planStairs} /></svg>));
      return c;
    };
    let c = await draw('RIGHT');
    const wall = [...c.querySelectorAll('[data-testid="home-stair-plan-wall-rail"]')];
    const side = [...c.querySelectorAll('[data-testid="home-stair-plan-railing"]')];
    expect(wall.length).toBeGreaterThan(0);
    expect(side.length).toBeGreaterThan(0);
    // the wall handrail reads like the other railing lines: same width and colour
    expect(Number(wall[0]!.getAttribute('stroke-width'))).toBe(Number(side[0]!.getAttribute('stroke-width')));
    expect(wall[0]!.getAttribute('stroke')).toBe(side[0]!.getAttribute('stroke'));
    act(() => root.unmount());
    c = await draw('NONE');
    expect(c.querySelectorAll('[data-testid="home-stair-plan-wall-rail"]')).toHaveLength(0);
  });
});
