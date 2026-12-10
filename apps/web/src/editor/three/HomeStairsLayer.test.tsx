import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DoubleSide, type BufferGeometry, type Material } from 'three';
import type * as ReactModule from 'react';
import { resolveStairLights, roomStairView, type RoomStairView } from '@keyif/scene-engine';
import { testHome } from '../homeStairsTestKit';
import { StairLightMeshes, StairLights } from './StairLights';
import { HomeStairsLayer } from './HomeStairsLayer';

// Renderer-less: the hooks run inline and the effects' cleanups are collected, as roomShellSlide.test.tsx does.
const cleanups = vi.hoisted(() => [] as (() => void)[]);
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useMemo: (compute: () => unknown) => compute(),
  useLayoutEffect: (effect: () => void) => {
    effect();
  },
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  },
}));
afterEach(() => { cleanups.length = 0; });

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
});
