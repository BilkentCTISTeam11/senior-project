import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedCamera } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadScene, room, sceneOf, state } from '../recessTestKit';
import type { SavedCameraSourcePose } from '../savedCameraSource';
import { abortableSleep, isRenderableCamera, poseMatches, renderableCameras, RESTORE_TIMEOUT_MS, restoreForRender, type RestoreDeps } from './renderCamera';

/** S1-04 R2: which saved cameras the render offers, and the instant restore it waits for. The room is 6×6 m, 3 m high. */
const cam = (id: string, extra: Partial<SavedCamera> = {}): SavedCamera => ({
  id, name: id, mode: 'ORBIT', position: [2, 1.5, 4.5], target: [3, 1, 2], fov: 50, aspect: 1.6, ...extra,
});
const INSIDE = cam('inside');
const { aspect: _none, ...NO_ASPECT } = cam('noAspect');
const OUTSIDE = cam('outside', { position: [8, 1.5, 3] });
const ABOVE = cam('above', { position: [3, 3.4, 3] });
const DOLL = cam('doll', { mode: 'DOLLHOUSE', position: [3, 2, 3] });
const TOP = cam('top', { mode: 'TOP_3D', position: [3, 2, 3] });
const WALL = cam('wall', { mode: 'ELEVATION', position: [3, 1.2, 3], elevationWall: 0 });

const pose = (camera: SavedCamera, over: Partial<SavedCameraSourcePose> = {}): SavedCameraSourcePose => ({
  mode: camera.mode, position: [...camera.position], target: [...camera.target], fov: camera.fov, ...over,
});

function deps(readPose: () => SavedCameraSourcePose | null): RestoreDeps & { clock: { t: number } } {
  const clock = { t: 0 };
  return {
    clock,
    now: () => clock.t,
    sleep: vi.fn(async (ms: number) => void (clock.t += ms)),
    readPose,
  };
}

beforeEach(() => {
  const scene = { ...sceneOf([]), cameras: [INSIDE, NO_ASPECT, OUTSIDE, ABOVE, DOLL, TOP, WALL] };
  loadScene(scene, []);
  useEditorStore.setState({ cameraRestore: null, cameraMode: 'ORBIT' });
});

describe('renderable cameras', () => {
  it('lists only ORBIT cameras whose eye is inside the room (footprint, floor, ceiling), in saved order', () => {
    expect(renderableCameras(state().room, state().scene!.cameras, state().scene).map((c) => c.id)).toEqual(['inside', 'noAspect']);
    expect(isRenderableCamera(cam('floor', { position: [3, 0, 3] }), room)).toBe(false);
    expect(isRenderableCamera(cam('ceiling', { position: [3, 3, 3] }), room)).toBe(false);
  });

  it('nothing without a room, a scene or cameras', () => {
    expect(renderableCameras(null, [INSIDE], state().scene)).toEqual([]);
    expect(renderableCameras(room, undefined, state().scene)).toEqual([]);
    expect(renderableCameras(room, [INSIDE], null)).toEqual([]);
  });

  it('a pose matches within 1e-6 only, in the same mode and fov', () => {
    expect(poseMatches(pose(INSIDE), INSIDE)).toBe(true);
    expect(poseMatches(pose(INSIDE, { position: [2 + 5e-7, 1.5, 4.5] }), INSIDE)).toBe(true);
    expect(poseMatches(pose(INSIDE, { position: [2 + 2e-6, 1.5, 4.5] }), INSIDE)).toBe(false);
    expect(poseMatches(pose(INSIDE, { target: [3, 1, 2.001] }), INSIDE)).toBe(false);
    expect(poseMatches(pose(INSIDE, { fov: 51 }), INSIDE)).toBe(false);
    expect(poseMatches(pose(INSIDE, { mode: 'DOLLHOUSE' }), INSIDE)).toBe(false);
    expect(poseMatches(null, INSIDE)).toBe(false);
  });

  it('v1-7a: the vertical shift is part of the pose, read by the same rule as a restore', () => {
    const level = cam('level', { target: [3, 1.5, 2], verticalShift: 0.2 });
    expect(poseMatches(pose(level, { verticalShift: 0.2 }), level)).toBe(true);
    expect(poseMatches(pose(level, { verticalShift: 0.2 + 5e-7 }), level)).toBe(true);
    expect(poseMatches(pose(level, { verticalShift: 0.21 }), level)).toBe(false);
    expect(poseMatches(pose(level), level)).toBe(false);
    expect(poseMatches(pose(level, { verticalShift: 0 }), { ...level, verticalShift: undefined })).toBe(false);
    // A tilted entry with a shift is restored uncorrected, and that is what matches it.
    const tilted = cam('tilted', { verticalShift: 0.2 });
    expect(poseMatches(pose(tilted), tilted)).toBe(true);
    expect(poseMatches(pose(tilted, { verticalShift: 0.2 }), tilted)).toBe(false);
  });
});

