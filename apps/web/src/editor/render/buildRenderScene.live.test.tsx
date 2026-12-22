// @vitest-environment jsdom
import './liveScene.testkit'; // first: registers the mocks
import { afterEach, describe, expect, it } from 'vitest';
import { type Mesh, type MeshStandardMaterial, type Object3D, PerspectiveCamera } from 'three';
import { renderLighting } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { fixtureDimsOf } from '../three/fixtureLights';
import { buildRenderScene } from './buildRenderScene';
import { LIVE_ROOM, mountLiveScene, type LiveScene } from './liveScene.testkit';
import { renderSceneLint } from './renderSceneLint';

/**
 * LV-8i-1b: `buildRenderScene` on the REAL mounted editor tree (RoomShell with its fade loop, six items, captured object, selection helpers,
 * sun handle, measurements): the output is lint-clean in the strict stage, free of editor helpers, and does not depend on which wall the
 * camera has faded. Renderer-less harness: no real GPU; what only a browser render can show is listed in the report of the task.
 */
let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
});

function handOver(mounted: LiveScene) {
  const state = useEditorStore.getState();
  const lighting = renderLighting({ room: LIVE_ROOM, scene: state.scene!, fixtures: fixtureDimsOf(state.products) });
  // the render camera is inside the room even when the live camera (faded-wall case) is not
  const eye = new PerspectiveCamera(60, 1.5, 0.05, 50);
  eye.position.set(2.5, 1.5, 2);
  eye.updateMatrixWorld(true);
  const result = buildRenderScene(mounted.scene, { camera: eye, cameraMode: 'ORBIT', room: LIVE_ROOM, lighting });
  if (!result.ok) throw new Error(result.reason);
  return { result, lighting };
}
const flat = (root: Object3D) => {
  const out: string[] = [];
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const m = mesh.material as MeshStandardMaterial;
    out.push(`${mesh.name}|${mesh.visible}|${m.type}|${m.transparent}|${m.opacity}|${mesh.geometry.getAttribute('position').count}`);
  });
  return out.sort();
};

const named = (root: Object3D, name: string) => {
  let found = false;
  root.traverse((o) => (found ||= o.name === name));
  return found;
};

describe('buildRenderScene on the mounted live editor scene', () => {
  it('strict lint is clean, no editor helper survives, every fixture of the inventory has its light', async () => {
    live = await mountLiveScene();
    const { result, lighting } = handOver(live);
    expect(renderSceneLint(result.scene, { stage: 'render' })).toEqual([]);
    expect(result.report.lint).toEqual([]);
    const names: string[] = [];
    result.scene.traverse((o) => names.push(o.name));
    for (const editorOnly of ['shell-shadow-caster', 'touch-hit-box', 'door-arc-door-1']) expect(names).not.toContain(editorOnly);
    expect(names.some((n) => n.startsWith('wall-outline-') || n.startsWith('opening-outline-') || n.startsWith('captured-object-'))).toBe(false);
    expect(Object.keys(result.report.excluded)).toEqual(expect.arrayContaining(['door-arc']));
    // HUMAN-01: the 165 cm human figure is mounted live and left out of the render.
    expect(named(live.scene, 'human-reference')).toBe(true);
    expect(names).not.toContain('human-reference');
    expect(result.report.excluded.helper).toBeGreaterThan(0);
    expect(result.report.counts.meshes).toBeGreaterThan(10);
    expect(result.report.counts.spotLights + result.report.counts.pointLights + result.report.counts.rectLights).toBe(lighting.lights.length);
    expect(result.camera).toBeInstanceOf(PerspectiveCamera);
    // nothing of the live scene was moved into the render scene
    const liveNames = new Set<Object3D>();
    live.scene.traverse((o) => liveNames.add(o));
    result.scene.traverse((o) => expect(liveNames.has(o)).toBe(false));
    result.dispose();
  });

  it('does not depend on the fade state: a camera behind wall 0 and above the ceiling gives the same render scene as the camera inside', async () => {
    live = await mountLiveScene();
    const inside = handOver(live);
    const insideFlat = flat(inside.result.scene);
    await live.unmount();
    live = await mountLiveScene({ camera: [2.5, 6, -4], frames: 80 });
    let hidden = 0;
    live.scene.traverse((o) => !o.visible && hidden++);
    expect(hidden).toBeGreaterThan(0); // the live scene really is faded
    const faded = handOver(live);
    expect(flat(faded.result.scene)).toEqual(insideFlat);
    expect(faded.result.report.lint).toEqual([]);
    expect(faded.result.report.materials.glass).toBe(inside.result.report.materials.glass);
  });
});
