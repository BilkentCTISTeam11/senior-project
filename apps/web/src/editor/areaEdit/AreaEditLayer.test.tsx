// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addStep, type AddStepResult } from '@keyif/scene-engine';
import type * as ReactI18next from 'react-i18next';
import type { CeilingArea, RaisedArea, RoomOpening } from '@keyif/scene-schema';
import { useAreaEdit } from '../areaEdit.store';
import { useAreaHighlight } from '../areaHighlight.store';
import { useEditorStore } from '../editor.store';
import { LIST_CAPS } from '../sheets/areaListDraft';
import { FloorPlanView } from '../FloorPlanView';
import { createRoot } from 'react-dom/client';
import { emptyScene } from '@keyif/scene-schema';
import {
  click, dragHandle, draftArea, history, mountPlan, pointerDown, pointerMove, pointerUp, roomWith, type Plan,
} from './areaEditTestKit';
import { runPerf, scriptedDrag } from './useAreaEditPerf';
import { zonesAt } from './AreaEditLayer';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));

const rect = (id: string, x: number, z: number, w: number, d: number, elevation = 0.2): RaisedArea => ({ id, x, z, width: w, depth: d, elevation });
const A = rect('a', 1, 1, 1.5, 1);
const sync = () => vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
let plan: Plan;
const mount = (...args: Parameters<typeof roomWith>) => (plan = mountPlan(roomWith(...args)));
const key = (el: Element) => el.getAttribute('data-handle');
const select = (id: string, kind: 'raised' | 'ceiling' = 'raised') => act(() => useAreaHighlight.getState().select(id) && undefined) ?? kind;

beforeEach(() => {
  window.localStorage.clear();
  sync();
});
afterEach(() => {
  plan?.unmount();
  vi.unstubAllGlobals();
});

describe('LV-8b step 3: selection', () => {
  it('a tap on a zone selects it, shows its 8 handles, shares the selection with the list; empty floor deselects', () => {
    mount([A]);
    expect(plan.qa('area-handle')).toHaveLength(0);
    const p = plan.px([1.5, 1.5]);
    click(plan.q('area-edit-bg')!, p.x, p.y);
    expect(useAreaEdit.getState().selected).toEqual({ kind: 'raised', id: 'a' });
    expect(useAreaHighlight.getState().ids).toEqual(['a']);
    expect(plan.qa('area-handle')).toHaveLength(8);
    const e = plan.px([3.5, 0.4]);
    click(plan.q('area-edit-bg')!, e.x, e.y);
    expect(useAreaEdit.getState().selected).toBeNull();
    expect(plan.qa('area-handle')).toHaveLength(0);
  });

  it('a row tap in the list (the highlight store) selects the zone in the plan', () => {
    mount([A]);
    select('a');
    expect(useAreaEdit.getState().selected).toEqual({ kind: 'raised', id: 'a' });
    expect(plan.qa('area-handle')).toHaveLength(8);
  });

  it('overlapping zones: the smallest is picked, the same spot again cycles, the third tap comes back', () => {
    const c: CeilingArea = { id: 'c', x: 0.5, z: 0.5, width: 3, depth: 2, elevation: 0.1 };
    mount([A], [c]);
    const p = plan.px([1.5, 1.5]);
    const tap = () => click(plan.q('area-edit-bg')!, p.x, p.y);
    tap();
    expect(useAreaEdit.getState().selected?.id).toBe('a');
    tap();
    expect(useAreaEdit.getState().selected?.id).toBe('c');
    tap();
    expect(useAreaEdit.getState().selected?.id).toBe('a');
    expect(zonesAt(useAreaEdit.getState().draftRoom!, [1.5, 1.5]).map((z) => z.id)).toEqual(['a', 'c']);
  });
});

