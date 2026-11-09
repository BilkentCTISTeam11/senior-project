import { beforeEach, describe, expect, it } from 'vitest';
import { dropOf, geometricSize, HANG_MIN_BOTTOM } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { chandelier, hung, onWall, resetStore, roomOf } from '../roomHeight.testFixtures';
import {
  BoxGeometry,
  CylinderGeometry,
  FrontSide,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Vector3,
} from 'three';
import {
  dropCm,
  dropForHandleY,
  handleOffsetY,
  HANDLE_LENGTH,
  snappedDropForHandleY,
  TOUCH_HANDLE_RADIUS,
  touchProxySize,
  worldPerPixel,
} from './dropHandle';

/** Task 61-D: the orange handle drags a chandelier's drop (maths, snapping, one undo entry per drag). */

const size = geometricSize(chandelier);
const state = () => useEditorStore.getState();
const chandelierNow = () => state().scene!.items.find((i) => i.id === 'c')!;
const dropNow = () => dropOf(state().room!, chandelierNow(), size);
/** What the handle's move handler does for a target bottom y. */
const dragTo = (y: number) => state().setItemDrop('c', dropForHandleY(state().room!, chandelierNow(), size, y));

beforeEach(() => resetStore([hung()]));

describe('drop handle maths', () => {
  it('turns a target bottom into a drop below the local ceiling: down = longer drop', () => {
    const room = roomOf(2.85);
    // 285 − 60 cm fixture − bottom 1.95 = 30 cm.
    expect(dropForHandleY(room, hung(), size, 1.95)).toBeCloseTo(0.3, 9);
    expect(dropForHandleY(room, hung(), size, 1.75)).toBeCloseTo(0.5, 9);
    expect(dropCm(0.304)).toBe(30);
  });

  it('snaps to 1 cm, flush within 3 cm, and clamps at the 1 m lowest bottom', () => {
    const room = roomOf(2.85);
    expect(snappedDropForHandleY(room, hung(), size, 1.927)).toBeCloseTo(0.32, 9);
    expect(snappedDropForHandleY(room, hung(), size, 2.25 - 0.025)).toBe(0);
    expect(snappedDropForHandleY(room, hung(), size, 2.3)).toBe(0); // above flush
    expect(snappedDropForHandleY(room, hung(), size, 0.2)).toBeCloseTo(2.85 - 0.6 - HANG_MIN_BOTTOM, 9);
  });
});

describe('dragging the handle (store)', () => {
  it('a whole drag is one undo entry; the drop follows 1 cm steps and flush snapping', () => {
    state().setDragging(true, 1);
    for (const y of [1.9, 1.8, 1.733]) dragTo(y);
    expect(dropNow()).toBeCloseTo(0.52, 6);
    dragTo(2.23); // 2 cm below the ceiling → flush
    expect(dropNow()).toBe(0);
    dragTo(1.65);
    state().setDragging(false, 1);
    expect(dropNow()).toBeCloseTo(0.6, 6);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(chandelierNow().position.y).toBeCloseTo(1.95, 6);
  });

  it('cannot drag the bottom under 1 m', () => {
    state().setDragging(true, 1);
    dragTo(0.1);
    state().setDragging(false, 1);
    expect(chandelierNow().position.y).toBeCloseTo(HANG_MIN_BOTTOM, 6);
  });

  it('a wall item keeps its absolute height drag (setItemHeight)', () => {
    resetStore([onWall('a', 'ac', 2, 1.5, 1.5)]);
    state().setItemHeight('a', 1.2345);
    expect(state().scene!.items[0]!.position.y).toBeCloseTo(1.235, 6); // mm rounding, no cm snap
  });
});

describe('review N5: a flush chandelier\'s handle is not hidden behind the ceiling', () => {
  // 200 cm room; a 60 cm chandelier flush with the ceiling (top 2.00, bottom 1.40); a camera inside the room.
  function hitsFrom(camera: Vector3, hanging: boolean) {
    const scene = new Scene();
    const ceiling = new Mesh(new PlaneGeometry(10, 10), new MeshBasicMaterial({ side: FrontSide }));
    ceiling.rotation.x = Math.PI / 2; // faces down, into the room
    ceiling.position.set(2, 2, 2);
    ceiling.name = 'ceiling';
    const fixture = new Mesh(new BoxGeometry(0.6, 0.6, 0.6), new MeshBasicMaterial());
    fixture.position.set(2, 1.4 + 0.3, 2);
    fixture.name = 'fixture';
    const handle = new Mesh(new CylinderGeometry(0.065, 0.065, HANDLE_LENGTH, 12), new MeshBasicMaterial());
    handle.position.set(2, 1.4 + handleOffsetY(hanging, 0.6), 2);
    handle.name = 'handle';
    scene.add(ceiling, fixture, handle);
    scene.updateMatrixWorld(true);
    const raycaster = new Raycaster(camera, handle.position.clone().sub(camera).normalize());
    return raycaster.intersectObjects(scene.children).map((hit) => hit.object.name);
  }

  it('sits below a chandelier and is the first hit from an in-room camera', () => {
    expect(handleOffsetY(true, 0.6)).toBeCloseTo(-0.1, 9);
    expect(handleOffsetY(false, 0.3)).toBeCloseTo(0.4, 9); // wall items keep it above their top
    for (const eye of [new Vector3(2, 1.6, 4.5), new Vector3(0.5, 1.2, 0.5), new Vector3(3.5, 0.6, 2)]) {
      expect(hitsFrom(eye, true)[0]).toBe('handle');
      // Where it used to be (above the top, inside the slab) the ceiling (or the fixture) took the ray first.
      expect(hitsFrom(eye, false)[0]).not.toBe('handle');
    }
    expect(hitsFrom(new Vector3(2, 1.6, 4.5), false)[0]).toBe('ceiling');
  });
});

describe('review A-S5: the touch proxy covers at least 44 CSS px', () => {
  it('perspective: grows with distance, never below its base size', () => {
    const camera = new PerspectiveCamera(50, 390 / 844, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const perPx = worldPerPixel(camera, new Vector3(0, 0, 0), 844);
    expect(perPx).toBeCloseTo((2 * 10 * Math.tan((25 * Math.PI) / 180)) / 844, 9);
    const far = touchProxySize(perPx);
    expect((far.radius * 2) / perPx).toBeGreaterThanOrEqual(44 - 1e-6);
    expect(far.length / perPx).toBeGreaterThanOrEqual(44 - 1e-6);
    // Close up, the base 14 cm radius already covers more than 44 px.
    camera.position.set(0, 0, 0.8);
    camera.updateMatrixWorld(true);
    const near = touchProxySize(worldPerPixel(camera, new Vector3(0, 0, 0), 844));
    expect(near.radius).toBe(TOUCH_HANDLE_RADIUS);
    expect(near.length).toBe(HANDLE_LENGTH);
  });

  it('orthographic (plan/elevation): from the frustum height and zoom', () => {
    const camera = new OrthographicCamera(-4, 4, 3, -3, 0.1, 100);
    camera.zoom = 2;
    const perPx = worldPerPixel(camera, new Vector3(), 600);
    expect(perPx).toBeCloseTo(6 / 2 / 600, 9);
    const size = touchProxySize(perPx * 20);
    expect((size.radius * 2) / (perPx * 20)).toBeCloseTo(44, 6);
  });
});
