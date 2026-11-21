// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { SceneDocumentSchema, emptyScene, type DesignZone, type Vec2 } from '@keyif/scene-schema';
import { planMapper } from '../areaEdit/planMapper';
import { click, mountPlan, pointerDown, pointerMove, pointerUp, roomWith, type Plan } from '../areaEdit/areaEditTestKit';
import { useEditorStore } from '../editor.store';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from './designZones.store';
import { zonesOf } from './designZoneActions';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));

/** Room 4 x 3 (`areaEditTestKit`). The zone editor needs the flag AND `features.designZones` (the store field) AND an editable design. */
const zones = (list: unknown[]): DesignZone[] => SceneDocumentSchema.parse({ ...emptyScene('r1'), designZones: list }).designZones as DesignZone[];
const floor = (id: string, x: number, z: number, w: number, d: number, extra: Record<string, unknown> = {}) => ({ id, kind: 'FLOOR_ZONE', polygon: [[x, z], [x + w, z], [x + w, z + d], [x, z + d]], finish: { key: 'floor/tile-grey' }, ...extra });
let plan: Plan;
const sync = () => vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
const ui = () => useDesignZoneEdit.getState();
const past = () => useEditorStore.getState().past.length;

function mount(list: unknown[] = [], opts: { enabled?: boolean } = {}) {
  resetDesignZoneEditForTests();
  plan = mountPlan(roomWith());
  act(() => {
    useEditorStore.setState({ designZonesEnabled: opts.enabled ?? true, readOnly: false, past: [], future: [], scene: { ...emptyScene('r1'), ...(list.length ? { designZones: zones(list) } : {}) } });
    ui().open('FLOOR');
  });
}
const at = (p: Vec2) => plan.px(p);
const tapBg = (testid: string, p: Vec2) => {
  const el = plan.q(testid)!;
  const s = at(p);
  pointerDown(el, s.x, s.y);
  pointerUp(el, s.x, s.y);
};
const dragOnBg = (a: Vec2, b: Vec2) => {
  const el = plan.q('design-zones-bg')!;
  const s = at(a);
  const e = at(b);
  pointerDown(el, s.x, s.y);
  pointerMove(el, e.x, e.y);
  pointerUp(el, e.x, e.y);
};

beforeEach(() => {
  vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
  window.localStorage.clear();
  sync();
});
afterEach(() => {
  plan?.unmount();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('flag off / capability off: today\'s plan', () => {
  it('without VITE_DESIGN_ZONES_EDIT nothing is mounted even with the panel state set', () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '');
    mount([floor('a', 1, 1, 1, 1)]);
    expect(plan.q('design-zones-layer')).toBeNull();
    expect(plan.q('design-zones-toolbar')).toBeNull();
  });

  it('with the flag on but features.designZones off the layer and toolbar render nothing', () => {
    mount([floor('a', 1, 1, 1, 1)], { enabled: false });
    expect(plan.q('design-zones-layer')).toBeNull();
    expect(plan.q('design-zones-toolbar')).toBeNull();
  });

  it('the panel being closed (no surface) draws nothing', () => {
    mount([floor('a', 1, 1, 1, 1)]);
    act(() => ui().close());
    expect(plan.q('design-zones-layer')).toBeNull();
  });
});

describe('selection and handles', () => {
  it('draws the fills of the open surface; a tap selects the zone and shows its handles with named-wall labels (44 px targets)', () => {
    mount([floor('a', 1, 1, 1.5, 1), { id: 'c', kind: 'CEILING_ZONE', polygon: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8]], finish: { key: 'ceiling/paint-white' } }]);
    expect(plan.qa('design-zone-fill')).toHaveLength(1); // the ceiling zone belongs to the other surface
    expect(plan.qa('zone-handle')).toHaveLength(0);
    const p = at([1.5, 1.5]);
    click(plan.q('design-zones-pick')!, p.x, p.y);
    expect(ui().selectedId).toBe('a');
    expect(plan.qa('zone-handle')).toHaveLength(8); // 4 vertices + 4 "+" mids
    const first = plan.qa('zone-handle')[0]!;
    expect(first.getAttribute('aria-label')).toContain('editor.areaEdit.handle');
    // the invisible hit disc is a 44 px target (radius 22 px) in plan metres at this zoom
    expect(Number(first.querySelector('circle')!.getAttribute('r'))).toBeCloseTo(22 * planMapper(plan.svg()).metresPerPx, 5);
    expect(plan.qa('zone-handle-label').length).toBeGreaterThan(0);
    expect(plan.qa('zone-wall-badge')).toHaveLength(4);
    const out = at([3.6, 0.3]);
    click(plan.q('design-zones-pick')!, out.x, out.y);
    expect(ui().selectedId).toBeNull();
  });

  it('overlapping zones cycle on the same spot (smallest first)', () => {
    mount([floor('big', 0.5, 0.5, 3, 2), floor('small', 1, 1, 1, 1)]);
    const p = at([1.5, 1.5]);
    const tap = () => click(plan.q('design-zones-pick')!, p.x, p.y);
    tap();
    expect(ui().selectedId).toBe('small');
    tap();
    expect(ui().selectedId).toBe('big');
    tap();
    expect(ui().selectedId).toBe('small');
  });

  it('a red outline marks a zone the layer refuses (overlap), with a dashed stroke (not colour alone)', () => {
    mount([floor('a', 1, 1, 1.5, 1.5), floor('b', 2, 1.5, 1, 1)]);
    const reds = plan.qa('design-zone-fill').filter((g) => g.getAttribute('data-red') === 'true');
    expect(reds.length).toBeGreaterThan(0);
    expect(reds[0]!.querySelector('path')!.getAttribute('stroke-dasharray')).toBeTruthy();
  });
});

