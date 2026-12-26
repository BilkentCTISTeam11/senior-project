import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listenVersionCheck } from '../conflict/versionCheck';
import { useEditorStore } from '../editor.store';
import { counter, hostItem, loadScene, sceneOf, state } from '../recessTestKit';
import { registerSavedCameraSource, type SavedCameraSourcePose } from '../savedCameraSource';
import { borrowEditor } from './batchView';
import { type LiveView, registerRenderSource, type RenderSource } from './renderSource';

/** PRO-V1-7b section 5, "The user's view": a batch gives the view and the design back exactly once. A small rig follows the store. */
const MINE: SavedCameraSourcePose = { mode: 'ORBIT', position: [4, 1.5, 6], target: [1.5, 1.5, 2], fov: 40, aspect: 1.6, verticalShift: 0.2 };
const BATCH: SavedCameraSourcePose = { mode: 'ORBIT', position: [1, 1, 1], target: [2, 1, 2], fov: 50, aspect: 1.6 };
const STREET: LiveView = { ortho: false, position: [2, 1.6, 2], quaternion: [0, 0.5, 0, 0.8], zoom: 1, target: null };
let at: SavedCameraSourcePose | null;
let live: LiveView;
let stop: (() => void)[];
const check = vi.fn();
const write = (patch: Partial<ReturnType<typeof state>>) => useEditorStore.setState(patch);
const signal = () => new AbortController().signal;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Gives back, with enough time for the waits. */
const giveBack = async (back: () => Promise<void>) => {
  const done = back();
  await wait(2500);
  await done;
};
/** What a camera of the batch does to the editor. */
const batchCamera = () => {
  write({ inspect: null, cameraMode: 'ORBIT', cameraRestore: null });
  at = BATCH;
};

/** Shows or hides the browser tab; the answer takes the stand-in away. */
const tab = (hidden: boolean) => {
  const page = Object.assign((globalThis.document as unknown as EventTarget | undefined) ?? new EventTarget(), { hidden });
  vi.stubGlobal('document', page);
  page.dispatchEvent(new Event('visibilitychange'));
  return () => void vi.unstubAllGlobals();
};

beforeEach(() => {
  vi.useFakeTimers();
  loadScene(sceneOf([]), []);
  write({ designId: 'd1', cameraMode: 'ORBIT', elevationWall: 0, inspect: null, cameraRestore: null, pendingCameraPose: null, autosaveHold: 0, aiPhase: 'idle' });
  at = MINE;
  live = STREET;
  check.mockReset();
  stop = [
    registerSavedCameraSource(() => at),
    listenVersionCheck(check),
    // The rig: a requested pose is applied and the request cleared.
    useEditorStore.subscribe(({ cameraRestore: request, elevationWall }) => {
      if (!request) return;
      at = { mode: request.mode, aspect: 1.6, ...request.pose, ...(request.mode === 'ELEVATION' ? { elevationWall } : {}) } as SavedCameraSourcePose;
      queueMicrotask(() => state().clearCameraRestore(request.nonce));
    }),
  ];
});
afterEach(() => {
  stop.forEach((end) => end());
  vi.useRealTimers();
});

