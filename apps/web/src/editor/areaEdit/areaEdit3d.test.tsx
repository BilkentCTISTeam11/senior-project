// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Group, Mesh, MeshBasicMaterial, CircleGeometry, PerspectiveCamera, Raycaster, Vector3 } from 'three';
import { newEditHistory } from '@keyif/scene-engine';
import type { CeilingArea, RaisedArea, RoomDocument, Vec2 } from '@keyif/scene-schema';
import { useAreaEdit, resetAreaEditForTests } from '../areaEdit.store';
import { useAreaHighlight } from '../areaHighlight.store';
import { listDraftFromRoom, parseLists } from '../sheets/areaListDraft';
import { areaEdit3dEnabled } from '../sheets/areaListGate';
import { resetTouchGestureForTests } from '../three/touchGesture';
import { cancelAreaEditGesture } from '../three/SecondFingerCancel';
import { roomWith } from './areaEditTestKit';
import { planRoomFrom } from './areaEditDraft';
import { HandleGestures, type PressEvent } from './areaEdit3dController';
import { HANDLE_POLAR_LIMIT_DEG, isEdit3dMode, isTooFlat, metresPerPxAt, pointerOnPlane, polarFromVerticalDeg } from './areaEdit3d';
import { deepEqual, draftAreasOver } from './draftShellRoom';
import { dim } from './AreaEditHandles3D';
import { roomListsSource, type SourceHandle } from './handleSource';

// Counters for "nothing heavy per pointer move": every engine entry the web code could call that extrudes or validates.
const spies = vi.hoisted(() => ({ counts: {} as Record<string, number> }));
vi.mock('@keyif/scene-engine', async (original) => {
  const actual = await original<Record<string, unknown>>();
  const wrap = (name: string) => {
    const fn = actual[name] as (...a: unknown[]) => unknown;
    return (...a: unknown[]) => {
      spies.counts[name] = (spies.counts[name] ?? 0) + 1;
      return fn(...a);
    };
  };
  const out: Record<string, unknown> = { ...actual };
  for (const n of ['extrudeRoom', 'ceilingFaces', 'validateRaisedAreas', 'validateCeilingAreas', 'releaseDrag', 'applyDrag']) if (typeof actual[n] === 'function') out[n] = wrap(n);
  return out;
});

