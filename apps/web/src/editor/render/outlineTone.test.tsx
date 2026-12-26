// @vitest-environment jsdom
import './liveScene.testkit'; // first: registers the mocks
import { afterEach, expect, it, vi } from 'vitest';
import { type Object3D } from 'three';
import { mountLiveScene, type LiveScene } from './liveScene.testkit';

// Not part of this test (and its file name clashes with humanReference.ts on a case-insensitive disk).
vi.mock('../three/HumanReference', () => ({ HumanReference: () => null }));

let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
});

/** The `dashed` flag of each outline pass of the selected sofa, underlay first. */
const passes = (scene: LiveScene['scene']) => {
  const found: boolean[] = [];
  scene.getObjectByName('placed-item-sofa-1')!.traverse((o: Object3D) => {
    if (o.type === 'LineSegments' && o.userData.renderReason === 'outline') found.push((o as unknown as { dashed: boolean }).dashed);
  });
  return found;
};

it('a selected item is dashed over an underlay; a refused run drag turns it into the one solid (red) line', async () => {
  live = await mountLiveScene({ selectedId: 'sofa-1' });
  expect(passes(live.scene)).toEqual([false, true]);
  await live.unmount();
  live = await mountLiveScene({ selectedId: 'sofa-1', store: { runDrag: { id: 'sofa-1', invalid: true } } });
  expect(passes(live.scene)).toEqual([false]);
});
