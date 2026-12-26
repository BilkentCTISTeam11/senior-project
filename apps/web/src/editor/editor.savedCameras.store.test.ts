import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SAVED_CAMERAS_MAX, type SceneDocument } from '@keyif/scene-schema';
import { missingSceneCapabilities } from './editor.api';
import { useEditorStore, VIEWER_ACTIONS } from './editor.store';
import { counter, hostItem, loadScene, room, sceneOf, state } from './recessTestKit';
import { nextCameraName, registerSavedCameraSource, type SavedCameraSourcePose } from './savedCameraSource';

/** S1-01 §4 / §7 (store): saved cameras are scene content outside undo (D2), saved from the rig's live pose, restored as a request. */
const POSE: SavedCameraSourcePose = { mode: 'ORBIT', position: [4.123456789, 2.5, 6.75], target: [1.5, 0.945, 2.25], fov: 50, aspect: 1.6 };
let live: SavedCameraSourcePose | null = POSE;
let unregister: () => void;

const write = (patch: Partial<ReturnType<typeof state>>) => useEditorStore.setState(patch);
const cameras = () => state().scene?.cameras ?? [];
const save = (name = 'H1') => state().saveCamera(name);
const savedId = (name = 'H1') => {
  const result = save(name);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
};
const moved = (scene: SceneDocument): SceneDocument => ({
  ...scene,
  items: scene.items.map((item) => ({ ...item, position: { ...item.position, x: item.position.x + 0.5 } })),
});

beforeEach(() => {
  loadScene(sceneOf([hostItem()]), [counter()]);
  write({ savedCamerasEnabled: true, aiPhase: 'idle', readOnly: false, inspect: null, pendingCameraPose: null });
  live = POSE;
  unregister = registerSavedCameraSource(() => live);
});
afterEach(() => unregister());

describe('saveCamera', () => {
  it('stores the live pose by name, marks the design dirty and pushes no undo step', () => {
    write({ dirty: false });
    const past = state().past.length;
    const id = savedId('  H1  ');
    expect(cameras()).toEqual([{ id, name: 'H1', mode: 'ORBIT', position: POSE.position, target: POSE.target, fov: 50, aspect: 1.6 }]);
    expect(state().dirty).toBe(true);
    expect(state().past.length).toBe(past);
  });

  it('keeps the wall of an ELEVATION pose', () => {
    write({ cameraMode: 'ELEVATION' });
    live = { ...POSE, mode: 'ELEVATION', elevationWall: 2 };
    savedId();
    expect(cameras()[0]).toMatchObject({ mode: 'ELEVATION', elevationWall: 2 });
  });

  it.each(['FLOOR_PLAN', 'TOP_DOWN', 'WALKTHROUGH'] as const)('is refused in %s', (cameraMode) => {
    write({ cameraMode });
    expect(save()).toEqual({ ok: false, reason: 'editor.cameras.unavailableView' });
    expect(state().scene?.cameras).toBeUndefined();
  });

  it('is refused while the flag is off, during inspect and while the camera moves (the source answers null)', () => {
    write({ savedCamerasEnabled: false });
    expect(save()).toMatchObject({ ok: false, reason: 'editor.cameras.disabled' });
    write({ savedCamerasEnabled: true });
    live = null;
    expect(save()).toMatchObject({ ok: false, reason: 'editor.cameras.busy' });
    live = { ...POSE, mode: 'DOLLHOUSE' }; // the rig has not caught up with the store's mode yet
    expect(save()).toMatchObject({ ok: false, reason: 'editor.cameras.busy' });
    live = POSE;
    state().select('host');
    expect(state().enterInspect('host')).toBe(true);
    expect(save()).toMatchObject({ ok: false, reason: 'editor.cameras.unavailableInspect' });
    expect(state().scene?.cameras).toBeUndefined();
  });

  it('refuses an empty or taken name (trimmed, case-insensitive) and the 21st camera', () => {
    expect(save('   ')).toMatchObject({ ok: false, reason: 'editor.cameras.nameEmpty' });
    savedId('Salon');
    expect(save(' salon ')).toMatchObject({ ok: false, reason: 'editor.cameras.nameTaken' });
    expect(save('x'.repeat(61))).toMatchObject({ ok: false, reason: 'editor.cameras.nameTooLong' });
    for (let n = 2; n <= SAVED_CAMERAS_MAX; n++) savedId(`K${n}`);
    expect(cameras()).toHaveLength(SAVED_CAMERAS_MAX);
    expect(save('one more')).toEqual({ ok: false, reason: 'editor.cameras.limit', params: { max: SAVED_CAMERAS_MAX } });
  });

  it('a viewer and an AI phase cannot save, rename or delete', () => {
    const id = savedId();
    write({ readOnly: true });
    expect(save('H2')).toEqual({ ok: false, reason: 'editor.cameras.locked' });
    expect(state().renameCamera(id, 'X')).toEqual({ ok: false, reason: 'editor.cameras.locked' });
    expect(state().deleteCamera(id)).toEqual({ ok: false, reason: 'editor.cameras.locked' });
    write({ readOnly: false, aiPhase: 'pending' });
    expect(save('H2')).toEqual({ ok: false, reason: 'editor.cameras.locked' });
    expect(state().deleteCamera(id)).toEqual({ ok: false, reason: 'editor.cameras.locked' });
    expect(cameras().map((c) => c.name)).toEqual(['H1']);
  });
});

