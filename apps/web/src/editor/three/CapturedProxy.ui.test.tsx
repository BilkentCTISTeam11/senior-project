// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CapturedObjectSchema } from '@keyif/scene-schema';
import * as sceneSchema from '@keyif/scene-schema';
import { type ProxyTemplate } from '@keyif/scene-engine';
import * as sceneEngine from '@keyif/scene-engine';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Raycaster,
  PerspectiveCamera,
} from 'three';
const mocks = vi.hoisted(() => ({ query: vi.fn(), gltf: vi.fn() }));
vi.mock('../editor.api', () => ({ useProxyTemplates: mocks.query, fetchProductsBatch: vi.fn() }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, useGLTF: mocks.gltf }));
vi.mock('@react-three/fiber', () => ({
  useThree: (select?: (state: { raycaster: Raycaster }) => unknown) => {
    const state = {
      raycaster: new Raycaster(),
      camera: new PerspectiveCamera(),
      gl: { domElement: document.createElement('canvas') },
    };
    return select ? select(state) : state;
  },
}));
import { CapturedObjectsMesh } from './CapturedObjectsMesh';
const object = CapturedObjectSchema.parse({
  id: 'scan',
  category: 'seating.sofa',
  width: 2,
  depth: 1,
  height: 1,
  position: { x: 3, y: 0.4, z: 5 },
  rotationY: 1,
});
const template: ProxyTemplate = {
  id: 'sofa',
  code: 'sofa',
  captureKeys: ['seating.sofa'],
  categorySlug: null,
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  bounds: { w: 2, d: 1, h: 1 },
  ranges: {
    widthMinCm: 100,
    widthMaxCm: 300,
    depthMinCm: 50,
    depthMaxCm: 150,
    heightMinCm: 50,
    heightMaxCm: 150,
  },
  glbUrl: '/sofa.glb',
};
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
});
const render = () => act(() => root.render(<CapturedObjectsMesh objects={[object]} editable />));
it('chooses and scales the GLB while preserving exactly one named picking box', () => {
  const scene = new Group();
  scene.add(new Mesh(new BoxGeometry(1, 2, 0.5), new MeshStandardMaterial()));
  mocks.query.mockReturnValue({ data: [template], isError: false });
  mocks.gltf.mockReturnValue({ scene });
  render();
  expect(mocks.gltf).toHaveBeenCalledWith('/sofa.glb');
  expect(container.querySelector('primitive')?.getAttribute('scale')).toBe('2,0.5,2');
  expect(container.querySelectorAll('[name="captured-object-scan"]')).toHaveLength(1);
  expect(container.querySelectorAll('boxgeometry')).toHaveLength(1);
});
it('shows the translucent box for no match, missing templates and query errors', () => {
  for (const query of [
    { data: [], isError: false },
    { data: undefined },
    { data: [template], isError: true },
  ]) {
    mocks.query.mockReturnValue(query);
    render();
    expect(container.querySelector('primitive')).toBeNull();
    expect(container.querySelector('[opacity="0.6"]')).not.toBeNull();
  }
});
it('keeps the box during suspension', () => {
  mocks.query.mockReturnValue({ data: [template] });
  mocks.gltf.mockImplementation(() => {
    throw new Promise(() => {});
  });
  render();
  expect(container.querySelector('[opacity="0.6"]')).not.toBeNull();
});
it('keeps the box after GLB failure', () => {
  mocks.query.mockReturnValue({ data: [template] });
  mocks.gltf.mockImplementation(() => {
    throw new Error('asset offline');
  });
  render();
  expect(container.querySelector('[opacity="0.6"]')).not.toBeNull();
});

it('memoises template picks per scan across pose/colour changes, and repicks for size/kind changes', () => {
  const pick = vi.spyOn(sceneEngine, 'pickProxyTemplate');
  mocks.query.mockReturnValue({ data: [], isError: false });
  render();
  expect(pick).toHaveBeenCalledTimes(1);
  act(() =>
    root.render(
      <CapturedObjectsMesh
        objects={[
          { ...object, position: { ...object.position, x: 4 }, rotationY: 2, colorHex: '#123456' },
        ]}
        editable
      />,
    ),
  );
  expect(pick).toHaveBeenCalledTimes(1);
  act(() => root.render(<CapturedObjectsMesh objects={[{ ...object, width: 3 }]} editable />));
  expect(pick).toHaveBeenCalledTimes(2);
  act(() =>
    root.render(
      <CapturedObjectsMesh objects={[{ ...object, category: 'seating.chair' }]} editable />,
    ),
  );
  expect(pick).toHaveBeenCalledTimes(3);
});