describe('restore for render', () => {
  it('asks the rig for an INSTANT restore and resolves with the saved aspect once the live pose is on the camera', async () => {
    let reads = 0;
    const d = deps(() => (++reads < 4 ? null : pose(INSIDE)));
    await expect(restoreForRender('inside', {}, d)).resolves.toEqual({ ok: true, aspect: 1.6 });
    expect(state().cameraRestore).toMatchObject({ mode: 'ORBIT', instant: true, pose: { position: INSIDE.position } });
    expect(d.sleep).toHaveBeenCalledTimes(3);
  });

  it('waits while the live pose is another one (still moving or not landed yet)', async () => {
    let reads = 0;
    const d = deps(() => (++reads < 3 ? pose(OUTSIDE) : pose(INSIDE)));
    await expect(restoreForRender('inside', {}, d)).resolves.toEqual({ ok: true, aspect: 1.6 });
    expect(reads).toBe(3);
  });

  it('a camera saved without an aspect resolves without one (the live canvas aspect is used)', async () => {
    await expect(restoreForRender('noAspect', {}, deps(() => pose(NO_ASPECT)))).resolves.toEqual({ ok: true });
  });

  it('gives up after 2 s when the pose never arrives', async () => {
    const d = deps(() => null);
    await expect(restoreForRender('inside', {}, d)).resolves.toEqual({ ok: false });
    expect(d.clock.t).toBeGreaterThanOrEqual(RESTORE_TIMEOUT_MS);
    expect(d.clock.t).toBeLessThan(RESTORE_TIMEOUT_MS + 100);
  });

  it('asks again when the request is gone and the view stands elsewhere: the 2D top view hands over to a new canvas', async () => {
    let live: SavedCameraSourcePose | null = null;
    const d = deps(() => live);
    const nonces = new Set<number>();
    d.sleep = vi.fn(async (ms: number) => {
      d.clock.t += ms;
      const request = state().cameraRestore;
      if (request) nonces.add(request.nonce);
      // The canvas that goes takes the first request with it; the new one opens with its own pose, and takes the second.
      live = nonces.size < 2 ? pose(OUTSIDE) : pose(INSIDE);
      if (request) state().clearCameraRestore(request.nonce);
    });
    await expect(restoreForRender('inside', {}, d)).resolves.toEqual({ ok: true, aspect: 1.6 });
    expect(nonces.size).toBe(2);
  });

  it('the time of a hidden tab does not count: it draws no frame, so the camera cannot move in it', async () => {
    const page = Object.assign(new EventTarget(), { hidden: true });
    vi.stubGlobal('document', page);
    try {
      let live: SavedCameraSourcePose | null = null;
      const d = deps(() => live);
      const ended = vi.fn();
      const result = restoreForRender('inside', {}, d);
      void result.then(ended);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ended).not.toHaveBeenCalled();
      d.clock.t += 600_000;
      live = pose(INSIDE);
      page.hidden = false;
      page.dispatchEvent(new Event('visibilitychange'));
      await expect(result).resolves.toMatchObject({ ok: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a camera the render does not accept (outside, another mode) or one that is gone, without restoring', async () => {
    for (const id of ['outside', 'doll', 'wall', 'missing']) {
      await expect(restoreForRender(id, {}, deps(() => null))).resolves.toEqual({ ok: false });
    }
    expect(state().cameraRestore).toBeNull();
  });
});

describe('restore for render: the caller\'s run ends (S1-04 review)', () => {
  afterEach(() => vi.useRealTimers());

  it('stops polling as soon as the run is stale', async () => {
    let reads = 0;
    let stale = false;
    const d = deps(() => {
      if (++reads === 3) stale = true;
      return null;
    });
    await expect(restoreForRender('inside', { isStale: () => stale }, d)).resolves.toEqual({ ok: false, reason: 'STALE' });
    expect(reads).toBe(3);
    expect(d.clock.t).toBeLessThan(200);
  });

  it('a run already stale restores nothing', async () => {
    await expect(restoreForRender('inside', { isStale: () => true }, deps(() => null))).resolves.toEqual({ ok: false, reason: 'STALE' });
    expect(state().cameraRestore).toBeNull();
  });

  it('an abort ends the wait at once and leaves no poll timer behind', async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const result = restoreForRender('inside', { signal: abort.signal }, { now: () => 0, sleep: abortableSleep, readPose: () => null });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    abort.abort();
    await expect(result).resolves.toEqual({ ok: false, reason: 'STALE' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('after a render from a saved camera (S1-01 restore semantics)', () => {
  it('the editor stays on that camera and its mode: the request is the saved pose, nothing flies back', async () => {
    useEditorStore.setState({ cameraMode: 'DOLLHOUSE' });
    const requestBefore = state().cameraRequest;
    await expect(restoreForRender('inside', {}, deps(() => pose(INSIDE)))).resolves.toEqual({ ok: true, aspect: 1.6 });
    expect(state().cameraMode).toBe('ORBIT');
    expect(state().cameraRestore).toMatchObject({ mode: 'ORBIT', instant: true, pose: { position: INSIDE.position, target: INSIDE.target, fov: INSIDE.fov } });
    // No return trip is queued: the render view's close does not touch the camera (RenderView test), so the editor shows this pose.
    expect(state().cameraRequest).toEqual(requestBefore);
    expect(state().pendingCameraPose).toBeNull();
  });
});
