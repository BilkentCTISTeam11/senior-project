import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DoubleSide, type BufferGeometry, type Material } from 'three';
import type * as ReactModule from 'react';
import { resolveStairLights, roomStairView, type RoomStairView, type StairLightGeometry } from '@keyif/scene-engine';
import { testHome } from '../homeStairsTestKit';
import { StairLightMeshes, StairLights } from './StairLights';
import { HomeStairsLayer } from './HomeStairsLayer';
import { shellFade } from './shellFade';
import { spotWall } from './stairLightMeshes';

// Renderer-less: the hooks run inline and the effects' cleanups are collected, as roomShellSlide.test.tsx does.
const cleanups = vi.hoisted(() => [] as (() => void)[]);
const frames = vi.hoisted(() => [] as (() => void)[]);
vi.mock('@react-three/fiber', () => ({ useFrame: (frame: () => void) => void frames.push(frame) }));
// The S7-07d glow gate and the baked camera's overlay scale read React context and stores: no renderer here.
vi.mock('./lampGlowGate', () => ({ useLampGlowShown: () => true }));
vi.mock('./liveCamera', () => ({ useBakedOverlayScale: () => 1 }));
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useMemo: (compute: () => unknown) => compute(),
  useRef: (value: unknown) => ({ current: value }),
  useLayoutEffect: (effect: () => void) => {
    effect();
  },
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  },
}));
afterEach(() => {
  cleanups.length = 0;
  frames.length = 0;
  shellFade.walls = [];
});

const findAll = (node: ReactNode, predicate: (e: ReactElement) => boolean, out: ReactElement[] = []) => {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
};

const view = (id: string): RoomStairView => roomStairView(testHome(), id);

describe('HomeStairsLayer (P3-6i)', () => {
  it('renders nothing for a view without stairs', () => {
    expect(HomeStairsLayer({ view: { ...view('b'), stairs: [] } })).toBeNull();
  });

  it('puts the home-frame meshes in one group carrying the view frame', () => {
    const v = view('b');
    const group = HomeStairsLayer({ view: v })!;
    expect(group.type).toBe('group');
    expect(group.props).toMatchObject({ name: 'home-stairs', position: [0, -2.8, 0], rotation: [0, 0, 0] });
    expect(findAll(group, (e) => e.type === 'mesh')).toHaveLength(v.stairs.reduce((n, s) => n + 1 + (s.meshUpper ? 1 : 0), 0));
  });

  it('turns the group by the negative of the room rotation', () => {
    const v = { ...view('a'), frame: { position: [1, -2, 3] as [number, number, number], rotationY: -0.5 } };
    expect(HomeStairsLayer({ view: v })!.props).toMatchObject({ position: [1, -2, 3], rotation: [0, -0.5, 0] });
  });

  it('meshes take no pointer, cast no shadow, carry no userData and share one neutral material', () => {
    const meshes = findAll(HomeStairsLayer({ view: view('b') }), (e) => e.type === 'mesh');
    expect(meshes.length).toBeGreaterThan(0);
    for (const m of meshes) {
      const p = m.props as { raycast: () => unknown; castShadow: boolean; userData?: unknown; material: Material; name?: string };
      expect(p.raycast()).toBeNull();
      expect(p.castShadow).toBe(false);
      expect(p.userData).toBeUndefined();
      expect(p.name).toBeUndefined();
      expect(p.material.side).toBe(DoubleSide);
    }
    expect(new Set(meshes.map((m) => (m.props as { material: Material }).material)).size).toBe(1);
  });

  it('disposes its geometries and material when it goes', () => {
    const meshes = findAll(HomeStairsLayer({ view: view('b') }), (e) => e.type === 'mesh');
    const geometries = meshes.map((m) => (m.props as { geometry: BufferGeometry }).geometry);
    const material = (meshes[0]!.props as { material: Material }).material;
    const spies = [...geometries, material].map((o) => vi.spyOn(o, 'dispose'));
    cleanups.forEach((c) => c());
    for (const s of spies) expect(s).toHaveBeenCalledTimes(1);
  });
});

describe('step lights (CV3-11 §4.7)', () => {
  it('sit in the stairs group and add at most two draw calls for every stair', () => {
    const v = view('a');
    expect(findAll(HomeStairsLayer({ view: v })!, (e) => e.type === StairLights)).toHaveLength(1);
    const { lights } = resolveStairLights([{ id: 'z', kind: 'STAIR_LIGHT', connectionId: 'c1', mode: 'NOSING', every: 1 }], [v.stairs[0]!.light!]);
    const meshes = findAll(StairLightMeshes({ lights, washOpacity: 0.5 }), (e) => e.type === 'mesh');
    expect(meshes.map((m) => (m.props as { name: string }).name)).toEqual(['stair-light-strips', 'stair-light-wash']);
  });

  // A 4 x 3 m room; wall 0 runs along z = 0 with its inward normal +z, wall 2 along z = 3.
  const floor: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const identity = { position: [0, 0, 0] as [number, number, number], rotationY: 0 };
  const spot = (z: number, normal: [number, number]) =>
    ({ id: `s${z}`, zoneId: 'z', kind: 'STAIR', length: 0, frame: { origin: [2, z] as [number, number], dir: [normal[1], -normal[0]] as [number, number], normal }, box: { id: 'b', part: 'LED_STRIP', s: [-0.04, 0.04], y: [0.3, 0.38], d: [0, 0.008] } }) as unknown as StairLightGeometry['runs'][number];

  it('finds the wall a spot is on, through the view frame', () => {
    expect(spotWall(spot(0, [0, 1]), identity, floor)).toBe(0);
    expect(spotWall(spot(3, [0, -1]), identity, floor)).toBe(2);
    // Mid-room (a stair's side on another wall), or looking the other way: on no wall.
    expect(spotWall(spot(1.5, [0, 1]), identity, floor)).toBeNull();
    expect(spotWall(spot(0, [0, -1]), identity, floor)).toBeNull();
    // Home frame turned half round and shifted onto the room: the home's z = 0 face is the room's wall 2.
    expect(spotWall(spot(0, [0, 1]), { position: [4, 0, 3], rotationY: Math.PI }, floor)).toBe(2);
  });

  it('a wall spot hides with its faded wall and comes back; a spot on no wall stays', () => {
    const lights: StairLightGeometry[] = [{ zoneId: 'z', connectionId: 'c1', mode: 'WALL_SPOT', runs: [spot(0, [0, 1]), spot(1.5, [0, 1])], washes: [] }];
    const meshes = findAll(StairLightMeshes({ lights, washOpacity: 0.5, wallOf: (run) => spotWall(run, identity, floor) }), (e) => e.type === 'mesh');
    const index = (meshes[0]!.props as { geometry: BufferGeometry }).geometry.index!.array;
    const full = Array.from(index);
    const half = full.length / 2;
    shellFade.walls = [0.1, 1, 1, 1];
    frames.at(-1)!();
    expect(Array.from(index.slice(0, half)).every((i) => i === 0)).toBe(true);
    expect(Array.from(index.slice(half))).toEqual(full.slice(half));
    shellFade.walls = [1, 1, 1, 1];
    frames.at(-1)!();
    expect(Array.from(index)).toEqual(full);
  });
});