describe('renameCamera / deleteCamera', () => {
  it('rename keeps the id; a taken name is refused, its own name (another case) is not', () => {
    const a = savedId('A');
    savedId('B');
    expect(state().renameCamera(a, 'b')).toMatchObject({ ok: false, reason: 'editor.cameras.nameTaken' });
    expect(state().renameCamera(a, 'a')).toEqual({ ok: true, value: undefined });
    expect(cameras().map((c) => [c.id, c.name])).toEqual([[a, 'a'], [expect.any(String), 'B']]);
  });

  it('with the flag off, delete passes (the server passes a removal) and rename is refused (it would refuse the changed entry)', () => {
    const id = savedId();
    write({ savedCamerasEnabled: false });
    expect(state().renameCamera(id, 'X')).toMatchObject({ ok: false, reason: 'editor.cameras.disabled' });
    expect(state().deleteCamera(id)).toEqual({ ok: true, value: undefined });
    // The emptied list drops the key: the document is the one it was.
    expect(state().scene).not.toHaveProperty('cameras');
  });
});

describe('D2: cameras live outside the undo history', () => {
  it('undo and redo of an item move keep a camera saved after it', () => {
    state().commit(moved);
    const id = savedId();
    state().undo();
    expect(state().scene?.items[0]?.position.x).toBe(hostItem().position.x);
    expect(cameras().map((c) => c.id)).toEqual([id]);
    state().redo();
    expect(state().scene?.items[0]?.position.x).toBe(hostItem().position.x + 0.5);
    expect(cameras().map((c) => c.id)).toEqual([id]);
  });

  it('undo does not bring back a deleted camera', () => {
    const id = savedId();
    state().commit(moved);
    state().deleteCamera(id);
    state().undo();
    expect(state().scene).not.toHaveProperty('cameras');
  });

  it('a cancelled drag keeps a camera saved during it', () => {
    const before = state().scene!;
    state().setDragging(true, 1);
    write({ scene: moved(before) });
    const id = savedId();
    state().cancelDrag();
    expect(state().scene?.items).toEqual(before.items);
    expect(cameras().map((c) => c.id)).toEqual([id]);
  });
});

