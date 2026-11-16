// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { handlesOf, zoneEditRoom, zoneAsArea, type EditableZone } from '@keyif/scene-engine';
import { SceneDocumentSchema, emptyScene, type DesignZone } from '@keyif/scene-schema';
import { useAreaEdit, resetAreaEditForTests } from '../areaEdit.store';
import { HandleGestures, type PressEvent } from '../areaEdit/areaEdit3dController';
import { handleKey } from '../areaEdit/areaEditActions';
import { roomListsSource } from '../areaEdit/handleSource';
import { resetTouchGestureForTests } from '../three/touchGesture';
import { useEditorStore } from '../editor.store';
import { loadScene, room as flatRoom } from '../recessTestKit';
import { zonesOf, createZone, rectPolygon } from './designZoneActions';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from './designZones.store';
import { zonePlaneY, zoneSource } from './zoneHandleSource';
import { dragPreviewY } from '../areaEdit/AreaEditHandles3D';

vi.mock('@react-three/fiber', () => ({ useFrame: () => undefined, useThree: () => ({}) }));
vi.mock('@react-three/drei', () => ({ Html: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Room 6 x 6 (`recessTestKit`). The zone adapter over the 8b `HandleSource`: same handles, same preview, ONE commit on release into the editor history. */
const zones = (list: unknown[]): DesignZone[] => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list }).designZones as DesignZone[];
const W = 800;
const H = 600;
const RECT = { left: 0, top: 0, width: W, height: H };
let camera: PerspectiveCamera;
const client = (x: number, y: number, z: number) => {
  const v = new Vector3(x, y, z).project(camera);
  return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
};
const ev = (type: string, x: number, y: number) => Object.assign(new Event(type), { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y });
const fireWindow = (type: string, x = 0, y = 0) => act(() => void window.dispatchEvent(ev(type, x, y)));
const press = (x: number, y: number): PressEvent => ({ pointerId: 1, button: 0, pointerType: 'mouse', clientX: x, clientY: y, target: { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() } as unknown as Element, stopPropagation: vi.fn() });
const handle = (key: string) => zoneSource.handles().find((h) => h.key === key)!;
const past = () => useEditorStore.getState().past.length;

let gestures: HandleGestures;
const orbit = { enabled: true };
beforeEach(() => {
  resetAreaEditForTests();
  resetDesignZoneEditForTests();
  resetTouchGestureForTests();
  camera = new PerspectiveCamera(50, W / H, 0.1, 100);
  camera.position.set(3, 12, 3);
  camera.up.set(0, 0, -1);
  camera.lookAt(3, 0, 3);
  camera.updateMatrixWorld(true);
  loadScene({ ...emptyScene('r'), designZones: zones([{ id: 'a', kind: 'FLOOR_ZONE', polygon: [[1, 1], [3, 1], [3, 3], [1, 3]], finish: { key: 'floor/tile-grey' } }]) }, []);
  useDesignZoneEdit.getState().open('FLOOR');
  useDesignZoneEdit.getState().select('a');
  orbit.enabled = true;
  gestures = new HandleGestures({ source: zoneSource, camera: () => camera, rect: () => RECT, frame: (cb) => (cb(), 1), unframe: () => undefined, controls: () => orbit });
  gestures.start();
});
afterEach(() => {
  gestures.dispose();
  resetAreaEditForTests();
  resetDesignZoneEditForTests();
  resetTouchGestureForTests();
});

describe('zone HandleSource adapter', () => {
  it('the handles are the 8b handle model of the zone (same keys as the room-lists source gives an equivalent polygon area)', () => {
    const keys = zoneSource.handles().map((h) => h.key).sort();
    const scratch = zoneEditRoom(flatRoom, zonesOf(), 'FLOOR');
    const eightB = handlesOf(scratch.room, zoneAsArea(zonesOf()[0] as EditableZone)).map((s) => handleKey(s.handle)).sort();
    expect(keys).toEqual(eightB);
    expect(keys.filter((k) => k.startsWith('vertex:o:'))).toHaveLength(4);
    expect(zoneSource.id).toBe('design-zones');
    expect(roomListsSource.id).toBe('room-lists'); // the 8b source is untouched
  });

  it('handles are empty without a selection or with the panel closed', () => {
    useDesignZoneEdit.getState().select(null);
    expect(zoneSource.handles()).toEqual([]);
    useDesignZoneEdit.getState().select('a');
    useDesignZoneEdit.getState().close();
    expect(zoneSource.handles()).toEqual([]);
  });

  it('the handle plane: a floor zone lies on its resolved top (+3 mm), a designed rise on its level, a ceiling zone on its plane', () => {
    expect(zonePlaneY('a')).toBeCloseTo(0.003, 6);
    expect(zoneSource.handles()[0]!.elevation).toBeCloseTo(0.003, 6);
    act(() => void useDesignZoneEdit.getState().open('FLOOR'));
    const id = createZone('FLOOR', rectPolygon([4, 4], [5, 5]))!;
    useEditorStore.getState().commit((s) => ({ ...s, designZones: s.designZones!.map((z) => (z.id === id ? { ...z, elevation: 0.15 } : z)) as DesignZone[] }));
    expect(zonePlaneY(id)).toBeCloseTo(0.153, 6);
    const c = createZone('CEILING', rectPolygon([1, 1], [2, 2]))!;
    expect(zonePlaneY(c)).toBe(3);
    expect(zonePlaneY('missing')).toBeNull();
  });

  it('a 3D press + move + release commits ONCE (one undo step) through the shared gesture fields; the move only previews', () => {
    const h = handle('vertex:o:2');
    const s = client(h.point[0], h.elevation, h.point[1]);
    const m = client(3.8, h.elevation, 3.8);
    const before = past();
    expect(gestures.press(h, press(s.x, s.y))).toBe(true);
    expect(orbit.enabled).toBe(false);
    expect(useAreaEdit.getState().gesture).not.toBeNull(); // the lock CameraRig reads
    fireWindow('pointermove', m.x, m.y);
    expect(useAreaEdit.getState().drag?.ok).toBe(true);
    expect(past()).toBe(before);
    expect((zonesOf()[0] as { polygon: number[][] }).polygon[2]).toEqual([3, 3]);
    fireWindow('pointerup', m.x, m.y);
    expect(past()).toBe(before + 1);
    expect(useAreaEdit.getState().gesture).toBeNull();
    const moved = (zonesOf()[0] as { polygon: number[][] }).polygon[2]!;
    expect(Math.hypot(moved[0]! - 3.8, moved[1]! - 3.8)).toBeLessThan(0.15); // snapped or not, it follows the finger
    act(() => useEditorStore.getState().undo());
    expect((zonesOf()[0] as { polygon: number[][] }).polygon[2]).toEqual([3, 3]);
  });

  it('a drag outside the room shows the zone wording, reverts on release and commits nothing', () => {
    const h = handle('vertex:o:2');
    const s = client(h.point[0], h.elevation, h.point[1]);
    const out = client(8, h.elevation, 8);
    const before = past();
    gestures.press(h, press(s.x, s.y));
    fireWindow('pointermove', out.x, out.y);
    const drag = useAreaEdit.getState().drag!;
    expect(drag.ok).toBe(false);
    expect(drag.issues[0]!.code).toBe('DESIGN_ZONE_OUTSIDE_ROOM');
    fireWindow('pointerup', out.x, out.y);
    expect(past()).toBe(before);
    expect(useDesignZoneEdit.getState().notice?.code).toBe('DESIGN_ZONE_OUTSIDE_ROOM');
  });

  it('a second finger cancels: no history entry, the shared gesture is cleared', () => {
    const h = handle('vertex:o:2');
    const s = client(h.point[0], h.elevation, h.point[1]);
    const m = client(3.8, h.elevation, 3.8);
    const before = past();
    gestures.press(h, press(s.x, s.y));
    fireWindow('pointermove', m.x, m.y);
    act(() => void document.body.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 5, pointerType: 'touch', isPrimary: true })));
    act(() => void document.body.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 6, pointerType: 'touch', isPrimary: false })));
    expect(useAreaEdit.getState().gesture).toBeNull();
    fireWindow('pointerup', m.x, m.y);
    expect(past()).toBe(before);
  });

  it('begin returns null when no zone is selected', () => {
    const h = handle('vertex:o:2');
    useDesignZoneEdit.getState().select(null);
    expect(zoneSource.begin(h)).toBeNull();
  });

  it('exclusive with the 8b session: the gesture is tagged "zones"; a second begin while one is live returns null; opening the zone editor turns the 8b 3D edit off', () => {
    useAreaEdit.setState({ edit3d: true, selected: { kind: 'raised', id: 'x' } });
    useDesignZoneEdit.getState().select('a');
    expect(useAreaEdit.getState().edit3d).toBe(false);
    expect(useAreaEdit.getState().selected).toBeNull();
    const h = handle('vertex:o:2');
    const s1 = zoneSource.begin(h)!;
    expect(useAreaEdit.getState().gesture?.owner).toBe('zones');
    expect(zoneSource.begin(h)).toBeNull();
    s1.cancel();
    expect(useAreaEdit.getState().gesture).toBeNull();
    useAreaEdit.setState({ edit3d: true });
    useDesignZoneEdit.getState().open('FLOOR');
    expect(useAreaEdit.getState().edit3d).toBe(false);
  });

  it('the drag preview outline sits at the zone plane (+1 cm), not at y 0, when the zone is not in the 8b draft room', () => {
    const s = { draftRoom: null, gesture: { kind: 'raised' as const, areaId: 'a' } };
    expect(dragPreviewY(s, () => 2.6)).toBeCloseTo(2.61, 6);
    expect(dragPreviewY(s)).toBe(0);
    expect(dragPreviewY(s, () => zonePlaneY('a'))).toBeCloseTo(0.013, 6);
  });
});
