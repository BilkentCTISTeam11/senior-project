// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Engine from '@keyif/scene-engine';
import type * as ReactI18next from 'react-i18next';
import type { CeilingArea, RaisedArea } from '@keyif/scene-schema';
import { useAreaEdit } from '../areaEdit.store';
import { useAreaHighlight } from '../areaHighlight.store';
import { dragHandle, history, mountPlan, pointerDown, pointerMove, pointerUp, roomWith, type Plan } from './areaEditTestKit';

// The WEB-level calls that must not run per pointer move. (The engine's own internal calls, inside its bundle, cannot be seen
// from here; the pure model's cost is asserted by the engine tests. FloorPlanView's `ceilingFaces` / `stepEdges` run on every
// render of the plan, so a count that does not move proves the plan does not re-render per move.)
const spies = vi.hoisted(() => ({ extrudeRoom: vi.fn(), ceilingFaces: vi.fn(), stepEdges: vi.fn(), validateRaisedAreas: vi.fn(), validateCeilingAreas: vi.fn() }));
vi.mock('@keyif/scene-engine', async (original) => {
  const m = await original<typeof Engine>();
  spies.extrudeRoom.mockImplementation(m.extrudeRoom as never);
  spies.ceilingFaces.mockImplementation(m.ceilingFaces as never);
  spies.stepEdges.mockImplementation(m.stepEdges as never);
  spies.validateRaisedAreas.mockImplementation(m.validateRaisedAreas as never);
  spies.validateCeilingAreas.mockImplementation(m.validateCeilingAreas as never);
  return { ...m, ...spies };
});
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));

const BIG: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
const raised = (n: number): RaisedArea[] => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, x: 0.5 + (i % 8) * 2, z: 0.5 + Math.floor(i / 8) * 2, width: 1.2, depth: 1.2, elevation: 0.1 + (i % 2) * 0.05 }));
const ceiling = (n: number): CeilingArea[] => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, x: 0.5 + (i % 8) * 2, z: 9 + Math.floor(i / 8) * 1.2, width: 0.9, depth: 0.9, elevation: 0.1 + (i % 2) * 0.05 }));

let plan: Plan;
beforeEach(() => vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1)));
afterEach(() => {
  plan?.unmount();
  vi.unstubAllGlobals();
});

describe('LV-8b step 3: a 32 raised + 64 ceiling area room', () => {
  it('renders all zones and drags a corner with no extrude / validation / plan render per pointer move', () => {
    plan = mountPlan(roomWith(raised(32), ceiling(64), { floorPolygon: BIG, ceilingHeight: 3 }));
    expect(plan.qa('raised-area-plan')).toHaveLength(32);
    expect(plan.qa('ceiling-area-plan')).toHaveLength(64);
    act(() => useAreaHighlight.getState().select('r9'));
    expect(plan.qa('area-handle')).toHaveLength(8);
    const roomBefore = useAreaEdit.getState().draftRoom;
    const el = plan.handle('corner:2')!;
    const start = plan.px([r9corner[0], r9corner[1]]);
    pointerDown(el, start.x, start.y);
    const baseline = { extrude: spies.extrudeRoom.mock.calls.length, faces: spies.ceilingFaces.mock.calls.length, edges: spies.stepEdges.mock.calls.length, vr: spies.validateRaisedAreas.mock.calls.length, vc: spies.validateCeilingAreas.mock.calls.length };
    let previews = 0;
    for (let i = 1; i <= 30; i++) {
      const p = plan.px([r9corner[0] + i * 0.01, r9corner[1] + i * 0.005]);
      pointerMove(el, p.x, p.y);
      if (useAreaEdit.getState().drag) previews++;
    }
    expect(previews).toBeGreaterThan(15); // the lightweight preview follows the moves (the first few px are below the tap threshold)
    expect(spies.extrudeRoom.mock.calls.length).toBe(baseline.extrude);
    expect(spies.ceilingFaces.mock.calls.length).toBe(baseline.faces); // FloorPlanView did not render
    expect(spies.stepEdges.mock.calls.length).toBe(baseline.edges);
    expect(spies.validateRaisedAreas.mock.calls.length).toBe(baseline.vr);
    expect(spies.validateCeilingAreas.mock.calls.length).toBe(baseline.vc);
    expect(useAreaEdit.getState().draftRoom).toBe(roomBefore); // the draft room is replaced on release only
    expect(history().past).toHaveLength(0);
    const end = plan.px([r9corner[0] + 0.3, r9corner[1] + 0.15]);
    pointerUp(el, end.x, end.y);
    expect(history().past).toHaveLength(1); // release: one commit, then the plan re-renders once
    expect(spies.ceilingFaces.mock.calls.length).toBeGreaterThan(baseline.faces);
  });

  it('a second drag of another zone also works (handles follow the selection)', () => {
    plan = mountPlan(roomWith(raised(32), ceiling(64), { floorPolygon: BIG, ceilingHeight: 3 }));
    act(() => useAreaHighlight.getState().select('c40'));
    expect(useAreaEdit.getState().selected).toEqual({ kind: 'ceiling', id: 'c40' });
    expect(plan.qa('area-handle')).toHaveLength(8);
    dragHandle(plan, 'corner:2', [[10, 10.4]]);
    expect(history().past).toHaveLength(1);
  });
});

// r9 = raised[9]: x 0.5 + 1*2 = 2.5, z 0.5 + 1*2 = 2.5; its max-max corner:
const r9corner: [number, number] = [2.5 + 1.2, 2.5 + 1.2];