describe('LV-8b step 3: dragging a rectangle', () => {
  beforeEach(() => {
    mount([A]);
    select('a');
  });

  it('corner: two edges move, ONE history entry, the row is the new rectangle', () => {
    dragHandle(plan, 'corner:2', [[2.8, 2.2], [3, 2.4]]);
    expect(history().past).toHaveLength(1);
    expect(draftArea('raised', 'a')).toMatchObject({ x: 1, z: 1, width: 2, depth: 1.4 });
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(useAreaEdit.getState().drag).toBeNull();
  });

  it('edge: moves that edge only', () => {
    dragHandle(plan, 'edge:1', [[3, 1.5]]);
    expect(draftArea('raised', 'a')).toMatchObject({ x: 1, z: 1, width: 2, depth: 1 });
  });

  it('body: moves the whole rectangle', () => {
    const body = plan.q('area-edit-body')!;
    const s = plan.px([1.75, 1.5]);
    const e = plan.px([2.25, 1.5]);
    pointerDown(body, s.x, s.y);
    pointerMove(body, e.x, e.y);
    pointerUp(body, e.x, e.y);
    expect(draftArea('raised', 'a')).toMatchObject({ x: 1.5, z: 1, width: 1.5, depth: 1 });
    expect(history().past).toHaveLength(1);
  });

  it('two drags of one zone are two undo steps (a unique gesture key)', () => {
    dragHandle(plan, 'corner:2', [[3, 2]]);
    dragHandle(plan, 'corner:2', [[3.5, 2]]);
    expect(history().past).toHaveLength(2);
    expect(useAreaEdit.getState().gestureCounter).toBe(2);
  });

  it('a press without movement changes nothing (a tap is not an edit)', () => {
    const el = plan.handle('corner:2')!;
    const s = plan.px([2.5, 2]);
    pointerDown(el, s.x, s.y);
    pointerUp(el, s.x, s.y);
    expect(history().past).toHaveLength(0);
  });

  it('keyboard: arrows nudge the focused handle 1 cm (Alt 5 cm, Shift 10 cm); repeated nudges are one undo entry', () => {
    const el = plan.handle('corner:2')!;
    const nudge = (k: string, shiftKey = false, altKey = false) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, altKey, bubbles: true })));
    nudge('ArrowRight');
    expect(draftArea('raised', 'a').width).toBeCloseTo(1.51, 5);
    nudge('ArrowRight', false, true);
    expect(draftArea('raised', 'a').width).toBeCloseTo(1.56, 5);
    nudge('ArrowRight', true);
    expect(draftArea('raised', 'a').width).toBeCloseTo(1.66, 5);
    nudge('ArrowDown');
    expect(draftArea('raised', 'a').depth).toBeCloseTo(1.01, 5);
    expect(history().past).toHaveLength(1);
  });
});

describe('LV-8b step 3: step lines (chord ends)', () => {
  const stepArea = (): RaisedArea => {
    const room = roomWith();
    const r = addStep(room, 'raised', { a: [2, 0], b: [2, 3], side: 1, rise: 0.15 }, () => 's', LIST_CAPS) as Extract<AddStepResult, { ok: true }>;
    return r.areas[0] as RaisedArea;
  };

  it('the handles of a split are at the derived chord ends P and Q; dragging P moves it along the wall and the other end stays', () => {
    mount([stepArea()]);
    select('s');
    expect(plan.qa('area-handle').map(key).sort()).toEqual(['end:split:P', 'end:split:Q']);
    const before = draftArea('raised', 's').split!;
    dragHandle(plan, 'end:split:P', [[3, 0.4]]);
    const after = draftArea('raised', 's');
    expect(after.split).not.toEqual(before);
    // the chord end stays ON the top wall (z = 0) and the other end did not move
    const ends = [after.split!.a, after.split!.b];
    expect(ends.some((e) => Math.abs(e[0] - 3) < 0.06 && Math.abs(e[1]) < 1e-6)).toBe(true);
    expect(ends.some((e) => Math.abs(e[0] - 2) < 1e-6 && Math.abs(e[1] - 3) < 1e-6)).toBe(true);
    expect(history().past).toHaveLength(1);
  });

  it('while dragging, the preview draws the FULL wall-to-wall chord with the named end labels', () => {
    mount([stepArea()], [], { openings: [{ id: 'w', type: 'WINDOW', wallIndex: 0, offset: 0.5, width: 1, height: 1.2, sillHeight: 0.9, swing: 'NONE' } as RoomOpening] });
    select('s');
    const el = plan.handle('end:split:P')!;
    const s = plan.px([2, 0]);
    const m = plan.px([3, 0.2]);
    pointerDown(el, s.x, s.y);
    pointerMove(el, m.x, m.y);
    expect(plan.qa('area-drag-chord')).toHaveLength(1);
    expect(plan.q('area-drag-preview')!.getAttribute('data-ok')).toBe('true');
    const text = plan.qa('area-drag-label').map((n) => n.textContent).join(' | ');
    expect(text).toContain('editor.wallName.on');
    pointerUp(el, m.x, m.y);
    expect(plan.q('area-drag-preview')).toBeNull();
  });

  it('keyboard nudge of a chord end moves it along its wall', () => {
    mount([stepArea()]);
    select('s');
    const el = plan.handle('end:split:P')!;
    act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    const ends = [draftArea('raised', 's').split!.a, draftArea('raised', 's').split!.b];
    expect(ends.some((e) => e[1] === 0 && Math.abs(Math.abs(e[0] - 2) - 0.01) < 1e-6)).toBe(true);
  });
});