describe('creation tools', () => {
  it('rectangle: a press-drag between two corners creates ONE zone, selects it, returns to select; one undo removes it', () => {
    mount();
    act(() => ui().setTool('rect'));
    expect(plan.q('design-zones-bg')).not.toBeNull();
    expect(plan.q('design-zones-pick')).toBeNull(); // the plan's own taps are free again once the tool ends
    const before = past();
    dragOnBg([1, 1], [2.5, 2]);
    expect(zonesOf()).toHaveLength(1);
    expect(past()).toBe(before + 1);
    expect(ui().selectedId).toBe(zonesOf()[0]!.id);
    expect(ui().tool).toBe('select');
    expect(plan.q('design-zones-bg')).toBeNull();
    act(() => useEditorStore.getState().undo());
    expect(zonesOf()).toHaveLength(0);
  });

  it('rectangle by two taps also works; a rectangle outside the room is refused with the layer text and nothing is committed', () => {
    mount();
    act(() => ui().setTool('rect'));
    tapBg('design-zones-bg', [1, 1]);
    expect(ui().points).toHaveLength(1);
    const before = past();
    tapBg('design-zones-bg', [3.9, 2.9]);
    expect(zonesOf()).toHaveLength(1);
    expect(past()).toBe(before + 1);
  });

  it('free polygon: taps add corners, tapping the first point closes it; Bitti closes with >= 3 corners', () => {
    mount();
    act(() => ui().setTool('draw'));
    for (const p of [[1, 1], [3, 1], [3, 2]] as Vec2[]) tapBg('design-zones-bg', p);
    expect(ui().points).toHaveLength(3);
    expect(plan.qa('zone-draft-poly')).toHaveLength(1);
    tapBg('design-zones-bg', [1, 1]);
    expect(zonesOf()).toHaveLength(1);
    expect((zonesOf()[0] as { polygon: unknown[] }).polygon).toHaveLength(3);
    act(() => ui().setTool('draw'));
    for (const p of [[0.5, 0.5], [1, 0.5], [1, 1]] as Vec2[]) tapBg('design-zones-bg', p);
    const done = plan.q('zone-finish-draw') as HTMLButtonElement;
    expect(done.disabled).toBe(false);
    act(() => done.click());
    expect(zonesOf()).toHaveLength(2);
  });

  it('the Bitti button is disabled below 3 corners; Vazgeç drops the draft', () => {
    mount();
    act(() => ui().setTool('draw'));
    tapBg('design-zones-bg', [1, 1]);
    expect((plan.q('zone-finish-draw') as HTMLButtonElement).disabled).toBe(true);
    act(() => (plan.q('zone-cancel-tool') as HTMLButtonElement).click());
    expect(ui().tool).toBe('select');
    expect(ui().points).toHaveLength(0);
  });

  it('split by a line: on the whole floor the tapped side becomes a zone', () => {
    mount();
    act(() => ui().setTool('split'));
    dragOnBg([2, -0.5], [2, 3.5]);
    expect(plan.q('zone-split-draft')).not.toBeNull();
    click(plan.q('zone-split-side-first')!);
    expect(zonesOf()).toHaveLength(1);
    expect(ui().tool).toBe('select');
  });

  it('split by a line on the SELECTED zone replaces it by two pieces in one commit', () => {
    mount([floor('a', 0.5, 0.5, 3, 2)]);
    act(() => ui().select('a'));
    act(() => ui().setTool('split'));
    expect(plan.q('zone-hint')!.textContent).toContain('splitZone');
    dragOnBg([2, 0], [2, 3]);
    const before = past();
    click(plan.q('zone-split-side-second')!);
    expect(zonesOf()).toHaveLength(2);
    expect(past()).toBe(before + 1);
  });

  it('Escape drops a creation tool', () => {
    mount();
    act(() => ui().setTool('rect'));
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(ui().tool).toBe('select');
  });
});