describe('restoreCamera', () => {
  it('after items and lighting changed, the request carries the identical pose and switches to its view', () => {
    const id = savedId();
    state().commit(moved);
    state().commit((s) => ({ ...s, lighting: { ...s.lighting, preset: 'WARM_EVENING' } }));
    write({ cameraMode: 'FLOOR_PLAN' });
    expect(state().restoreCamera(id)).toEqual({ ok: true, value: undefined });
    const request = state().cameraRestore!;
    expect(request).toMatchObject({ mode: 'ORBIT', elevationWall: null, pose: { position: POSE.position, target: POSE.target, fov: 50 } });
    expect(state().cameraMode).toBe('ORBIT');
    // A second restore is a new request.
    state().restoreCamera(id);
    expect(state().cameraRestore!.nonce).toBeGreaterThan(request.nonce);
  });

  it('S1-04: an instant restore marks the request; a plain one does not', () => {
    const id = savedId();
    expect(state().restoreCamera(id, { instant: true }).ok).toBe(true);
    expect(state().cameraRestore).toMatchObject({ mode: 'ORBIT', instant: true });
    state().restoreCamera(id);
    expect(state().cameraRestore).not.toHaveProperty('instant');
  });

  it('read-only and an AI phase may restore (a viewer action)', () => {
    const id = savedId();
    expect(VIEWER_ACTIONS.has('restoreCamera')).toBe(true);
    expect(VIEWER_ACTIONS.has('saveCamera')).toBe(false);
    write({ readOnly: true });
    expect(state().restoreCamera(id).ok).toBe(true);
    write({ readOnly: false, aiPhase: 'review', cameraRestore: null });
    expect(state().restoreCamera(id).ok).toBe(true);
    expect(state().cameraRestore).not.toBeNull();
    // The rig can clear it in either state too.
    state().clearCameraRestore(state().cameraRestore!.nonce);
    expect(state().cameraRestore).toBeNull();
  });

  it('ends inspect and leaves no pending pose a later mode switch would fly to', () => {
    write({ cameraMode: 'DOLLHOUSE' });
    live = { ...POSE, mode: 'DOLLHOUSE' };
    const id = savedId();
    state().select('host');
    expect(state().enterInspect('host')).toBe(true);
    state().setInspectReturnPose({ position: [9, 9, 9], target: [0, 0, 0], fov: 50 });
    write({ pendingCameraPose: { position: [9, 9, 9], target: [0, 0, 0], fov: 50 } });
    expect(state().restoreCamera(id).ok).toBe(true);
    expect(state().inspect).toBeNull();
    expect(state().pendingCameraPose).toBeNull();
    expect(state().cameraMode).toBe('DOLLHOUSE');
  });

  it('an ELEVATION camera sets its wall; one whose wall no longer exists is refused', () => {
    write({ cameraMode: 'ELEVATION' });
    live = { ...POSE, mode: 'ELEVATION', elevationWall: 3 };
    const id = savedId();
    write({ cameraMode: 'ORBIT', elevationWall: 0 });
    expect(state().restoreCamera(id).ok).toBe(true);
    expect(state()).toMatchObject({ cameraMode: 'ELEVATION', elevationWall: 3 });
    expect(state().cameraRestore).toMatchObject({ mode: 'ELEVATION', elevationWall: 3 });
    // The room loses a corner: wall 3 of a triangle does not exist.
    write({ cameraMode: 'ORBIT', cameraRestore: null, room: { ...room, floorPolygon: room.floorPolygon.slice(0, 3) } });
    expect(state().restoreCamera(id)).toEqual({ ok: false, reason: 'editor.cameras.wallMissing' });
    expect(state()).toMatchObject({ cameraMode: 'ORBIT', cameraRestore: null });
  });

  it('a stale request is cleared by a newer one only, and by a view the user picks', () => {
    const id = savedId();
    state().restoreCamera(id);
    const first = state().cameraRestore!.nonce;
    state().restoreCamera(id);
    state().clearCameraRestore(first);
    expect(state().cameraRestore).not.toBeNull();
    state().setCameraMode('TOP_3D');
    expect(state().cameraRestore).toBeNull();
  });
});

describe('load', () => {
  it('a stored camera survives the load path unchanged: clean, restorable, and this build declares its capability', () => {
    const stored = { id: 'h1', name: 'H1', mode: 'DOLLHOUSE' as const, position: [7.5, 4.25, 8] as [number, number, number], target: [3, 1, 3] as [number, number, number], fov: 50, aspect: 1.5 };
    loadScene({ ...sceneOf([hostItem()]), cameras: [stored] }, [counter()]);
    expect(state().scene?.cameras).toEqual([stored]);
    expect(state().dirty).toBe(false);
    expect(missingSceneCapabilities(state().scene!)).toEqual([]);
    write({ cameraMode: 'FLOOR_PLAN' });
    expect(state().restoreCamera('h1').ok).toBe(true);
    expect(state().cameraRestore).toMatchObject({ mode: 'DOLLHOUSE', pose: { position: stored.position, target: stored.target, fov: 50 } });
  });
});

describe('nextCameraName', () => {
  const format = (n: number) => `Kamera ${n}`;
  const named = (...names: string[]) => names.map((name) => ({ name }));
  it('suggests count + 1', () => {
    expect(nextCameraName([], format)).toBe('Kamera 1');
    expect(nextCameraName(named('Salon', 'Mutfak', 'Gece', 'Gündüz', 'Kapı'), format)).toBe('Kamera 6');
  });
  it('skips a taken name (compared trimmed, Turkish case-insensitive)', () => {
    expect(nextCameraName(named('A', 'B', 'C', 'D', 'kamera 6 '), format)).toBe('Kamera 7');
    expect(nextCameraName(named('Salon', 'Kamera 3', 'Kamera 4'), format)).toBe('Kamera 5');
  });
  it('after a delete it does not go back to a lower free number', () => {
    // "Kamera 1" (or 2) of three was deleted: two remain, "Kamera 3" is taken, so "Kamera 4" (the old rule reused the gap).
    expect(nextCameraName(named('Kamera 2', 'Kamera 3'), format)).toBe('Kamera 4');
    expect(nextCameraName(named('Kamera 1', 'Kamera 3'), format)).toBe('Kamera 4');
  });
});