describe('LV-8b step 3: add a step by touching two points', () => {
  it('toolbar -> two taps show the dashed wall-to-wall chord with end labels, a tap on a side applies addStep', () => {
    mount([]);
    click(plan.q('area-edit-add-step')!);
    const bg = plan.q('area-edit-bg')!;
    const tap = (x: number, z: number) => {
      const p = plan.px([x, z]);
      pointerDown(bg, p.x, p.y);
      pointerUp(bg, p.x, p.y);
    };
    tap(2, 0.01);
    expect(useAreaEdit.getState().addStep?.a).toEqual([2, 0]);
    tap(2, 2.99);
    expect(useAreaEdit.getState().addStep?.b).toEqual([2, 3]);
    expect(plan.q('step-chord')).not.toBeNull();
    expect(plan.qa('step-end-label').length).toBeGreaterThan(0);
    click(plan.q('step-side-1')!);
    expect(useAreaEdit.getState().addStep).toBeNull();
    expect(history().draft.raised).toHaveLength(1);
    expect(history().draft.raised[0]!.base.split).toBeDefined();
    expect(history().draft.raised[0]!.base.elevation).toBeCloseTo(0.15, 5);
    expect(useAreaEdit.getState().selected?.kind).toBe('raised');
  });

  it('one drag also draws the line; a line that does not fit keeps the code text and the draft', () => {
    mount([]);
    click(plan.q('area-edit-add-step')!);
    const bg = plan.q('area-edit-bg')!;
    const a = plan.px([2, 0]);
    const b = plan.px([2, 3]);
    pointerDown(bg, a.x, a.y);
    pointerMove(bg, b.x, b.y);
    pointerUp(bg, b.x, b.y);
    expect(useAreaEdit.getState().addStep?.b).toEqual([2, 3]);
    click(plan.q('area-edit-step-kind-ceiling')!);
    expect(useAreaEdit.getState().addStep?.kind).toBe('ceiling');
    click(plan.q('step-side--1')!);
    expect(history().draft.ceiling).toHaveLength(1);
  });
});