it('repicks a new item template and falls back to a box after an item becomes a building part', () => {
  const scene = new Group();
  scene.add(new Mesh(new BoxGeometry(2, 1, 1), new MeshStandardMaterial()));
  mocks.gltf.mockReset().mockReturnValue({ scene });
  const chair = {
    ...template,
    id: 'chair',
    code: 'chair',
    captureKeys: ['seating.chair'],
    glbUrl: '/chair.glb',
  };
  mocks.query.mockReturnValue({ data: [template, chair], isError: false });
  render();
  expect(mocks.gltf).toHaveBeenLastCalledWith('/sofa.glb');
  const otherItem = sceneSchema.retypeCapturedObject(object, 'seating.chair');
  act(() => root.render(<CapturedObjectsMesh objects={[otherItem]} editable />));
  expect(mocks.gltf).toHaveBeenLastCalledWith('/chair.glb');
  expect(container.querySelector('primitive')).not.toBeNull();
  const structure = sceneSchema.retypeCapturedObject(otherItem, 'structure.column');
  act(() => root.render(<CapturedObjectsMesh objects={[structure]} editable />));
  expect(container.querySelector('primitive')).toBeNull();
  expect(container.querySelector('[opacity="0.6"]')).not.toBeNull();
});

const generated = {
  ...object,
  generatedModel: { key: 'gen/a/b.glb', source: 'SAM3D' as const, fit: 'UNIFORM' as const, url: 'http://assets/gen/a/b.glb' },
};
it('M9-1c: loads the generated GLB at scale 1 (UNIFORM) and the captured box (BOX), not the proxy template', () => {
  const scene = new Group();
  scene.add(new Mesh(new BoxGeometry(1, 2, 0.5), new MeshStandardMaterial()));
  mocks.query.mockReturnValue({ data: [template], isError: false });
  mocks.gltf.mockReset().mockReturnValue({ scene });
  act(() => root.render(<CapturedObjectsMesh objects={[generated]} editable />));
  expect(mocks.gltf).toHaveBeenCalledWith('http://assets/gen/a/b.glb');
  expect(mocks.gltf).not.toHaveBeenCalledWith('/sofa.glb');
  expect(container.querySelector('primitive')?.getAttribute('scale')).toBe('1,1,1');
  expect(container.querySelectorAll('[name="captured-object-scan"]')).toHaveLength(1);
  const box = { ...generated, generatedModel: { ...generated.generatedModel, fit: 'BOX' as const } };
  act(() => root.render(<CapturedObjectsMesh objects={[box]} editable />));
  expect(container.querySelector('primitive')?.getAttribute('scale')).toBe('2,0.5,2');
});
it('M9-1c: a generated GLB that fails to load falls back to the proxy template, then the box', () => {
  const scene = new Group();
  scene.add(new Mesh(new BoxGeometry(1, 2, 0.5), new MeshStandardMaterial()));
  mocks.query.mockReturnValue({ data: [template], isError: false });
  mocks.gltf.mockReset().mockImplementation((url: string) => {
    if (url.startsWith('http://assets')) throw new Error('404');
    return { scene };
  });
  act(() => root.render(<CapturedObjectsMesh objects={[generated]} editable />));
  expect(mocks.gltf).toHaveBeenCalledWith('/sofa.glb');
  expect(container.querySelector('primitive')?.getAttribute('scale')).toBe('2,0.5,2');
  mocks.query.mockReturnValue({ data: [], isError: false });
  act(() => root.render(<CapturedObjectsMesh objects={[{ ...generated, id: 'other' }]} editable />));
  expect(container.querySelector('primitive')).toBeNull();
  expect(container.querySelector('[opacity="0.6"]')).not.toBeNull();
});
