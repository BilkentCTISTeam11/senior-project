// @vitest-environment jsdom
import '../render/liveScene.testkit'; // first: registers the mocks
import { act } from '@react-three/fiber';
import { afterEach, describe, expect, it } from 'vitest';
import { Color, type Material, type Mesh, type Object3D } from 'three';
import { LIVE_ROOM, mountLiveScene, type LiveScene } from '../render/liveScene.testkit';
import { useBakeStore } from '../bake/bake.store';
import { appliedTestBake } from '../bake/bakeTestKit';
import { fixtureGlowBase } from './fixtureEmission';
import { resetLiveCamera, useLiveCameraStore } from './liveCamera';
import { LED_LOOK, LED_WASH_COLOUR, LED_WASH_OPACITY } from './ledLook';

/**
 * S7-07c (D13): a treated wall zone with a lit LED strip mounted in the real RoomShell. Its additive wash ignores the exposure, so under the
 * baked camera its colour follows the store's `overlayScale` (min(1, night share)); a new wash material (a lighting preset change) starts
 * scaled. Kept out of `DesignWallZones.render.test.tsx`: that file stubs React's layout effects, which is where the scale is applied.
 */
let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
  resetLiveCamera(null);
  useBakeStore.getState().reset();
});

const ROOM = { ...LIVE_ROOM, walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] };
const LINING = { id: 'led-zone', kind: 'WALL_ZONE', wallId: 'w0', from: 3.2, to: 4.6, top: 1.1, protrusion: 0.04, panel: { style: 'SLAT', led: 'TOP' } };
const wash = (root: Object3D) => {
  let out: Mesh | undefined;
  root.traverse((o) => {
    if (o.name === 'wall-led-wash:led-zone') out = o as Mesh;
  });
  return out;
};
const materialOf = (mesh: Mesh | undefined) => mesh!.material as Material & { color: Color; opacity: number };
const scaled = (s: number) => new Color(LED_WASH_COLOUR).multiplyScalar(s);
const expectColour = (actual: Color, want: Color) => {
  expect(actual.r).toBeCloseTo(want.r, 9);
  expect(actual.g).toBeCloseTo(want.g, 9);
  expect(actual.b).toBeCloseTo(want.b, 9);
};

const named = (root: Object3D, name: string) => {
  let out: Mesh | undefined;
  root.traverse((o) => {
    if (o.name === name) out = o as Mesh;
  });
  return out;
};

describe('S7-07d: the hidden LED before a bake (mounted)', () => {
  it('switch on, no bake: the strip does not glow (base recorded) and the wash is mounted at scale 0; the bake applied: as before', async () => {
    live = await mountLiveScene({ designZones: [LINING], store: { room: ROOM } });
    const strip = named(live.scene, 'wall-led-strip:led-zone')!;
    const stripMaterial = strip.material as Material & { emissiveIntensity: number };
    expect(stripMaterial.emissiveIntensity).toBe(0);
    expect(fixtureGlowBase(stripMaterial)).toBe(LED_LOOK.intensity);
    // The diffuser face (L4) stays on the switch: mounted and tagged for the render.
    expect(named(live.scene, 'wall-led-diffuser:led-zone')!.userData).toMatchObject({ ledDiffuser: true, render: 'keep' });
    const first = materialOf(wash(live.scene));
    expect(first.colorWrite).toBe(true);
    expectColour(first.color, scaled(0));

    await act(async () => useBakeStore.setState(appliedTestBake()));
    await live.advance(1);
    expect(stripMaterial.emissiveIntensity).toBe(LED_LOOK.intensity);
    expect(materialOf(wash(live.scene))).toBe(first);
    expectColour(first.color, scaled(1));
  });
});

describe('S7-07c LED wash under the baked camera (mounted)', () => {
  it('follows the overlay scale; resetLiveCamera restores it; a new wash material (preset change) starts scaled', async () => {
    useBakeStore.setState(appliedTestBake());
    live = await mountLiveScene({ designZones: [LINING], store: { room: ROOM } });
    const first = materialOf(wash(live.scene));
    expectColour(first.color, scaled(1));

    await act(async () => useLiveCameraStore.setState({ overlayScale: 0.3 }));
    await live.advance(1);
    expectColour(materialOf(wash(live.scene)).color, scaled(0.3));

    await act(async () => resetLiveCamera(null));
    await live.advance(1);
    expectColour(materialOf(wash(live.scene)).color, scaled(1));

    // Scaled again, then an evening preset: the wash opacity changes, so the zone builds a new material, which must start scaled.
    await act(async () => useLiveCameraStore.setState({ overlayScale: 0.3 }));
    await live.update((s) => ({ ...s, lighting: { ...s.lighting, preset: 'WARM_EVENING' } }), 2);
    const next = materialOf(wash(live.scene));
    expect(next).not.toBe(first);
    expect(first.userData.base).toBe(LED_WASH_OPACITY.day);
    expect(next.userData.base).toBe(LED_WASH_OPACITY.night);
    expectColour(next.color, scaled(0.3));
  });
});