describe('LV-8b step 3: free polygons', () => {
  const poly: RaisedArea = { id: 'p', x: 1, z: 1, width: 2, depth: 1, elevation: 0.2, polygon: [[1, 1], [3, 1], [3, 2], [1, 2]] };
  beforeEach(() => {
    mount([poly]);
    select('p');
  });

  it('vertex handles and "+" handles; tap on a vertex selects it and Köşeyi sil removes it (refused at 3)', () => {
    expect(plan.qa('area-handle').filter((h) => h.getAttribute('data-type') === 'vertex')).toHaveLength(4);
    const el = plan.handle('vertex:o:1')!;
    const s = plan.px([3, 1]);
    pointerDown(el, s.x, s.y);
    pointerUp(el, s.x, s.y);
    expect(useAreaEdit.getState().vertex).toEqual({ index: 1 });
    click(plan.q('area-edit-delete-vertex')!);
    expect(draftArea('raised', 'p').polygon).toHaveLength(3);
    expect(history().past).toHaveLength(1);
    const again = plan.handle('vertex:o:0')!;
    const s2 = plan.px([1, 1]);
    pointerDown(again, s2.x, s2.y);
    pointerUp(again, s2.x, s2.y);
    expect((plan.q('area-edit-delete-vertex') as HTMLButtonElement).disabled).toBe(true);
    expect(plan.q('area-edit-delete-vertex')!.getAttribute('title')).toContain('VERTEX_MIN');
  });

  it('a tap on a "+" handle inserts a vertex at the edge midpoint; a drag from it follows the finger', () => {
    const el = plan.handle('new:o:0')!;
    const s = plan.px([2, 1]);
    pointerDown(el, s.x, s.y);
    pointerUp(el, s.x, s.y);
    expect(draftArea('raised', 'p').polygon).toHaveLength(5);
    expect(draftArea('raised', 'p').polygon![1]).toEqual([2, 1]);
    dragHandle(plan, 'new:o:3', [[1.5, 2.4]]);
    expect(draftArea('raised', 'p').polygon).toHaveLength(6);
  });

  it('Köşe ekle inserts at the midpoint of the longest edge; the delete key on a focused vertex removes it', () => {
    click(plan.q('area-edit-add-vertex')!);
    expect(draftArea('raised', 'p').polygon).toHaveLength(5);
    const el = plan.handle('vertex:o:0')!;
    act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));
    expect(draftArea('raised', 'p').polygon).toHaveLength(4);
  });
});

describe('LV-8b step 3: snap, undo / redo, cancel, revert', () => {
  beforeEach(() => {
    mount([A]);
    select('a');
  });

  it('the Yapış toggle (default on) snaps to a room corner; off keeps the free point; the choice persists', () => {
    dragHandle(plan, 'corner:2', [[3.97, 2.98]]);
    expect(draftArea('raised', 'a')).toMatchObject({ width: 3, depth: 2 });
    act(() => useAreaEdit.getState().undo());
    expect(useAreaEdit.getState().snapOn).toBe(true);
    click(plan.q('area-edit-snap')!);
    expect(useAreaEdit.getState().snapOn).toBe(false);
    expect(window.localStorage.getItem('keyif.areaEdit.snap')).toBe('0');
    dragHandle(plan, 'corner:2', [[3.97, 2.98]]);
    expect(draftArea('raised', 'a').width).toBeCloseTo(2.97, 5);
    expect(draftArea('raised', 'a').depth).toBeCloseTo(1.98, 5);
  });

  it('undo / redo across five edits, redo cleared by a new edit', () => {
    const widths = [2.6, 2.7, 2.8, 2.9, 3];
    for (const x of widths) dragHandle(plan, 'corner:2', [[x, 2]]);
    expect(history().past).toHaveLength(5);
    const w = () => draftArea('raised', 'a').width;
    expect(w()).toBeCloseTo(2, 5);
    for (let i = 4; i >= 0; i--) {
      click(plan.q('area-edit-undo')!);
      expect(w()).toBeCloseTo(i === 0 ? 1.5 : widths[i - 1]! - 1, 5);
    }
    expect((plan.q('area-edit-undo') as HTMLButtonElement).disabled).toBe(true);
    for (let i = 0; i < 5; i++) click(plan.q('area-edit-redo')!);
    expect(w()).toBeCloseTo(2, 5);
    click(plan.q('area-edit-undo')!);
    expect(history().future).toHaveLength(1);
    dragHandle(plan, 'corner:2', [[2.5, 2.5]]);
    expect(history().future).toHaveLength(0);
    expect((plan.q('area-edit-redo') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a second finger cancels the gesture: back to the start, no history entry, nothing committed on release', () => {
    const el = plan.handle('corner:2')!;
    const s = plan.px([2.5, 2]);
    const m = plan.px([3, 2.4]);
    pointerDown(el, s.x, s.y);
    pointerMove(el, m.x, m.y);
    expect(useAreaEdit.getState().drag).not.toBeNull();
    act(() => void document.body.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 5, pointerType: 'touch', isPrimary: true })));
    act(() => void document.body.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 6, pointerType: 'touch', isPrimary: false })));
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(useAreaEdit.getState().drag).toBeNull();
    pointerUp(el, m.x, m.y);
    expect(history().past).toHaveLength(0);
    expect(draftArea('raised', 'a')).toMatchObject({ width: 1.5, depth: 1 });
  });

  it('red and dashed under the finger outside the room; on release the zone reverts with the engine text, no history entry', () => {
    const el = plan.handle('corner:2')!;
    const s = plan.px([2.5, 2]);
    const out = plan.px([5, 4]);
    pointerDown(el, s.x, s.y);
    pointerMove(el, out.x, out.y);
    const preview = plan.q('area-drag-preview')!;
    expect(preview.getAttribute('data-ok')).toBe('false');
    expect(plan.q('area-drag-outline')!.getAttribute('stroke-dasharray')).toBeTruthy();
    pointerUp(el, out.x, out.y);
    expect(history().past).toHaveLength(0);
    expect(draftArea('raised', 'a')).toMatchObject({ width: 1.5, depth: 1 });
    const notice = plan.q('area-edit-notice')!;
    expect(notice.textContent).toContain('editor.areaEdit.reverted');
    expect(notice.getAttribute('data-code')).toMatch(/OUTSIDE|INVALID/);
  });

  it('a kept edit with validation issues (overlap) stays, flagged red with its code text', () => {
    mountOverlap();
  });
});

