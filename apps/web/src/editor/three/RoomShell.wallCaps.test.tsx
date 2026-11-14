// @vitest-environment jsdom
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import { useEditorStore } from '../editor.store';
import { RoomShell } from './RoomShell';
import { shellFade } from './shellFade';

/**
 * LV-8c: the wall caps of a platform and of a dropped ceiling mount unpickable, in the floor's / ceiling's fade group (never
 * the wall's), with the polygon-offset material and no shadow caster. Renderer-less, driven like RoomShell.inspect.test.tsx.
 */
const frames = vi.hoisted(() => ({
  callbacks: [] as ((state: unknown, delta: number) => void)[],
  camera: { position: { x: 0, y: 0, z: 0 } },
  refs: [] as { current: unknown }[],
  cursor: 0,
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => (frames.refs[frames.cursor++] ??= { current: value }),
  useMemo: (compute: () => unknown) => compute(),
  useState: (value: unknown) => [typeof value === 'function' ? value() : value, vi.fn()],
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
vi.mock('../editor.store', async (original) => {
  const actual = await original<typeof EditorStoreModule>();
  return {
    ...actual,
    useEditorStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useEditorStore.getState>) => unknown) => selector(actual.useEditorStore.getState()),
      actual.useEditorStore,
    ),
  };
});
vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: frames.camera, gl: {} }),
  useFrame: (callback: (state: unknown, delta: number) => void) => void frames.callbacks.push(callback),
}));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Line: () => null, useGLTF: vi.fn() }));

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.6,
  openings: [], capturedObjects: [],
  // Both areas touch the x = 0 wall.
  raisedAreas: [{ id: 'r', x: 0, z: 0.5, width: 1.5, depth: 1.5, elevation: 0.2 }],
  ceilingAreas: [{ id: 'd', x: 0, z: 0.5, width: 1.5, depth: 1.5, elevation: 0.3 }],
  structures: [], structureOpenings: [],
};
const scene = emptyScene('r');

const findAll = (node: ReactNode, predicate: (e: ReactElement) => boolean, out: ReactElement[] = []) => {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
};
const meshNamed = (root: ReactElement, name: string) => findAll(root, (e) => e.type === 'mesh' && (e.props as { name?: string }).name === name);
type Fake = { visible: boolean; material: { opacity: number; transparent: boolean; depthWrite: boolean } };
const fake = (): Fake => ({ visible: true, material: { opacity: 1, transparent: false, depthWrite: true } });

/** Mounts the shell, attaches fake meshes to every named cap's ref callback, returns them. */
function mount() {
  frames.refs.length = 0;
  frames.cursor = 0;
  frames.callbacks.length = 0;
  useEditorStore.setState({ room, scene, products: {}, cameraMode: 'ORBIT', readOnly: false });
  const root = RoomShell({ room, scene }) as ReactElement;
  const attach = (name: string) =>
    meshNamed(root, name).map((m) => {
      const f = fake();
      (m.props as { ref: (v: unknown) => void }).ref(f);
      return { element: m, fake: f };
    });
  return { root, raised: attach('shell-raised-wall-cap'), ceiling: attach('shell-ceiling-dropped-wall-cap') };
}
function frame(at: [number, number, number], n = 8) {
  frames.camera.position = { x: at[0], y: at[1], z: at[2] };
  for (let i = 0; i < n; i++) for (const callback of frames.callbacks) callback({}, 1);
}

beforeEach(() => {
  frames.refs.length = 0;
  shellFade.walls = [];
  shellFade.ceiling = 1;
});

describe('RoomShell wall caps (LV-8c)', () => {
  it('mounts one cap per covered wall edge, unpickable, doubleSided with polygon offset, not a shadow caster', () => {
    const { root, raised, ceiling } = mount();
    expect(raised).toHaveLength(1);
    expect(ceiling).toHaveLength(1);
    for (const { element } of [...raised, ...ceiling]) {
      const props = element.props as { raycast: () => unknown; castShadow?: boolean; children: ReactElement };
      expect(props.raycast()).toBeNull();
      expect(props.castShadow).toBeFalsy();
      const material = props.children;
      expect(material.type).toBeTypeOf('function'); // SurfaceMaterial
      expect(material.props).toMatchObject({ doubleSided: true, polygonOffset: true });
    }
    // No caster is added for them: no ShadowCaster element carries a cap geometry.
    const capGeos = [...raised, ...ceiling].map(({ element }) => (element.props as { geometry: unknown }).geometry);
    const casters = findAll(root, (e) => typeof e.type === 'function' && e.type.name === 'ShadowCaster');
    expect(casters.length).toBeGreaterThan(0);
    for (const c of casters) expect(capGeos).not.toContain((c.props as { geometry?: unknown }).geometry);
  });

  it('the platform cap follows the floor visibility (hidden from below), the ceiling cap follows the ceiling fade', () => {
    const { raised, ceiling } = mount();
    frame([2, 1.4, 1.5]); // inside the room
    expect(raised[0]!.fake.visible).toBe(true);
    expect(ceiling[0]!.fake.visible).toBe(true);
    expect(ceiling[0]!.fake.material.opacity).toBe(1);
    // A camera below the floor hides the platform with its cap; the ceiling still shows.
    frame([2, -3, 1.5]);
    expect(raised[0]!.fake.visible).toBe(false);
    expect(ceiling[0]!.fake.visible).toBe(true);
    // A camera above the ceiling hides the ceiling and its cap at once; the platform cap shows again.
    frame([2, 5, 1.5]);
    expect(ceiling[0]!.fake.visible).toBe(false);
    expect(ceiling[0]!.fake.material.opacity).toBe(0);
    expect(raised[0]!.fake.visible).toBe(true);
  });

  it('three raised cap intervals still mount a single merged cap mesh', () => {
    frames.refs.length = 0;
    frames.cursor = 0;
    const multi: RoomDocument = {
      ...room,
      raisedAreas: [
        { id: 'r1', x: 0, z: 0.2, width: 1, depth: 0.6, elevation: 0.2 },
        { id: 'r2', x: 0, z: 1.2, width: 1, depth: 0.6, elevation: 0.2 },
        { id: 'r3', x: 0, z: 2.2, width: 1, depth: 0.6, elevation: 0.2 },
      ],
    };
    const root = RoomShell({ room: multi, scene }) as ReactElement;
    const meshes = meshNamed(root, 'shell-raised-wall-cap');
    expect(meshes).toHaveLength(1);
    const geo = (meshes[0]!.props as { geometry: { index: { count: number } } }).geometry;
    expect(geo.index.count).toBeGreaterThanOrEqual(3 * 6);
  });

  it('a room with no area touching a wall mounts no cap', () => {
    frames.refs.length = 0;
    frames.cursor = 0;
    const free: RoomDocument = {
      ...room,
      raisedAreas: [{ id: 'r', x: 1, z: 0.5, width: 1, depth: 1, elevation: 0.2 }],
      ceilingAreas: [{ id: 'd', x: 1, z: 0.5, width: 1, depth: 1, elevation: 0.3 }],
    };
    const root = RoomShell({ room: free, scene }) as ReactElement;
    expect(meshNamed(root, 'shell-raised-wall-cap')).toHaveLength(0);
    expect(meshNamed(root, 'shell-ceiling-dropped-wall-cap')).toHaveLength(0);
  });
});
