// @vitest-environment jsdom
import '../../render/liveScene.testkit'; // first: registers the mocks
import { act } from '@react-three/fiber';
import { afterEach, describe, expect, it } from 'vitest';
import { Color, type Material, type Mesh, type Object3D } from 'three';
import { sceneBackground } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../../editor.store';
import { mountLiveScene, SKYLIGHT_ZONE, type LiveScene } from '../../render/liveScene.testkit';
import { resetLiveCamera, useLiveCameraStore } from '../liveCamera';
import { skyGradient } from './skylightSky';

/**
 * S7-07c (D13): the skylight sky card is an outside-light overlay that ignores the exposure (`toneMapped={false}`), like the window night sky
 * card, so under the baked camera its colour follows the store's `overlayScale` (min(1, night share)). jsdom has no 2D canvas, so the card
 * draws its flat `mid` colour (the textured case multiplies white the same way).
 */
let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
  resetLiveCamera(null);
});

const moon = (scene: SceneDocument): SceneDocument => ({
  ...scene,
  lighting: { ...scene.lighting, exterior: { azimuth: 180, elevation: 30, intensity: 0.1, mode: 'MOON' } },
});
const card = (root: Object3D) => {
  let out: Mesh | undefined;
  root.traverse((o) => {
    if (o.name === 'skylight-sky-card') out = o as Mesh;
  });
  return out!;
};
const colourOf = (mesh: Mesh) => ((mesh.material as Material & { color: Color }).color);
const expected = (scene: SceneDocument, scale: number) => new Color(skyGradient(true, sceneBackground(scene.lighting)).mid).multiplyScalar(scale);

describe('S7-07c skylight sky card under the baked camera', () => {
  it('follows the overlay scale (min(1, share)) through its colour prop; 1 again on exit; a card re-created while scaled starts scaled', async () => {
    live = await mountLiveScene({ designZones: [SKYLIGHT_ZONE] });
    await live.update(moon, 4);
    const lit = () => useEditorStore.getState().scene!;
    const mesh = card(live.scene);
    expect(mesh).toBeDefined();
    expect(colourOf(mesh).equals(expected(lit(), 1))).toBe(true);

    await act(async () => useLiveCameraStore.setState({ overlayScale: 0.3 }));
    await live.advance(1);
    const scaled = expected(lit(), 0.3);
    expect(colourOf(card(live.scene)).r).toBeCloseTo(scaled.r, 9);
    expect(colourOf(card(live.scene)).g).toBeCloseTo(scaled.g, 9);
    expect(colourOf(card(live.scene)).b).toBeCloseTo(scaled.b, 9);

    // A share above 1 never brightens it.
    await act(async () => useLiveCameraStore.setState({ overlayScale: 1.6 }));
    await live.advance(1);
    expect(colourOf(card(live.scene)).equals(expected(lit(), 1))).toBe(true);

    await act(async () => resetLiveCamera(null));
    await live.advance(1);
    expect(colourOf(card(live.scene)).equals(expected(lit(), 1))).toBe(true);

    // Unmount and remount while already scaled (night entered under the baked camera): the new card starts scaled.
    await live.unmount();
    await act(async () => useLiveCameraStore.setState({ overlayScale: 0.5 }));
    live = await mountLiveScene({ designZones: [SKYLIGHT_ZONE] });
    await live.update(moon, 4);
    const half = expected(lit(), 0.5);
    expect(colourOf(card(live.scene)).r).toBeCloseTo(half.r, 9);
  });
});