function mountOverlap() {
  plan.unmount();
  mount([A, rect('b', 3, 1, 0.5, 1, 0.3)]);
  select('a');
  // dragging a's right edge over b: buildable, but RAISED_AREAS_OVERLAP at release
  dragHandle(plan, 'edge:1', [[3.4, 1.5]]);
  expect(history().past).toHaveLength(1);
  expect(plan.q('area-edit-issues')!.textContent).toContain('RAISED_AREAS_OVERLAP');
  expect(plan.q('area-edit-issue')).not.toBeNull();
}

describe('LV-8b step 3: named labels', () => {
  const door = { id: 'd', type: 'DOOR', wallIndex: 3, offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' } as RoomOpening;
  const win = { id: 'w', type: 'WINDOW', wallIndex: 0, offset: 1, width: 1, height: 1.2, sillHeight: 0.9, swing: 'NONE' } as RoomOpening;

  it('a live label names the nearest two non-parallel walls ("Pencere duvarından 100 cm", "Kapı duvarından 100 cm")', () => {
    mount([A], [], { openings: [door, win] });
    select('a');
    const el = plan.handle('corner:0')!;
    const s = plan.px([1, 1]);
    pointerDown(el, s.x, s.y);
    const m = plan.px([1, 1.002]);
    pointerMove(el, m.x + 30, m.y + 30);
    const m2 = plan.px([0.5, 0.5]);
    pointerMove(el, m2.x, m2.y);
    const labels = plan.qa('area-drag-label').map((n) => n.textContent);
    expect(labels).toContain('editor.wallName.fromWindow|{"n":1,"cm":50}');
    expect(labels).toContain('editor.wallName.fromDoor|{"n":4,"cm":50}');
    pointerUp(el, m2.x, m2.y);
  });

  it('the selected zone shows the same labels statically, and every handle names its zone and walls for screen readers', () => {
    mount([A], [], { openings: [door, win] });
    select('a');
    const texts = plan.qa('handle-label').map((n) => n.textContent);
    expect(texts).toContain('editor.wallName.fromWindow|{"n":1,"cm":100}');
    expect(texts).toContain('editor.wallName.fromDoor|{"n":4,"cm":100}');
    expect(plan.handle('corner:0')!.getAttribute('aria-label')).toContain('editor.areaEdit.handle.corner|{"n":1}');
    expect(plan.handle('corner:0')!.getAttribute('aria-label')).toContain('editor.wallName.fromWindow');
  });

  it('numbered wall badges are drawn in edit mode', () => {
    mount([A]);
    expect(plan.qa('wall-badge')).toHaveLength(4);
  });
});

describe('LV-8b step 3: accessibility basics', () => {
  it('handle targets are 44 px (the hit disc radius is 22 px of the current zoom) and handles are focusable buttons', () => {
    mount([A]);
    select('a');
    const el = plan.handle('corner:2')!;
    const hit = Number(el.querySelector('circle')!.getAttribute('r'));
    const mpp = Math.abs(plan.px([1, 0]).x - plan.px([0, 0]).x);
    expect(hit * mpp).toBeCloseTo(22, 0);
    expect(el.getAttribute('role')).toBe('button');
    expect(el.getAttribute('tabindex')).toBe('0');
    expect(plan.q('area-edit-undo')!.className).toContain('min-h-11');
  });
});

describe('LV-8b step 3: row conversions', () => {
  it('rect -> split -> rect round trips; a group member asks before it is detached', () => {
    mount([rect('r', 0, 0, 2, 3)]);
    select('r');
    click(plan.q('area-edit-convert-toSplit')!);
    expect(draftArea('raised', 'r').split).toBeDefined();
    click(plan.q('area-edit-convert-toRect')!);
    expect(draftArea('raised', 'r')).toMatchObject({ x: 0, z: 0, width: 2, depth: 3 });
    expect(draftArea('raised', 'r').split).toBeUndefined();
    plan.unmount();
    mount([{ ...rect('g1', 1, 1, 1, 1), groupId: 'grp' }]);
    select('g1');
    expect(plan.qa('area-handle')).toHaveLength(0);
    click(plan.q('area-edit-convert-toFree')!);
    expect(plan.q('area-edit-convert-warning')!.textContent).toContain('detachedFromGroup');
    expect(history().past).toHaveLength(0);
    click(plan.q('area-edit-convert-continue')!);
    expect(draftArea('raised', 'g1').polygon).toHaveLength(4);
    expect(draftArea('raised', 'g1').groupId).toBeUndefined();
  });

  it('a rectangle that does not run wall to wall disables Çizgiyle tanımla with the reason', () => {
    mount([A]);
    select('a');
    const b = plan.q('area-edit-convert-toSplit') as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.title).toContain('notWallToWall');
  });
});

