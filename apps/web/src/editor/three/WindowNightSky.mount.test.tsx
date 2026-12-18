// @vitest-environment jsdom
import '../render/liveScene.testkit'; // first: registers the mocks
import { act } from '@react-three/fiber';
import { afterEach, describe, expect, it } from 'vitest';
import { Color, type Material, type Mesh, type Object3D } from 'three';
import type { SceneDocument } from '@keyif/scene-schema';
import { mountLiveScene, type LiveScene } from '../render/liveScene.testkit';
import { resetLiveCamera, useLiveCameraStore } from './liveCamera';
import { windowNightSkyColors } from './windowNightSkyMath';

/**
 * S1-03c: the window night sky card mounted in the real RoomShell (LV-8i live-scene kit: `window-1` on wall 0, the procedural door
 * `door-1` on wall 1). By day nothing is mounted; at night the window gets one card in its wall's group, tagged `sky-card`; the door
 * only once it is GLAZED; above the ceiling the card hides; behind its wall it fades with the wall.
 */
let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
  resetLiveCamera(null);
});

const night = (scene: SceneDocument): SceneDocument => ({
  ...scene,
  lighting: { ...scene.lighting, exterior: { azimuth: 180, elevation: 30, intensity: 0.1, mode: 'MOON' } },
});
const cards = (root: Object3D) => {
  const out: Mesh[] = [];
  root.traverse((o) => {
    if (o.name === 'window-night-sky') out.push(o as Mesh);
  });
  return out;
};
const chain = (o: Object3D) => {
  const out: Object3D[] = [];
  for (let c: Object3D | null = o; c; c = c.parent) out.push(c);
  return out;
};
const drawn = (o: Object3D) => chain(o).every((c) => c.visible) && ((o as Mesh).material as Material).opacity > 0.02;

describe('S1-03c window night sky card (mounted)', () => {
  it('by day: none; at night: one for the window, in its opening group, tagged sky-card, unlit, facing the room', async () => {
    live = await mountLiveScene();
    expect(cards(live.scene)).toHaveLength(0);
    await live.update(night, 4);
    const [card, ...rest] = cards(live.scene);
    expect(rest).toHaveLength(0);
    expect(card).toBeDefined();
    expect(card!.userData).toMatchObject({ render: 'exclude', renderReason: 'sky-card' });
    expect(drawn(card!)).toBe(true);
    const material = card!.material as Material & { toneMapped: boolean; vertexColors: boolean; side: number; userData: { base?: number } };
    expect(material.type).toBe('MeshBasicMaterial');
    expect(material.toneMapped).toBe(false);
    expect(material.vertexColors).toBe(true);
    expect(material.side).toBe(0); // FrontSide: culled from outside the house
    expect(material.userData.base).toBe(1); // fades with its wall
    // The window's size (1.4 × 1.2), the top edge the mid tone.
    card!.geometry.computeBoundingBox();
    const box = card!.geometry.boundingBox!;
    expect(box.max.x - box.min.x).toBeCloseTo(1.4);
    expect(box.max.y - box.min.y).toBeCloseTo(1.2);
    const colours = card!.geometry.getAttribute('color');
    const position = card!.geometry.getAttribute('position');
    const topIndex = Array.from({ length: position.count }, (_, i) => i).find((i) => position.getY(i) > 0)!;
    const { top } = windowNightSkyColors();
    expect(colours.getZ(topIndex)).toBeGreaterThan(colours.getX(topIndex));
    expect(`#${new Color(colours.getX(topIndex), colours.getY(topIndex), colours.getZ(topIndex)).getHexString()}`).toBe(top);
    // Behind the wall's room side, inside the hole: world z < 0 for wall 0 (z = 0, the room at z > 0).
    card!.updateWorldMatrix(true, false);
    const world = card!.getWorldPosition(card!.position.clone());
    expect(world.z).toBeLessThan(0);
    expect(world.z).toBeGreaterThan(-0.5);
    // Back to day: unmounted again.
    await live.update((s) => ({ ...s, lighting: { ...s.lighting, exterior: { azimuth: 180, elevation: 30, intensity: 1, mode: 'SUN' } } }), 4);
    expect(cards(live.scene)).toHaveLength(0);
  });

  it('a solid door gets none; the same door GLAZED gets one', async () => {
    live = await mountLiveScene();
    await live.update(night, 4);
    expect(cards(live.scene)).toHaveLength(1);
    await live.update((s) => ({ ...s, openings: [...(s.openings ?? []), { openingId: 'door-1', style: 'GLAZED' }] }), 4);
    expect(cards(live.scene)).toHaveLength(2);
  });

  it('hides above the ceiling (dollhouse / top view keep their backdrop) and fades with its wall when the camera is behind it', async () => {
    live = await mountLiveScene({ camera: [2.5, 6, 3.8] });
    await live.update(night, 6);
    const [above] = cards(live.scene);
    expect(above).toBeDefined();
    expect(above!.visible).toBe(false);
    await live.unmount();
    // Behind wall 0 (z < 0): that wall fades out, and the card with it.
    live = await mountLiveScene({ camera: [2.5, 1.6, -3] });
    await live.update(night, 60);
    const [behind] = cards(live.scene);
    expect(behind).toBeDefined();
    expect(drawn(behind!)).toBe(false);
  });

  it('S7-07c (D13): under the baked camera the card follows the overlay scale (min(1, share)); 1 again on exit', async () => {
    live = await mountLiveScene();
    await live.update(night, 4);
    const [card] = cards(live.scene);
    const material = card!.material as Material & { color: Color };
    expect(material.color.r).toBe(1);
    await act(async () => useLiveCameraStore.setState({ overlayScale: 0.3 }));
    await live.advance(1);
    expect([material.color.r, material.color.g, material.color.b]).toEqual([0.3, 0.3, 0.3]);
    // The vertex gradient is untouched (the colour multiplies it).
    const { top } = windowNightSkyColors();
    const colours = card!.geometry.getAttribute('color');
    const position = card!.geometry.getAttribute('position');
    const topIndex = Array.from({ length: position.count }, (_, i) => i).find((i) => position.getY(i) > 0)!;
    expect(`#${new Color(colours.getX(topIndex), colours.getY(topIndex), colours.getZ(topIndex)).getHexString()}`).toBe(top);
    await act(async () => resetLiveCamera(null));
    await live.advance(1);
    expect(material.color.r).toBe(1);
    // A card mounted while the scale is already set (night entered under the baked camera) starts scaled.
    await live.update((sc) => ({ ...sc, lighting: { ...sc.lighting, exterior: { azimuth: 180, elevation: 30, intensity: 1, mode: 'SUN' } } }), 2);
    await act(async () => useLiveCameraStore.setState({ overlayScale: 0.5 }));
    await live.update(night, 4);
    const [again] = cards(live.scene);
    expect((again!.material as Material & { color: Color }).color.r).toBe(0.5);
  });
});
