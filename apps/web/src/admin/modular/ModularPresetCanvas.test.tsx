// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BoxGeometry, Mesh, MeshStandardMaterial, Object3D, Texture } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PreviewMember } from './ModularPresetCanvas';

const mocks = vi.hoisted(() => ({ clear: vi.fn() }));
vi.mock('@react-three/drei', () => {
  const useGLTF = Object.assign(() => ({ scene: null }), { clear: mocks.clear });
  const Null = () => null;
  return { Environment: Null, useGLTF, Html: Null, Line: Null, OrbitControls: Null, OrthographicCamera: Null, Stage: Null };
});
vi.mock('@react-three/fiber', () => ({ Canvas: () => null, useThree: () => ({ size: { width: 100, height: 100 } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { default: ModularPresetCanvas, createModelRegistry, disposeTree, topViewFrame } = await import('./ModularPresetCanvas');

const member = (itemId: string, glbUrl: string | null): PreviewMember => ({ itemId, moduleKey: itemId, x: 0, z: 0, rotationY: 0, width: 1, depth: 1, glbUrl });
const texturedMesh = () => {
  const map = new Texture();
  const normalMap = new Texture();
  const material = new MeshStandardMaterial({ map, normalMap });
  const geometry = new BoxGeometry();
  const mesh = new Mesh(geometry, material);
  const root = new Object3D();
  root.add(mesh);
  return { root, geometry, material, map, normalMap };
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  mocks.clear.mockReset();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

it('disposeTree disposes geometry, materials and every texture slot', () => {
  const t = texturedMesh();
  const spies = [vi.spyOn(t.geometry, 'dispose'), vi.spyOn(t.material, 'dispose'), vi.spyOn(t.map, 'dispose'), vi.spyOn(t.normalMap, 'dispose')];
  disposeTree(t.root);
  for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
});

it('the registry releases per URL and disposes only that URL’s clones', () => {
  const clear = vi.fn();
  const registry = createModelRegistry(clear);
  const a = texturedMesh();
  const b = texturedMesh();
  registry.register('a.glb', a.root);
  registry.register('b.glb', b.root);
  const aSpy = vi.spyOn(a.material, 'dispose');
  const bSpy = vi.spyOn(b.material, 'dispose');
  registry.release(['b.glb']);
  expect(clear).toHaveBeenCalledWith('b.glb');
  expect(clear).not.toHaveBeenCalledWith('a.glb');
  expect(bSpy).toHaveBeenCalled();
  expect(aSpy).not.toHaveBeenCalled();
  expect(registry.urls()).toEqual(['a.glb']);
});

it('clears only the URLs that leave the scene on a finish change, and all of them on unmount', () => {
  const render = (members: PreviewMember[]) => act(() => root.render(<ModularPresetCanvas members={members} rect={null} top={false} />));
  render([member('m0', 'a.glb'), member('m1', 'b.glb'), member('m2', null)]);
  expect(mocks.clear).not.toHaveBeenCalled();
  render([member('m0', 'a.glb'), member('m1', null)]);
  expect(mocks.clear.mock.calls.map((c) => c[0])).toEqual(['b.glb']);
  act(() => root.unmount());
  expect(mocks.clear.mock.calls.map((c) => c[0])).toContain('a.glb');
  root = createRoot(host);
});

it('topViewFrame targets an offset rectangle centre and fits its limiting dimension', () => {
  const rect = { minX: 1, maxX: 5, minZ: 1, maxZ: 3 };
  expect(topViewFrame(rect, { width: 560, height: 560 })).toEqual({ target: [3, 0, 2], zoom: 100 });
  expect(topViewFrame(rect, { width: 560, height: 140 })).toEqual({ target: [3, 0, 2], zoom: 50 });
});

it('topViewFrame uses the origin and a two-metre footprint without a rectangle', () => {
  expect(topViewFrame(null, { width: 280, height: 560 })).toEqual({ target: [0, 0, 0], zoom: 100 });
});
