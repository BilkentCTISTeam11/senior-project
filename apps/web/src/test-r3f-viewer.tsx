/**
 * CV2-15 Part B: a DOM stand-in for @react-three/fiber and @react-three/drei so the product viewer's tier/lifecycle
 * logic runs in jsdom. R3F intrinsics (mesh, group, primitive, lights) render as inert DOM elements; frames are
 * driven by `tick()`; `useGLTF` resolves from a per-test registry (pending, loaded or failed).
 */
import { useEffect, useRef, type ReactNode } from 'react';
import {
  BoxGeometry,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  Texture,
  Vector3,
} from 'three';
import { vi } from 'vitest';

type Entry =
  | { kind: 'pending'; promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void }
  | { kind: 'loaded'; gltf: { scene: Object3D } }
  | { kind: 'failed'; error: unknown };

export interface FakeGltf {
  gltf: { scene: Object3D };
  geometryDispose: ReturnType<typeof vi.fn>;
  materialDispose: ReturnType<typeof vi.fn>;
  textureDispose: ReturnType<typeof vi.fn>;
  textures: Texture[];
}

/** A one-mesh GLTF scene with `textureCount` textures, each resource's dispose spied. */
export function fakeGltf(textureCount = 2): FakeGltf {
  const geometry = new BoxGeometry(2, 1, 1);
  const material = new MeshStandardMaterial();
  const textures = Array.from({ length: textureCount }, () => new Texture());
  if (textures[0]) material.map = textures[0];
  if (textures[1]) material.normalMap = textures[1];
  if (textures[2]) material.roughnessMap = textures[2];
  const geometryDispose = vi.fn();
  const materialDispose = vi.fn();
  const textureDispose = vi.fn();
  geometry.dispose = geometryDispose;
  material.dispose = materialDispose;
  for (const t of textures) t.dispose = textureDispose;
  const scene = new Object3D();
  scene.add(new Mesh(geometry, material));
  return { gltf: { scene }, geometryDispose, materialDispose, textureDispose, textures };
}

const frames = new Set<{ current: (state: FakeState) => void }>();
const registry = new Map<string, Entry>();

export interface FakeState {
  gl: {
    domElement: HTMLCanvasElement;
    initTexture: ReturnType<typeof vi.fn>;
    compileAsync: ReturnType<typeof vi.fn>;
  };
  camera: PerspectiveCamera;
  scene: Object3D & { environment?: unknown; environmentIntensity?: number };
  size: { width: number; height: number };
  controls: { target: Vector3; minDistance: number };
  get: () => FakeState;
}

function makeState(): FakeState {
  const state: FakeState = {
    gl: {
      domElement: document.createElement('canvas'),
      initTexture: vi.fn(),
      compileAsync: vi.fn(() => Promise.resolve()),
    },
    camera: new PerspectiveCamera(45, 1.5),
    scene: new Object3D(),
    size: { width: 900, height: 600 },
    controls: { target: new Vector3(), minDistance: 0.7 },
    get: () => state,
  };
  return state;
}

export const r3f = {
  state: makeState(),
  boundsFit: vi.fn(),
  gltfRequests: [] as string[],
  clear: vi.fn(),
};

export function resetR3f() {
  frames.clear();
  registry.clear();
  r3f.state = makeState();
  r3f.boundsFit.mockClear();
  r3f.clear.mockClear();
  r3f.gltfRequests = [];
}

/** Runs one frame: every mounted useFrame callback. */
export function tick() {
  for (const cb of [...frames]) cb.current(r3f.state);
}

export function setGltfLoaded(url: string, gltf: { scene: Object3D }) {
  const previous = registry.get(url);
  registry.set(url, { kind: 'loaded', gltf });
  if (previous?.kind === 'pending') previous.resolve();
}

export function setGltfPending(url: string) {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  registry.set(url, { kind: 'pending', promise, resolve, reject });
}

export function setGltfFailed(url: string, error: unknown) {
  const previous = registry.get(url);
  registry.set(url, { kind: 'failed', error });
  // Suspense retries on settle either way; the retry then throws the error.
  if (previous?.kind === 'pending') previous.resolve();
}

function useGLTF(url: string) {
  r3f.gltfRequests.push(url);
  const entry = registry.get(url);
  if (!entry) throw new Error(`test: no GLTF registered for ${url}`);
  if (entry.kind === 'pending') throw entry.promise;
  if (entry.kind === 'failed') throw entry.error;
  return entry.gltf;
}
useGLTF.clear = (url: string) => r3f.clear(url);
useGLTF.preload = () => {};

const boundsApi = {
  refresh: () => boundsApi,
  reset: () => boundsApi,
  clip: () => boundsApi,
  fit: () => {
    r3f.boundsFit();
    return boundsApi;
  },
};

export const fiberMock = {
  Canvas: ({
    children,
    onCreated,
  }: {
    children: ReactNode;
    onCreated?: (state: FakeState) => void;
  }) => {
    const created = useRef(false);
    useEffect(() => {
      if (created.current) return;
      created.current = true;
      onCreated?.(r3f.state);
    }, [onCreated]);
    return <div data-testid="r3f-canvas">{children}</div>;
  },
  useFrame: (cb: (state: FakeState) => void) => {
    const ref = useRef(cb);
    useEffect(() => {
      ref.current = cb;
    });
    useEffect(() => {
      frames.add(ref);
      return () => {
        frames.delete(ref);
      };
    }, []);
  },
  useThree: <T,>(selector: (state: FakeState) => T) => selector(r3f.state),
};

export const dreiMock = {
  Bounds: ({ children }: { children: ReactNode }) => <>{children}</>,
  ContactShadows: () => null,
  OrbitControls: () => null,
  Html: ({ children }: { children?: ReactNode }) => <div data-testid="drei-html">{children}</div>,
  Line: () => null,
  useBounds: () => boundsApi,
  useGLTF,
};

/** R3F intrinsic tags rendered into the DOM make React warn; those warnings are expected here. */
export function silenceIntrinsicWarnings() {
  const original = console.error;
  return vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    const text = String(args[0]);
    if (
      /unrecognized in this browser|non-boolean attribute|incorrect casing|does not recognize the|for a non-boolean/.test(
        text,
      )
    )
      return;
    original(...args);
  });
}