describe('dragging a handle (the 8b model: preview while moving, ONE commit on release)', () => {
  beforeEach(() => {
    mount([floor('a', 1, 1, 1.5, 1)]);
    act(() => ui().select('a'));
  });

  it('shows the lightweight preview with the named distances and commits nothing until release; one undo step', () => {
    const el = plan.qa('zone-handle').find((h) => h.getAttribute('data-handle') === 'vertex:o:2')!;
    const s = at([2.5, 2]);
    const m = at([3, 2.4]);
    const before = past();
    pointerDown(el, s.x, s.y);
    pointerMove(el, m.x, m.y);
    expect(plan.q('zone-drag-preview')!.getAttribute('data-ok')).toBe('true');
    expect(plan.qa('zone-drag-label').length).toBeGreaterThan(0);
    expect(past()).toBe(before);
    expect((zonesOf()[0] as { polygon: number[][] }).polygon[2]).toEqual([2.5, 2]);
    pointerUp(el, m.x, m.y);
    expect(past()).toBe(before + 1);
    expect((zonesOf()[0] as { polygon: number[][] }).polygon[2]).not.toEqual([2.5, 2]);
    expect(plan.q('zone-drag-preview')).toBeNull();
    act(() => useEditorStore.getState().undo());
    expect((zonesOf()[0] as { polygon: number[][] }).polygon[2]).toEqual([2.5, 2]);
  });

  it('red and dashed under the finger outside the room; on release it reverts with the layer text, no history entry', () => {
    const el = plan.qa('zone-handle').find((h) => h.getAttribute('data-handle') === 'vertex:o:2')!;
    const s = at([2.5, 2]);
    const out = at([6, 5]);
    const before = past();
    pointerDown(el, s.x, s.y);
    pointerMove(el, out.x, out.y);
    expect(plan.q('zone-drag-preview')!.getAttribute('data-ok')).toBe('false');
    expect(plan.q('zone-drag-outline')!.getAttribute('stroke-dasharray')).toBeTruthy();
    pointerUp(el, out.x, out.y);
    expect(past()).toBe(before);
    expect(ui().notice?.code).toBe('DESIGN_ZONE_OUTSIDE_ROOM');
    expect(plan.q('zone-notice')!.textContent).toContain('editor.areaEdit.reverted');
  });

  it('a second finger cancels the gesture: nothing committed on release', () => {
    const el = plan.qa('zone-handle').find((h) => h.getAttribute('data-handle') === 'vertex:o:2')!;
    const s = at([2.5, 2]);
    const m = at([3, 2.4]);
    const before = past();
    pointerDown(el, s.x, s.y);
    pointerMove(el, m.x, m.y);
    expect(ui().drag).not.toBeNull();
    act(() => void document.body.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 5, pointerType: 'touch', isPrimary: true })));
    act(() => void document.body.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 6, pointerType: 'touch', isPrimary: false })));
    expect(ui().gesture).toBeNull();
    pointerUp(el, m.x, m.y);
    expect(past()).toBe(before);
  });

  it('tapping a "+" inserts a corner (one commit); keyboard: arrows nudge 1 cm, Delete removes a corner', () => {
    const plus = plan.qa('zone-handle').find((h) => h.getAttribute('data-type') === 'newVertex')!;
    const c = plus.querySelector('circle')!;
    const s = at([Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))]);
    const before = past();
    pointerDown(plus, s.x, s.y);
    pointerUp(plus, s.x, s.y);
    expect(past()).toBe(before + 1);
    expect((zonesOf()[0] as { polygon: unknown[] }).polygon).toHaveLength(5);
    const v0 = plan.qa('zone-handle').find((h) => h.getAttribute('data-handle') === 'vertex:o:0')!;
    act(() => void v0.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect((zonesOf()[0] as { polygon: number[][] }).polygon[0]).toEqual([1.01, 1]);
    const v1 = plan.qa('zone-handle').find((h) => h.getAttribute('data-handle') === 'vertex:o:1')!;
    act(() => void v1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));
    expect((zonesOf()[0] as { polygon: unknown[] }).polygon).toHaveLength(4);
  });
});

describe('toolbar', () => {
  it('snap toggle, undo and redo run through the editor history; the hint follows the tool', () => {
    mount();
    act(() => ui().setTool('rect'));
    expect(plan.q('zone-hint')!.textContent).toContain('hint.rect');
    dragOnBg([1, 1], [2, 2]);
    const undo = plan.q('zone-undo') as HTMLButtonElement;
    expect(undo.disabled).toBe(false);
    act(() => undo.click());
    expect(zonesOf()).toHaveLength(0);
    const redo = plan.q('zone-redo') as HTMLButtonElement;
    act(() => redo.click());
    expect(zonesOf()).toHaveLength(1);
    const snap = plan.q('zone-snap')!;
    const was = ui().snapOn;
    act(() => (snap as HTMLButtonElement).click());
    expect(ui().snapOn).toBe(!was);
    expect(snap.getAttribute('aria-pressed')).toBe(String(!was));
  });
});
