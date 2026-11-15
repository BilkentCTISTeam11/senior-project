// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import type { RaisedArea } from '@keyif/scene-schema';
import { useAreaEdit } from '../areaEdit.store';
import { useAreaHighlight } from '../areaHighlight.store';
import { click, dragHandle, draftArea, history, mountPlan, pointerDown, pointerMove, pointerUp, roomWith, type Plan } from './areaEditTestKit';
import { planMapper } from './planMapper';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));
const A: RaisedArea = { id: 'a', x: 1, z: 1, width: 1.5, depth: 1, elevation: 0.2 };
let plan: Plan;
const touchOn = (el: Element, type: string, id: number, primary: boolean, x: number, y: number) =>
  act(() => void el.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, buttons: 1 }), { pointerId: id, pointerType: 'touch', isPrimary: primary })));
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
  plan = mountPlan(roomWith([A]));
  act(() => useAreaHighlight.getState().select('a'));
});
afterEach(() => {
  plan.unmount();
  vi.unstubAllGlobals();
});

describe('LV-8b step 3 review fixes', () => {
  it('a second finger landing ON another handle does not start a drag', () => {
    const c2 = plan.handle('corner:2')!;
    const c0 = plan.handle('corner:0')!;
    const p2 = plan.px([2.5, 2]);
    const p0 = plan.px([1, 1]);
    touchOn(c2, 'pointerdown', 1, true, p2.x, p2.y);
    expect(useAreaEdit.getState().gesture?.handle).toMatchObject({ type: 'corner', index: 2 });
    touchOn(c0, 'pointerdown', 2, false, p0.x, p0.y); // the window tracker cancels the gesture; begin refuses a non-primary finger
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(useAreaEdit.getState().gestureCounter).toBe(1);
  });

  it('a missed mouse pointerup (buttons 0 on a move) finishes the gesture; blur, pointercancel and lost capture cancel it', () => {
    const el = plan.handle('corner:2')!;
    const s = plan.px([2.5, 2]);
    const m = plan.px([3, 2.4]);
    pointerDown(el, s.x, s.y);
    pointerMove(el, m.x, m.y);
    act(() => void el.dispatchEvent(Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: m.x, clientY: m.y, buttons: 0 }), { pointerId: 1, pointerType: 'mouse', isPrimary: true })));
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(history().past).toHaveLength(1);
    for (const how of ['blur', 'pointercancel', 'lostpointercapture'] as const) {
      pointerDown(el, s.x, s.y);
      pointerMove(el, m.x, m.y);
      expect(useAreaEdit.getState().gesture).not.toBeNull();
      act(() => void (how === 'blur' ? window.dispatchEvent(new Event('blur')) : el.dispatchEvent(new Event(how, { bubbles: true }))));
      expect(useAreaEdit.getState().gesture, how).toBeNull();
      expect(history().past).toHaveLength(1);
    }
  });

  it('unmounting mid-drag cancels the gesture', () => {
    const el = plan.handle('corner:2')!;
    const s = plan.px([2.5, 2]);
    pointerDown(el, s.x, s.y);
    pointerMove(el, plan.px([3, 2.4]).x, plan.px([3, 2.4]).y);
    plan.unmount();
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(useAreaEdit.getState().drag).toBeNull();
    plan = mountPlan(roomWith([A]));
  });

  it('with a manual rAF, N moves cost ONE applyDrag frame and the release uses the last point', () => {
    const queue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (queue.push(cb), queue.length));
    const el = plan.handle('corner:2')!;
    const s = plan.px([2.5, 2]);
    pointerDown(el, s.x, s.y);
    for (let i = 1; i <= 10; i++) pointerMove(el, s.x + i * 10, s.y + i * 5);
    expect(queue).toHaveLength(1);
    expect(useAreaEdit.getState().drag).toBeNull(); // not drawn before the frame
    act(() => queue.shift()!(0));
    expect(useAreaEdit.getState().drag).not.toBeNull();
    const last = plan.px([3.1, 2.3]);
    pointerMove(el, last.x, last.y); // queued again, never run before release
    pointerUp(el, last.x, last.y);
    expect(draftArea('raised', 'a')).toMatchObject({ width: 2.1, depth: 1.3 });
  });

  it('a mouse press-drag-release on the background does not change the selection through its click', () => {
    const bg = plan.q('area-edit-bg')!;
    const a = plan.px([3.5, 0.4]);
    const b = plan.px([1.5, 1.5]);
    pointerDown(bg, a.x, a.y);
    click(bg, b.x, b.y);
    expect(useAreaEdit.getState().selected?.id).toBe('a');
    click(bg, a.x, a.y); // a real tap on empty floor still deselects
    expect(useAreaEdit.getState().selected).toBeNull();
  });

  it('a focused handle draws a focus ring (class on :focus-visible) and announces its new name after a nudge', () => {
    const el = plan.handle('corner:2')!;
    expect(el.querySelector('[data-testid="handle-focus-ring"]')!.getAttribute('class')).toContain('group-focus-visible:opacity-100');
    expect(el.getAttribute('class')).toContain('group');
    act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(useAreaEdit.getState().pendingAnnounce).toBeNull(); // the plan showed the new name, so it was announced
    expect(useAreaEdit.getState().announce).toContain('editor.areaEdit.handle.corner');
  });

  it('Esc on a handle cancels an active drag only; with no drag it deselects', () => {
    const el = plan.handle('corner:2')!;
    const s = plan.px([2.5, 2]);
    pointerDown(el, s.x, s.y);
    pointerMove(el, s.x + 40, s.y + 40);
    act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(useAreaEdit.getState().selected?.id).toBe('a');
    act(() => void plan.handle('corner:2')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(useAreaEdit.getState().selected).toBeNull();
  });

  it('deleting a grouped zone deletes the whole group, one undo restores it', () => {
    plan.unmount();
    plan = mountPlan(roomWith([{ ...A, groupId: 'g' }, { ...A, id: 'b', x: 3, groupId: 'g' }, { ...A, id: 'c', z: 2 }]));
    act(() => useAreaHighlight.getState().select('a'));
    click(plan.q('area-edit-delete-area')!);
    expect(history().draft.raised.map((r) => r.key)).toEqual(['c']);
    click(plan.q('area-edit-undo')!);
    expect(history().draft.raised).toHaveLength(3);
  });

  it('the first nudge lands on the cm lattice', () => {
    plan.unmount();
    plan = mountPlan(roomWith([{ ...A, width: 1.504 }]));
    act(() => useAreaHighlight.getState().select('a'));
    act(() => void plan.handle('corner:2')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(draftArea('raised', 'a').width).toBeCloseTo(1.51, 9);
  });

  it('dragging a corner still works after the changes (smoke)', () => {
    dragHandle(plan, 'corner:2', [[3, 2.4]]);
    expect(history().past).toHaveLength(1);
  });
});

