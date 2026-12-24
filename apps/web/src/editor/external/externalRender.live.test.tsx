// @vitest-environment jsdom
import '../render/liveScene.testkit'; // first: registers the mocks
import { act } from 'react';
import { Box3, type Mesh, PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderLighting } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { buildRenderScene } from '../render/buildRenderScene';
import { LIVE_ROOM, mountLiveScene, type LiveScene } from '../render/liveScene.testkit';
import { fixtureDimsOf } from '../three/fixtureLights';
import * as proxyTexture from '../three/proxyTexture';
import { EXT_ID, externalItem, externalRow } from './external.fixtures';
import { externalEditorProduct } from './externalItems';

/** PRO-V1-8 acceptance 1, "in the render": the box of an off-platform product on the real mounted editor tree and in the scene handed to the tracer. */
let live: LiveScene | undefined;
const captions: string[] = [];
beforeEach(() => {
  captions.length = 0;
  // The testkit has no 2D canvas; which caption is asked for is what matters here (the drawing: proxyTexture.test.ts).
  vi.spyOn(proxyTexture, 'loadProxyTexture').mockImplementation((product) => {
    captions.push(product.name);
    return new Promise(() => {});
  });
});
afterEach(async () => {
  await live?.unmount();
  live = undefined;
  vi.restoreAllMocks();
});
const withName = (name: string) => useEditorStore.setState((s) => ({ products: { ...s.products, [EXT_ID]: externalEditorProduct(externalRow({ name })) } }));

it('is in the render scene at its place and size, and a rename draws its caption again', async () => {
  live = await mountLiveScene();
  await act(async () => withName('Mermer sehpa'));
  await live.update((scene) => ({ ...scene, items: [...scene.items, externalItem('ext-1', 1.2, 1.5)] }), 4);
  const state = useEditorStore.getState();
  const eye = new PerspectiveCamera(60, 1.5, 0.05, 50);
  eye.position.set(2.5, 1.5, 2);
  eye.updateMatrixWorld(true);
  const lighting = renderLighting({ room: LIVE_ROOM, scene: state.scene!, fixtures: fixtureDimsOf(state.products) });
  const result = buildRenderScene(live.scene, { camera: eye, cameraMode: 'ORBIT', room: LIVE_ROOM, lighting });
  if (!result.ok) throw new Error(result.reason);
  result.scene.updateMatrixWorld(true);
  const boxes: number[][] = [];
  result.scene.traverse((o) => {
    if (!(o as Mesh).isMesh) return;
    const box = new Box3().setFromObject(o);
    const size = box.getSize(new Vector3());
    const centre = box.getCenter(new Vector3());
    boxes.push([size.x, size.y, size.z, centre.x, centre.z].map((v) => Math.round(v * 100) / 100));
  });
  expect(boxes).toContainEqual([1.2, 0.4, 0.6, 1.2, 1.5]);
  expect(result.report.excluded['loading-placeholder']).toBeUndefined();

  expect(captions).toContain('Mermer sehpa');
  expect(captions).not.toContain('Traverten sehpa');
  await act(async () => withName('Traverten sehpa'));
  await live.advance(4);
  expect(captions).toContain('Traverten sehpa');
});
