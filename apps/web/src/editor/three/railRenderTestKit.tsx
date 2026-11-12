// @vitest-environment jsdom
/**
 * CV2-21b test kit: mounts a react-three-fiber element in jsdom with a stub renderer (nothing is drawn) and describes the resulting
 * three.js scene graph as plain data, so a snapshot pins names, transforms, geometry parameters and material flags.
 */
import { act, createRoot, events, extend, _roots, type ReconcilerRoot } from '@react-three/fiber';
import * as THREE from 'three';
import { PerspectiveCamera, type Mesh, type Object3D } from 'three';
import { type ReactElement } from 'react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

export interface Mounted {
  root: ReconcilerRoot<HTMLCanvasElement>;
  scene: THREE.Scene;
  unmount: () => Promise<void>;
}

export async function mountElement(element: ReactElement): Promise<Mounted> {
  const canvas = document.createElement('canvas');
  const root = createRoot(canvas);
  await root.configure({
    gl: {
      domElement: canvas,
      xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
      shadowMap: { enabled: true, type: 0, needsUpdate: false },
      render: () => {},
      setSize: () => {},
      setPixelRatio: () => {},
      getPixelRatio: () => 1,
      dispose: () => {},
    } as never,
    camera: new PerspectiveCamera(),
    size: { width: 100, height: 100, top: 0, left: 0 },
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root.render(element));
  return {
    root,
    scene: _roots.get(canvas)!.store.getState().scene,
    unmount: async () => {
      await act(async () => root.unmount());
    },
  };
}

const r = (n: number): number => Math.round(n * 1e6) / 1e6;
const vec = (v: { x: number; y: number; z: number }): [number, number, number] => [r(v.x), r(v.y), r(v.z)];

export interface NodeDescription {
  type: string;
  name?: string;
  userData?: unknown;
  position: [number, number, number];
  rotation: [number, number, number];
  renderOrder?: number;
  geometry?: { type: string; parameters?: unknown; vertices: number };
  material?: { type: string; color: string; metalness?: number; roughness?: number; transparent: boolean; userData: unknown };
  children?: NodeDescription[];
}

/** A scene node and everything below it as plain data (rounded to 1e-6). */
export function describe(node: Object3D): NodeDescription {
  const mesh = node as Mesh;
  const material = mesh.isMesh ? (mesh.material as THREE.MeshStandardMaterial) : undefined;
  return {
    type: node.type,
    ...(node.name ? { name: node.name } : {}),
    ...(Object.keys(node.userData).length ? { userData: node.userData } : {}),
    position: vec(node.position),
    rotation: [r(node.rotation.x), r(node.rotation.y), r(node.rotation.z)],
    ...(node.renderOrder ? { renderOrder: node.renderOrder } : {}),
    ...(mesh.isMesh
      ? {
          geometry: {
            type: mesh.geometry.type,
            ...((mesh.geometry as unknown as { parameters?: unknown }).parameters ? { parameters: (mesh.geometry as unknown as { parameters: unknown }).parameters } : {}),
            vertices: mesh.geometry.attributes.position?.count ?? 0,
          },
          material: {
            type: material!.type,
            color: `#${material!.color.getHexString()}`,
            ...(material!.metalness !== undefined ? { metalness: material!.metalness } : {}),
            ...(material!.roughness !== undefined ? { roughness: material!.roughness } : {}),
            transparent: material!.transparent,
            userData: material!.userData,
          },
        }
      : {}),
    ...(node.children.length ? { children: node.children.map(describe) } : {}),
  };
}

/** Every mesh below `node`, depth first. */
export function meshesOf(node: Object3D): Mesh[] {
  const out: Mesh[] = [];
  node.traverse((o) => {
    if ((o as Mesh).isMesh) out.push(o as Mesh);
  });
  return out;
}