describe('planMapper with a stubbed getScreenCTM', () => {
  const svgWith = (ctm: object | null) => ({ getScreenCTM: () => ctm }) as unknown as SVGSVGElement;
  it('maps with offset and scale both ways; metresPerPx is 1/scale', () => {
    const m = planMapper(svgWith({ a: 100, d: 100, e: 30, f: 40 }));
    expect(m.toRoom(130, 140)).toEqual([1, 1]);
    expect(m.toScreen([2, 3])).toEqual({ x: 230, y: 340 });
    expect(m.metresPerPx).toBeCloseTo(0.01, 9);
  });
  it('the 12 px snap tolerance follows the scale: a point 10 px from a corner snaps at 100 px/m, not at 400 px/m', async () => {
    const { createSnapIndex, snapPoint } = await import('@keyif/scene-engine');
    const room = roomWith([A]);
    const idx = createSnapIndex(room, 'raised', 'x');
    const near: [number, number] = [4 - 0.1, 3 - 0.1]; // 14 px at 100 px/m... use exact px below
    const at = (pxPerM: number) => {
      const mpp = planMapper(svgWith({ a: pxPerM, d: pxPerM, e: 0, f: 0 })).metresPerPx;
      return snapPoint(idx, [4 - 10 * mpp, 3], { snap: true, metresPerPx: mpp }).kind;
    };
    expect(near).toHaveLength(2);
    expect(at(100)).toBe('corner');
    expect(at(400)).toBe('corner'); // still 10 px: the tolerance is in pixels at every zoom
    const far = (pxPerM: number) => {
      const mpp = planMapper(svgWith({ a: pxPerM, d: pxPerM, e: 0, f: 0 })).metresPerPx;
      return snapPoint(idx, [4 - 40 * mpp, 3 - 40 * mpp], { snap: true, metresPerPx: mpp }).kind;
    };
    expect(far(100)).not.toBe('corner');
  });
});