vi.mock('@react-three/fiber', () => ({ useFrame: () => undefined, useThree: () => ({}) }));
vi.mock('@react-three/drei', () => ({ Html: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const raised = (id: string, x: number, z: number, w: number, d: number, elevation = 0.2): RaisedArea => ({ id, x, z, width: w, depth: d, elevation });
const A = raised('a', 1, 1, 1.5, 1);
const C: CeilingArea = { id: 'c', x: 0.5, z: 0.5, width: 2, depth: 2, elevation: 0.3 };
const W = 800;
const H = 600;
const RECT = { left: 0, top: 0, width: W, height: H };

let camera: PerspectiveCamera;
const lookDownFrom = (pos: [number, number, number], at: [number, number, number]) => {
  camera.position.set(...pos);
  camera.up.set(0, 0, -1);
  camera.lookAt(...at);
  camera.updateMatrixWorld(true);
};
/** Client pixels of world point (x, y, z) through the test camera. */
const client = (x: number, y: number, z: number) => {
  const v = new Vector3(x, y, z).project(camera);
  return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
};

function seed(room: RoomDocument) {
  resetAreaEditForTests();
  resetTouchGestureForTests();
  useAreaHighlight.getState().clear();
  const draft = listDraftFromRoom(room);
  useAreaEdit.setState({ owner: Symbol('t'), history: newEditHistory(draft), editing: true, edit3d: true });
  const parsed = parseLists(draft, room.floorPolygon);
  if (!parsed.ok) throw new Error('seed');
  useAreaEdit.getState().publish(planRoomFrom(room, room.floorPolygon, room.ceilingHeight, parsed), parsed);
}
const select = (kind: 'raised' | 'ceiling', id: string) => useAreaEdit.getState().select({ kind, id });
const history = () => useAreaEdit.getState().history!;
const handle = (key: string): SourceHandle => roomListsSource.handles().find((h) => h.key === key)!;

const ev = (type: string, x: number, y: number, init: { id?: number; pointerType?: string; primary?: boolean } = {}) =>
  Object.assign(new Event(type), { pointerId: init.id ?? 1, pointerType: init.pointerType ?? 'mouse', isPrimary: init.primary ?? true, clientX: x, clientY: y });
const fireWindow = (type: string, x = 0, y = 0, init?: Parameters<typeof ev>[3]) => act(() => void window.dispatchEvent(ev(type, x, y, init)));
const pressEvent = (x: number, y: number, over: Partial<PressEvent> = {}): PressEvent & { stopPropagation: ReturnType<typeof vi.fn> } => ({
  pointerId: 1,
  button: 0,
  pointerType: 'mouse',
  clientX: x,
  clientY: y,
  target: { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() } as unknown as Element,
  stopPropagation: vi.fn(),
  ...over,
}) as never;

let gestures: HandleGestures;
const orbit = { enabled: true };
const deps = () => ({ source: roomListsSource, camera: () => camera, rect: () => RECT, frame: (cb: () => void) => (cb(), 1), unframe: () => undefined, controls: () => orbit });
beforeEach(() => {
  spies.counts = {};
  camera = new PerspectiveCamera(50, W / H, 0.1, 100);
  lookDownFrom([2, 9, 1.5], [2, 0, 1.5]);
  seed(roomWith([A], [C]));
  select('raised', 'a');
  orbit.enabled = true;
  vi.stubEnv('VITE_AREA_EDIT', '1');
  vi.stubEnv('VITE_AREA_EDIT_3D', '1');
  gestures = new HandleGestures(deps());
  gestures.start();
});
afterEach(() => {
  gestures.dispose();
  resetAreaEditForTests();
  resetTouchGestureForTests();
  vi.unstubAllEnvs();
});

describe('LV-8b step 4: placement at the right elevation (HandleSource over the room lists)', () => {
  it('a raised rectangle: 4 corner dots + 4 edge mids on the plane at its floor height', () => {
    const hs = roomListsSource.handles();
    expect(hs).toHaveLength(8);
    expect(hs.every((h) => h.elevation === 0.2)).toBe(true);
    expect(hs.filter((h) => h.role === 'point')).toHaveLength(4);
    expect(handle('corner:0').point).toEqual([1, 1]);
    expect(handle('edge:1').role).toBe('mid');
  });

  it('a ceiling area hangs at ceiling height minus its drop', () => {
    select('ceiling', 'c');
    const hs = roomListsSource.handles();
    expect(hs.length).toBeGreaterThan(0);
    expect(hs.every((h) => Math.abs(h.elevation - (2.7 - 0.3)) < 1e-9)).toBe(true);
  });

  it('nothing selected, or a grouped zone: no handles', () => {
    useAreaEdit.getState().select(null);
    expect(roomListsSource.handles()).toEqual([]);
  });
});

describe('LV-8b step 4: pure 3D geometry', () => {
  it('the pointer ray meets the zone plane at the projected point; behind or parallel is null', () => {
    const p = client(1.5, 0.2, 2);
    const at = pointerOnPlane(new Raycaster(), camera, RECT, p.x, p.y, 0.2)!;
    expect(at[0]).toBeCloseTo(1.5, 6);
    expect(at[1]).toBeCloseTo(2, 6);
    expect(pointerOnPlane(new Raycaster(), camera, RECT, p.x, p.y, 20)).toBeNull();
    expect(pointerOnPlane(new Raycaster(), camera, { ...RECT, width: 0 }, 1, 1, 0)).toBeNull();
  });

  it('polar angle: straight down is steep enough, a 80 deg view is blocked, the limit is 75', () => {
    expect(polarFromVerticalDeg(camera)).toBeLessThan(1);
    expect(isTooFlat(camera)).toBe(false);
    lookDownFrom([2, 1, 9], [2, 0, 1.5]);
    expect(polarFromVerticalDeg(camera)).toBeGreaterThan(HANDLE_POLAR_LIMIT_DEG);
    expect(isTooFlat(camera)).toBe(true);
  });

  it('metres per pixel follows the distance; modes that offer the handles are the three 3D ones', () => {
    const near = metresPerPxAt(camera, new Vector3(2, 6, 1.5), H);
    const far = metresPerPxAt(camera, new Vector3(2, 0, 1.5), H);
    expect(far).toBeGreaterThan(near);
    expect(isEdit3dMode('ORBIT') && isEdit3dMode('TOP_3D') && isEdit3dMode('DOLLHOUSE')).toBe(true);
    expect(['ELEVATION', 'WALKTHROUGH', 'TOP_DOWN', 'FLOOR_PLAN'].some((m) => isEdit3dMode(m as never))).toBe(false);
  });
});

describe('LV-8b step 4: a handle drag in 3D', () => {
  const dragTo = (key: string, to: Vec2[], release = true) => {
    const h = handle(key);
    const s = client(h.point[0], h.elevation, h.point[1]);
    expect(gestures.press(h, pressEvent(s.x, s.y))).toBe(true);
    for (const p of to) {
      const q = client(p[0], h.elevation, p[1]);
      fireWindow('pointermove', q.x, q.y);
    }
    if (release) {
      const last = client(to[to.length - 1]![0], h.elevation, to[to.length - 1]![1]);
      fireWindow('pointerup', last.x, last.y);
    }
  };

  it('moves are previews only; release commits ONE history entry through the store, and the gesture is over', () => {
    const before = history();
    let historyChanges = 0;
    const off = useAreaEdit.subscribe((s, p) => void (s.history !== p.history && historyChanges++));
    dragTo('corner:0', [[0.9, 0.9], [0.7, 0.6], [0.5, 0.5]], false);
    // mid-drag: the store carries a preview, the history is untouched, no heavy engine entry ran
    expect(useAreaEdit.getState().gesture?.handle).toEqual({ type: 'corner', index: 0 });
    expect(useAreaEdit.getState().drag?.ok).toBe(true);
    expect(history()).toBe(before);
    expect(historyChanges).toBe(0);
    expect(spies.counts.applyDrag).toBeGreaterThan(0);
    for (const n of ['extrudeRoom', 'ceilingFaces', 'validateRaisedAreas', 'validateCeilingAreas', 'releaseDrag']) expect(spies.counts[n] ?? 0).toBe(0);
    const q = client(0.5, 0.2, 0.5);
    fireWindow('pointerup', q.x, q.y);
    off();
    expect(historyChanges).toBe(1);
    expect(history().past).toHaveLength(1);
    expect(spies.counts.releaseDrag).toBe(1);
    const base = history().draft.raised[0]!.base as RaisedArea;
    expect(base.x).toBeCloseTo(0.5, 2);
    expect(base.z).toBeCloseTo(0.5, 2);
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(useAreaEdit.getState().drag).toBeNull();
    expect(gestures.active).toBe(false);
  });

  it('the press is consumed (no orbit under it) and the pointer is captured; a tap commits nothing', () => {
    const h = handle('corner:0');
    const s = client(1, 0.2, 1);
    const e = pressEvent(s.x, s.y);
    expect(gestures.press(h, e)).toBe(true);
    expect(e.stopPropagation).toHaveBeenCalled();
    expect((e.target as unknown as { setPointerCapture: ReturnType<typeof vi.fn> }).setPointerCapture).toHaveBeenCalledWith(1);
    expect(useAreaEdit.getState().gesture).not.toBeNull();
    fireWindow('pointerup', s.x, s.y);
    expect(history().past).toHaveLength(0);
    expect(useAreaEdit.getState().gesture).toBeNull();
  });

  it('an unbuildable release (outside the room) reverts with a named notice and no history entry', () => {
    dragTo('corner:2', [[8, 8]]);
    expect(history().past).toHaveLength(0);
    expect(history().draft.raised[0]!.base).toEqual(A);
    expect(useAreaEdit.getState().notice).not.toBeNull();
  });

  it('a second finger cancels (no history entry) and the later release commits nothing', () => {
    const h = handle('corner:0');
    const s = client(1, 0.2, 1);
    fireWindow('pointerdown', s.x, s.y, { pointerType: 'touch', id: 1, primary: true });
    expect(gestures.press(h, pressEvent(s.x, s.y, { pointerType: 'touch' }))).toBe(true);
    const q = client(0.6, 0.2, 0.6);
    fireWindow('pointermove', q.x, q.y, { pointerType: 'touch' });
    expect(useAreaEdit.getState().drag).not.toBeNull();
    fireWindow('pointerdown', 10, 10, { pointerType: 'touch', id: 2, primary: false });
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(useAreaEdit.getState().drag).toBeNull();
    expect(gestures.active).toBe(false);
    fireWindow('pointerup', q.x, q.y, { pointerType: 'touch' });
    expect(history().past).toHaveLength(0);
    expect(history().draft.raised[0]!.base).toEqual(A);
  });

  it('a second finger never STARTS a drag even on a handle', () => {
    fireWindow('pointerdown', 5, 5, { pointerType: 'touch', id: 1, primary: true });
    fireWindow('pointerdown', 9, 9, { pointerType: 'touch', id: 2, primary: false });
    const e = pressEvent(100, 100, { pointerType: 'touch', pointerId: 2 });
    expect(gestures.press(handle('corner:0'), e)).toBe(false);
    expect(e.stopPropagation).not.toHaveBeenCalled();
    expect(useAreaEdit.getState().gesture).toBeNull();
  });

  it('the CameraRig / SecondFingerCancel hand-over (store cancel) also stops the controller; Esc cancels too', () => {
    dragTo('corner:0', [[0.8, 0.8]], false);
    expect(cancelAreaEditGesture()).toBe(true);
    expect(gestures.active).toBe(false);
    expect(useAreaEdit.getState().gesture).toBeNull();
    dragTo('corner:0', [[0.8, 0.8]], false);
    act(() => void window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' })));
    expect(gestures.active).toBe(false);
    expect(useAreaEdit.getState().gesture).toBeNull();
    fireWindow('pointerup');
    expect(history().past).toHaveLength(0);
  });

  it('a camera flatter than 75 degrees refuses the press and leaves it to the orbit', () => {
    lookDownFrom([2, 1, 9], [2, 0, 1.5]);
    const e = pressEvent(400, 300);
    expect(gestures.press(handle('corner:0'), e)).toBe(false);
    expect(e.stopPropagation).not.toHaveBeenCalled();
    expect(useAreaEdit.getState().gesture).toBeNull();
  });

  it('a non-primary mouse button does not start a drag', () => {
    expect(gestures.press(handle('corner:0'), pressEvent(1, 1, { button: 2 }))).toBe(false);
    expect(useAreaEdit.getState().gesture).toBeNull();
  });

  it('two drags of one zone are two history entries (unique gesture keys)', () => {
    dragTo('corner:0', [[0.8, 0.8]]);
    dragTo('corner:0', [[0.6, 0.6]]);
    expect(history().past).toHaveLength(2);
  });
});

describe('LV-8b step 4: flags and the draft source', () => {
  it('both flags default OFF; the 3D flag needs the plan flag too', () => {
    vi.unstubAllEnvs();
    expect(areaEdit3dEnabled()).toBe(false);
    expect(areaEdit3dEnabled('1', '')).toBe(false);
    expect(areaEdit3dEnabled('', '1')).toBe(false);
    expect(areaEdit3dEnabled('1', '1')).toBe(true);
  });

  it('draftAreasOver returns the SAME room when the draft equals the stored lists (no shell rebuild on opening the list)', () => {
    const stored = roomWith([A], [C]);
    const draft = planRoomFrom(stored, stored.floorPolygon, stored.ceilingHeight, { raised: [{ ...A }], ceiling: [{ ...C }], frame: null });
    expect(draftAreasOver(stored, draft)).toBe(stored);
  });

  it('a changed draft replaces only the three list fields', () => {
    const stored = roomWith([A], [C]);
    const moved = { ...A, x: 0.5 };
    const draft = planRoomFrom(stored, [[0, 0], [9, 0], [9, 9], [0, 9]], 3.3, { raised: [moved], ceiling: [C], frame: null });
    const shell = draftAreasOver(stored, draft);
    expect(shell.raisedAreas).toEqual([moved]);
    expect(shell.floorPolygon).toBe(stored.floorPolygon);
    expect(shell.ceilingHeight).toBe(stored.ceilingHeight);
  });
});

describe('LV-8b step 4: review fixes', () => {
  const press = () => {
    const h = handle('corner:0');
    const sp = client(1, 0.2, 1);
    return { h, sp, ok: gestures.press(h, pressEvent(sp.x, sp.y)) };
  };

  it('the orbit controls are switched off synchronously at the press, before any React commit', () => {
    expect(orbit.enabled).toBe(true);
    expect(press().ok).toBe(true);
    expect(orbit.enabled).toBe(false); // no act(), no render happened
  });

  it('a refused press leaves the orbit on', () => {
    lookDownFrom([2, 1, 9], [2, 0, 1.5]);
    expect(press().ok).toBe(false);
    expect(orbit.enabled).toBe(true);
  });

  it('StrictMode: a discarded instance leaks nothing and a dispose/start cycle re-arms Esc, blur and the second finger', () => {
    const c = new HandleGestures(deps());
    c.start();
    c.start(); // idempotent
    c.dispose();
    c.dispose(); // idempotent
    c.start(); // re-armed (StrictMode's effect cleanup then re-run)
    gestures.dispose(); // the beforeEach controller is out of the way
    const h = handle('corner:0');
    const sp = client(1, 0.2, 1);
    expect(c.press(h, pressEvent(sp.x, sp.y))).toBe(true);
    act(() => void window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' })));
    expect(c.active).toBe(false);
    expect(c.press(h, pressEvent(sp.x, sp.y))).toBe(true);
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(c.active).toBe(false);
    fireWindow('pointerdown', 1, 1, { pointerType: 'touch', id: 1 });
    expect(c.press(h, pressEvent(sp.x, sp.y, { pointerType: 'touch' }))).toBe(true);
    fireWindow('pointerdown', 2, 2, { pointerType: 'touch', id: 2, primary: false });
    expect(c.active).toBe(false);
    expect(history().past).toHaveLength(0);
    c.dispose();
  });

  it('window blur cancels with no history entry', () => {
    press();
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(gestures.active).toBe(false);
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(history().past).toHaveLength(0);
  });

  it('unmount (dispose) mid-drag cancels cleanly: no history, no gesture, later pointer events do nothing', () => {
    const { sp } = press();
    fireWindow('pointermove', sp.x + 30, sp.y + 30);
    gestures.dispose();
    expect(useAreaEdit.getState().gesture).toBeNull();
    fireWindow('pointerup', sp.x + 30, sp.y + 30);
    expect(history().past).toHaveLength(0);
  });

  it('pointercancel through the controller cancels instead of committing', () => {
    const { sp } = press();
    fireWindow('pointermove', sp.x + 40, sp.y + 40);
    fireWindow('pointercancel', sp.x + 40, sp.y + 40);
    expect(gestures.active).toBe(false);
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(history().past).toHaveLength(0);
  });

  it('toggling Düzenle resets a stale low-angle flag', () => {
    useAreaEdit.getState().setLowAngle3d(true);
    useAreaEdit.getState().setEdit3d(false);
    expect(useAreaEdit.getState().lowAngle3d).toBe(false);
    useAreaEdit.getState().setLowAngle3d(true);
    useAreaEdit.getState().setEdit3d(true);
    expect(useAreaEdit.getState().lowAngle3d).toBe(false);
  });

  it('dim() dims the drawn parts only and restores them; the invisible hit disc is left alone', () => {
    const g = new Group();
    const hit = new Mesh(new CircleGeometry(1), new MeshBasicMaterial({ visible: false }));
    const dot = new Mesh(new CircleGeometry(1), new MeshBasicMaterial({ transparent: true }));
    g.add(hit, dot);
    dim(g, true);
    expect((dot.material as MeshBasicMaterial).opacity).toBe(0.3);
    expect((hit.material as MeshBasicMaterial).opacity).toBe(1);
    dim(g, false);
    expect((dot.material as MeshBasicMaterial).opacity).toBe(1);
  });

  it('flags off or only the plan flag on: no area-edit cancel from the global listeners', () => {
    for (const [edit, d3] of [['', ''], ['1', '']] as const) {
      vi.stubEnv('VITE_AREA_EDIT', edit);
      vi.stubEnv('VITE_AREA_EDIT_3D', d3);
      act(() => void useAreaEdit.getState().beginGesture({ kind: 'raised', areaId: 'a', handle: { type: 'corner', index: 0 } }));
      expect(cancelAreaEditGesture()).toBe(false);
      expect(useAreaEdit.getState().gesture).not.toBeNull();
      act(() => useAreaEdit.getState().endGesture());
    }
  });

  it('metres per pixel uses the depth along the view axis: the same depth off-axis gives the same scale', () => {
    const onAxis = metresPerPxAt(camera, new Vector3(2, 0, 1.5), H);
    const offAxis = metresPerPxAt(camera, new Vector3(6, 0, 1.5), H);
    expect(offAxis).toBeCloseTo(onAxis, 9);
  });

  it('deepEqual ignores key order and undefined fields', () => {
    expect(deepEqual({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1, d: undefined })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
    const stored = roomWith([A], [C]);
    const draft = planRoomFrom(stored, stored.floorPolygon, stored.ceilingHeight, { raised: [{ id: 'a', elevation: 0.2, depth: 1, width: 1.5, z: 1, x: 1 }], ceiling: [C], frame: null });
    expect(draftAreasOver(stored, draft)).toBe(stored);
  });
});