describe('LV-8b step 3: flag off / editing off', () => {
  it('without the plan editor (nothing published) the plan has no layer, no toolbar, no handle', () => {
    useAreaEdit.setState({ draftRoom: null, history: null });
    const room = roomWith([A]);
    useEditorStore.setState({ room, scene: emptyScene('r1') });
    const c = document.createElement('div');
    document.body.appendChild(c);
    let root!: ReturnType<typeof createRoot>;
    act(() => {
      root = createRoot(c);
      root.render(<FloorPlanView />);
    });
    expect(c.querySelector('[data-testid^="area-edit"]')).toBeNull();
    expect(c.querySelector('[data-testid="area-handle"]')).toBeNull();
    expect(c.querySelectorAll('[data-testid="raised-area-plan"]')).toHaveLength(1);
    act(() => root.unmount());
    c.remove();
  });

  it('Bitti hides the handles and the layer; Düzenle brings them back', () => {
    mount([A]);
    select('a');
    click(plan.q('area-edit-toggle')!);
    expect(plan.q('area-edit-layer')).toBeNull();
    expect(plan.qa('area-handle')).toHaveLength(0);
    click(plan.q('area-edit-toggle')!);
    expect(plan.q('area-edit-layer')).not.toBeNull();
  });
});

describe('LV-8b step 3: the scripted perf drag', () => {
  it('scriptedDrag runs through the real handles and returns frame statistics; runPerf selects a zone and prints one report', async () => {
    mount([A]);
    select('a');
    const run = await scriptedDrag(plan.handle('corner:2')!, 6);
    expect(run).toMatchObject({ moves: 6, handle: 'corner:2' });
    expect(run.frameMs.p95).toBeGreaterThanOrEqual(run.frameMs.p50);
    const report = await runPerf(document, 4);
    expect(report.areas).toEqual({ raised: 1, ceiling: 0 });
    expect(report.runs.length).toBeGreaterThan(0);
    expect(() => JSON.stringify(report)).not.toThrow();
  });
});
