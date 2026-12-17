// @vitest-environment jsdom
import './liveScene.testkit'; // first: registers the mocks
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataTexture, PerspectiveCamera } from 'three';
import { renderLighting } from '@keyif/scene-engine';
import { useBakeStore } from '../bake/bake.store';
import { useEditorStore } from '../editor.store';
import { fixtureDimsOf } from '../three/fixtureLights';
import { buildRenderScene } from './buildRenderScene';
import { KEY_SAMPLE_SHELL, keySampleGrid, keySampleIndices } from './exposure';
import { LIVE_ROOM, mountLiveScene, type LiveScene } from './liveScene.testkit';
import { castKeySamples } from './renderKeySamples';
import { prepareRender } from './renderPrepare';
import { registerRenderSource } from './renderSource';

/**
 * S7-07c Part B on the mounted live editor scene (LV-8i kit): the key rays on the real render hand-over, and `prepareRender`'s
 * night flag, which follows the local inspection mode and falls back to the saved daylight mode.
 */
let live: LiveScene | undefined;
let unregister: (() => void) | undefined;
afterEach(async () => {
  unregister?.();
  unregister = undefined;
  await live?.unmount();
  live = undefined;
  useBakeStore.getState().setViewMode(null);
});

describe('S7-07c key rays on the render hand-over of the live room', () => {
  it('enough room-facing shell samples, furniture samples where items stand in front; timed', async () => {
    live = await mountLiveScene();
    const state = useEditorStore.getState();
    const lighting = renderLighting({ room: LIVE_ROOM, scene: state.scene!, fixtures: fixtureDimsOf(state.products) });
    const eye = new PerspectiveCamera(60, 16 / 9, 0.05, 50);
    eye.position.set(2.5, 1.5, 3.6);
    eye.lookAt(2.5, 1.2, 0);
    eye.updateMatrixWorld(true);
    const built = buildRenderScene(live.scene, { camera: eye, cameraMode: 'ORBIT', aspect: 16 / 9, room: LIVE_ROOM, lighting });
    if (!built.ok) throw new Error(built.reason);
    const grid = keySampleGrid(1280, 720);
    const t0 = performance.now();
    const s = castKeySamples(built.scene, built.camera, grid);
    const ms = performance.now() - t0;
    console.info(`[S7-07c] key rays on the live room: ${s.rays} rays, ${s.count} samples, ${ms.toFixed(1)} ms (jsdom, plain three raycast)`);
    const shell = Array.from(s.flags).filter((f) => f & KEY_SAMPLE_SHELL).length;
    expect(shell).toBeGreaterThan(500);
    expect(s.count - shell).toBeGreaterThan(0); // the sofa, the lamp, the captured object
    expect(keySampleIndices(s, 'shell').length).toBeGreaterThanOrEqual(32);
    expect(Array.from(s.weight).every((w) => Number.isFinite(w) && w > 0)).toBe(true);
    expect(Array.from(s.albedo).every((a) => Number.isFinite(a) && a >= 0)).toBe(true);
    built.dispose();
  });
});

describe('S7-07c prepareRender night flag (architect S7)', () => {
  const register = (mounted: LiveScene) =>
    registerRenderSource(() => ({ scene: mounted.scene, camera: mounted.camera, size: { width: 1600, height: 900 }, frameLoop: { pause() {}, resume() {} } }));
  const moon = () =>
    useEditorStore.setState((s) => ({ scene: { ...s.scene!, lighting: { ...s.scene!.lighting, exterior: { azimuth: 180, elevation: 30, intensity: 0.1, mode: 'MOON' } } } }));

  it('releases shared maps and refuses a changed daylight snapshot while IES loads', async () => {
    live = await mountLiveScene();
    unregister = register(live);
    const texture = new DataTexture();
    const dispose = vi.spyOn(texture, 'dispose');
    const profile = { texture, iesLumens: 800, peakCandela: 200, symmetric: true };
    const result = await prepareRender({ longSide: 320 }, async () => {
      moon();
      return new Map([['a', profile], ['b', profile]]);
    });
    expect(result).toEqual({ ok: false, reason: 'SCENE_CHANGED' });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('follows the local day/night view, including a day preview of a night design', async () => {
    live = await mountLiveScene();
    unregister = register(live);
    const day = await prepareRender({ longSide: 320 }, async () => new Map());
    if (!day.ok) throw new Error(day.reason);
    expect(day.night).toBe(false);
    day.release();

    useBakeStore.getState().setViewMode('night');
    const toggled = await prepareRender({ longSide: 320 }, async () => new Map());
    if (!toggled.ok) throw new Error(toggled.reason);
    expect(toggled.night).toBe(true);
    toggled.release();

    useBakeStore.getState().setViewMode('day');
    moon();
    const night = await prepareRender({ longSide: 320 }, async () => new Map());
    if (!night.ok) throw new Error(night.reason);
    expect(night.night).toBe(false);
    night.release();
  });
});