describe('borrowEditor', () => {
  it.each(['ORBIT', 'TOP_3D', 'DOLLHOUSE', 'ELEVATION'] as const)('%s comes back with pose, lens and wall', async (mode) => {
    at = { ...MINE, mode, ...(mode === 'ORBIT' ? {} : { verticalShift: undefined }) };
    write({ cameraMode: mode, elevationWall: 2 });
    const back = await borrowEditor(signal());
    batchCamera();
    write({ elevationWall: 0 });
    await giveBack(back);
    expect(state()).toMatchObject({ cameraMode: mode, elevationWall: 2, cameraRestore: null });
    expect(at).toMatchObject({ mode, position: MINE.position, target: MINE.target, fov: 40 });
    expect(at!.verticalShift).toBe(mode === 'ORBIT' ? 0.2 : undefined);
  });

  it('a camera in flight is read once it rests; one that never rests costs 2 s and only its view comes back', async () => {
    at = null;
    const asked = borrowEditor(signal());
    await wait(500);
    at = MINE;
    await wait(50);
    const back = await asked;
    batchCamera();
    await giveBack(back);
    expect(at).toMatchObject({ position: MINE.position });

    at = null;
    write({ cameraMode: 'DOLLHOUSE' });
    const never = borrowEditor(signal());
    await wait(2100);
    const again = await never;
    batchCamera();
    await giveBack(again);
    expect(state().cameraMode).toBe('DOLLHOUSE');
  });

  it('a product being inspected: the view from before it comes back, and the inspection is over', async () => {
    loadScene(sceneOf([hostItem()]), [counter()]);
    write({ designId: 'd1', cameraMode: 'ORBIT', selectedId: hostItem().id, inspect: { itemId: hostItem().id, kind: 'item', compositionId: null, returnMode: 'TOP_3D', returnPose: { position: [0, 9, 0.1], target: [0, 0, 0], fov: 50 }, switched: true, retargetedFrom: null } });
    const back = await borrowEditor(signal());
    await giveBack(back); // stopped before the first camera
    expect(state()).toMatchObject({ inspect: null, cameraMode: 'TOP_3D' });
    expect(at).toMatchObject({ mode: 'TOP_3D', position: [0, 9, 0.1] });
  });

  it('the plan comes back with its zoom', async () => {
    write({ cameraMode: 'FLOOR_PLAN', planZoom: 2 });
    const back = await borrowEditor(signal());
    batchCamera();
    await giveBack(back);
    expect(state()).toMatchObject({ cameraMode: 'FLOOR_PLAN', planZoom: 2, cameraRestore: null });
  });

  describe('the walkthrough and the 2D top view', () => {
    const register = (view: RenderSource['view']) => stop.push(registerRenderSource(() => ({ view }) as RenderSource));
    it.each(['WALKTHROUGH', 'TOP_DOWN'] as const)('%s: written until it stands still, also when the rig moves it first', async (mode) => {
      const writes: LiveView[] = [];
      let resets = 3;
      register({
        read: () => live,
        write: (view) => {
          if (JSON.stringify(live) === JSON.stringify(view)) return true;
          writes.push(view);
          live = view;
          // The rig places its own camera in its first frames.
          if (resets-- > 0) setTimeout(() => (live = { ...STREET, zoom: 9 }), 10);
          return false;
        },
      });
      write({ cameraMode: mode });
      const back = await borrowEditor(signal());
      batchCamera();
      live = { ...STREET, zoom: 5 };
      await giveBack(back);
      expect(state().cameraMode).toBe(mode);
      expect(live).toEqual(STREET);
      expect(writes).toHaveLength(4);
    });
    it('gives up after 2 s when the view never takes it', async () => {
      const put = vi.fn(() => false);
      register({ read: () => live, write: put });
      write({ cameraMode: 'WALKTHROUGH' });
      const back = await borrowEditor(signal());
      await giveBack(back);
      expect(put.mock.calls.length).toBeGreaterThan(10);
      const calls = put.mock.calls.length;
      await wait(5000);
      expect(put).toHaveBeenCalledTimes(calls);
      expect(state().autosaveHold).toBe(0);
    });
  });

  it('holds loading and saving while the batch runs, gives it back once, and looks for a newer version only then', async () => {
    write({ autosaveHold: 1 }); // somebody else's
    const back = await borrowEditor(signal());
    expect(state().autosaveHold).toBe(2);
    check.mockImplementation(() => expect(state().autosaveHold).toBe(1));
    expect(check).not.toHaveBeenCalled();
    await giveBack(back);
    await giveBack(back);
    expect(state().autosaveHold).toBe(1);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('another design is open by then: its view stays, the hold is given back', async () => {
    const back = await borrowEditor(signal());
    write({ designId: 'd2', cameraMode: 'DOLLHOUSE' });
    await giveBack(back);
    expect(state()).toMatchObject({ cameraMode: 'DOLLHOUSE', cameraRestore: null, autosaveHold: 0 });
  });

  it('a hidden tab draws no frame: the walkthrough is put back, and the hold given back, once the tab is shown', async () => {
    stop.push(tab(false));
    let drawn = false;
    let put = STREET;
    stop.push(registerRenderSource(() => ({ view: { read: () => put, write: (view: LiveView) => { if (drawn) put = view; return drawn; } } }) as unknown as RenderSource));
    write({ cameraMode: 'WALKTHROUGH' });
    const back = await borrowEditor(signal());
    batchCamera();
    put = { ...STREET, zoom: 5 };
    tab(true);
    const given = back();
    await wait(600_000);
    expect(state().autosaveHold).toBe(1);
    drawn = true;
    tab(false);
    await wait(2500);
    await given;
    expect(state()).toMatchObject({ cameraMode: 'WALKTHROUGH', autosaveHold: 0 });
    expect(put).toEqual(STREET);
  });

  it('another design is opened while a hidden tab waits: nothing is written into its view', async () => {
    stop.push(tab(false));
    const put = vi.fn(() => false);
    stop.push(registerRenderSource(() => ({ view: { read: () => live, write: put } }) as unknown as RenderSource));
    write({ cameraMode: 'WALKTHROUGH' });
    const back = await borrowEditor(signal());
    tab(true);
    const given = back();
    await wait(1000);
    write({ designId: 'd2' });
    put.mockClear();
    tab(false);
    await wait(2500);
    await given;
    expect(put).not.toHaveBeenCalled();
    expect(state().autosaveHold).toBe(0);
  });

  it('a view that cannot be read gives the hold back at once', async () => {
    stop.push(registerRenderSource(() => ({ view: { read: () => { throw new Error('gone'); }, write: () => true } }) as unknown as RenderSource));
    write({ cameraMode: 'WALKTHROUGH' });
    await expect(borrowEditor(signal())).rejects.toThrow('gone');
    expect(state().autosaveHold).toBe(0);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('a view that cannot be put back still gives the hold back', async () => {
    stop.push(registerRenderSource(() => ({ view: { read: () => live, write: () => { throw new Error('gone'); } } }) as unknown as RenderSource));
    write({ cameraMode: 'WALKTHROUGH' });
    const back = await borrowEditor(signal());
    await expect(back()).resolves.toBeUndefined();
    expect(state().autosaveHold).toBe(0);
    expect(check).toHaveBeenCalledTimes(1);
  });
});