describe('v1-7a: the vertical shift of a saved camera', () => {
  const LEVEL: SavedCameraSourcePose = { ...POSE, target: [1.5, 2.5 + 4e-16, 2.25], verticalShift: 0.35 };

  it('is stored exactly level, needs saved-cameras-v2 and comes back in the restore request', () => {
    live = LEVEL;
    const id = savedId();
    expect(cameras()[0]).toMatchObject({ position: POSE.position, target: [1.5, 2.5, 2.25], verticalShift: 0.35 });
    expect(missingSceneCapabilities(state().scene!)).toEqual([]);
    expect(state().restoreCamera(id).ok).toBe(true);
    expect(state().cameraRestore?.pose).toEqual({ position: POSE.position, target: [1.5, 2.5, 2.25], fov: 50, verticalShift: 0.35 });
  });

  it('correction on with no shift (0) is kept apart from correction off', () => {
    live = { ...LEVEL, verticalShift: 0 };
    savedId();
    expect(cameras()[0]?.verticalShift).toBe(0);
    live = POSE;
    savedId('H2');
    expect('verticalShift' in cameras()[1]!).toBe(false);
  });

  it('the reading rule: a stored shift on a tilted or a non-ORBIT camera restores as an uncorrected one', () => {
    const base = { id: 'x', name: 'x', position: [4, 2.5, 6] as [number, number, number], fov: 50, verticalShift: 0.3 };
    write({
      scene: {
        ...state().scene!,
        cameras: [
          { ...base, mode: 'ORBIT', target: [1, 2.4999, 2] },
          { ...base, id: 'wall', mode: 'ELEVATION', target: [1, 2.5, 2], elevationWall: 0 },
        ],
      },
    });
    for (const id of ['x', 'wall']) {
      expect(state().restoreCamera(id).ok).toBe(true);
      expect(state().cameraRestore?.pose.verticalShift).toBeUndefined();
    }
  });

  it('a level entry within 1e-6 restores exactly level', () => {
    write({ scene: { ...state().scene!, cameras: [{ id: 'x', name: 'x', mode: 'ORBIT', position: [4, 2.5, 6], target: [1, 2.5 + 9e-7, 2], fov: 50, verticalShift: 0.3 }] } });
    expect(state().restoreCamera('x').ok).toBe(true);
    expect(state().cameraRestore?.pose).toMatchObject({ target: [1, 2.5, 2], verticalShift: 0.3 });
  });
});

/** PRO-V1-7b: the view a batch of renders started from. */
describe('restoreView', () => {
  const pose = { position: [4, 1.5, 6] as [number, number, number], target: [1, 1.5, 2] as [number, number, number], fov: 40, verticalShift: 0.2 };
  it('asks the rig for the pose without a flight, and changes neither the design nor its history', () => {
    const { scene, past } = state();
    write({ dirty: false, cameraMode: 'FLOOR_PLAN' });
    state().restoreView({ mode: 'ORBIT', elevationWall: 1, pose });
    expect(state()).toMatchObject({ cameraMode: 'ORBIT', elevationWall: 1, inspect: null, dirty: false, cameraRestore: { mode: 'ORBIT', pose, instant: true, elevationWall: null } });
    expect([state().scene, state().past]).toEqual([scene, past]);
    const first = state().cameraRestore!.nonce;
    state().restoreView({ mode: 'ELEVATION', elevationWall: 2, pose: { ...pose, verticalShift: undefined } });
    expect(state().cameraRestore).toMatchObject({ mode: 'ELEVATION', elevationWall: 2 });
    expect(state().cameraRestore!.nonce).not.toBe(first);
  });
  it('a view without a pose is only switched to', () => {
    state().restoreView({ mode: 'WALKTHROUGH', elevationWall: 0, pose: null });
    expect(state()).toMatchObject({ cameraMode: 'WALKTHROUGH', cameraRestore: null });
  });
  it('works while the editor is locked', () => {
    write({ aiPhase: 'pending', cameraMode: 'ORBIT' });
    state().restoreView({ mode: 'DOLLHOUSE', elevationWall: 0, pose });
    expect(state().cameraMode).toBe('DOLLHOUSE');
    write({ aiPhase: 'idle' });
  });
});
