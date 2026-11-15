// @vitest-environment jsdom
import './liveScene.testkit'; // first: registers the mocks
import { afterEach, describe, expect, it } from 'vitest';
import { type Group, MeshStandardMaterial, type Material, type Mesh, type Object3D, type Scene } from 'three';
import { applyItemFade } from '../three/shellFade';
import { applyEditorMaterial } from '../three/editorMaterial';
import { mountLiveScene, type LiveScene } from './liveScene.testkit';
import { CAPTURED_GROUP_PREFIX, renderExclude, renderKeep, renderTag } from './renderTags';

/**
 * LV-8i: tagging presence at each source. REAL mounts (the live-scene test kit: R3F tree, stubbed renderer, real fade loop): RoomShell,
 * PlacedItemMesh and its helpers, CapturedObjectsMesh, SunHandle, measurements. drei Line / Edges / Html are forwarded stand-ins there.
 * Sources that need a state (draft opening, skylight, ceiling zone, finish change, held-edge hint, area-edit handle) are in `tagging.elements.test.tsx`.
 * Not covered by any test: CeilingHolePreview (needs a recess-guest drag), DropReadout (needs an active drop drag), the configured-module pick
 * box (ConfiguredItemMesh), AreaEditHandles3D's root group and drag preview (flag-gated); each is a one-line tag.
 */
let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
});

const all = (scene: Scene, test: (o: Object3D) => boolean): Object3D[] => {
  const out: Object3D[] = [];
  scene.traverse((o) => test(o) && out.push(o));
  return out;
};
const reason = (scene: Scene, why: string) => all(scene, (o) => o.userData.render === 'exclude' && o.userData.renderReason === why);
const materialOf = (mesh: Object3D) => (mesh as Mesh).material as Material & { userData: Record<string, unknown> };

describe('LV-8i: the tag helpers', () => {
  it('hand out frozen shared props for the shell and a fresh mutable object for a merge', () => {
    expect(renderExclude('pick-box').userData).toBe(renderExclude('pick-box').userData);
    expect(Object.isFrozen(renderExclude('line').userData)).toBe(true);
    expect(renderKeep().userData).toEqual({ render: 'keep' });
    const merged = renderTag('exclude', { fittedOpening: 'o', leaf: true }, 'shadow-caster');
    expect(merged).toEqual({ fittedOpening: 'o', leaf: true, render: 'exclude', renderReason: 'shadow-caster' });
    expect(Object.isFrozen(merged)).toBe(false);
  });
});

describe('LV-8i: tags on a mounted live scene (desktop)', () => {
  it('every shell shadow stand-in is excluded', async () => {
    live = await mountLiveScene();
    const casters = all(live.scene, (o) => o.name === 'shell-shadow-caster');
    expect(casters.length).toBeGreaterThan(10);
    for (const caster of casters) expect(caster.userData).toMatchObject({ render: 'exclude', renderReason: 'shadow-caster' });
  });

  it('the door arc, the opening / wall outlines, the selection ring and the item outline are excluded', async () => {
    live = await mountLiveScene();
    expect(all(live.scene, (o) => o.name === 'door-arc-door-1')[0]!.userData).toMatchObject({ render: 'exclude', renderReason: 'door-arc' });
    expect(all(live.scene, (o) => o.name === 'opening-outline-door-1')[0]!.userData.render).toBe('exclude');
    expect(all(live.scene, (o) => o.name === 'wall-outline-2')[0]!.userData.render).toBe('exclude');
    expect(reason(live.scene, 'selection').length).toBeGreaterThan(0);
    // ItemOutline: the invisible box mesh and its edge lines.
    const outlines = reason(live.scene, 'outline');
    expect(outlines.some((o) => o.type === 'Mesh')).toBe(true);
    expect(outlines.some((o) => o.type === 'LineSegments')).toBe(true);
  });

  it('measurements: dimension lines, labels and spacing lines are excluded', async () => {
    live = await mountLiveScene();
    expect(reason(live.scene, 'line').filter((o) => o.type === 'Line').length).toBeGreaterThanOrEqual(3);
    expect(reason(live.scene, 'label').length).toBeGreaterThan(0);
    expect(reason(live.scene, 'spacing').length).toBe(1);
  });

  it('the sun handle is excluded and keeps its handle tag', async () => {
    live = await mountLiveScene();
    const sun = reason(live.scene, 'sun-handle');
    expect(sun).toHaveLength(1);
    expect(sun[0]!.userData.editorInteraction).toBe('handle');
  });

  it('captured objects: the wrapper is named, the pick box and its Edges and the placeholder box are excluded', async () => {
    live = await mountLiveScene();
    expect(all(live.scene, (o) => o.name === `${CAPTURED_GROUP_PREFIX}cap-1`)).toHaveLength(1);
    expect(all(live.scene, (o) => o.name === 'captured-object-cap-1')[0]!.userData).toMatchObject({ render: 'exclude', renderReason: 'pick-box' });
    expect(reason(live.scene, 'selection').some((o) => o.type === 'LineSegments')).toBe(true);
    expect(reason(live.scene, 'proxy-box').length).toBeGreaterThan(0);
  });

  it('placed items: the root is keep and merges its interaction tag; the model group is keep; a loading/placeholder box says so', async () => {
    live = await mountLiveScene();
    const roots = all(live.scene, (o) => o.name.startsWith('placed-item-'));
    expect(roots).toHaveLength(6);
    for (const root of roots) expect(root.userData).toEqual({ editorInteraction: 'item', render: 'keep' });
    const models = all(live.scene, (o) => o.name === 'item-model');
    expect(models).toHaveLength(6);
    for (const model of models) expect(model.userData.render).toBe('keep');
    const placeholders = all(live.scene, (o) => o.userData.renderPlaceholder !== undefined);
    expect(placeholders).toHaveLength(1);
    expect(placeholders[0]!.userData.renderPlaceholder).toBe('placeholder');
  });

  it('review N5: the placeholder box keeps what the item fade stored in its userData (itemRaycast) across a re-render', async () => {
    live = await mountLiveScene();
    const box = all(live.scene, (o) => o.userData.renderPlaceholder !== undefined)[0]!;
    const rootGroup = all(live.scene, (o) => o.name.startsWith('placed-item-') && o.getObjectById(box.id) !== undefined)[0] as Group;
    applyItemFade(rootGroup, 0.1);
    expect(typeof box.userData.itemRaycast).toBe('function');
    await live.update((scene) => ({ ...scene }), 3);
    expect(typeof box.userData.itemRaycast).toBe('function');
    expect(box.userData.renderPlaceholder).toBe('placeholder');
  });

  it('the shell frame loop objects are keep: wall and corner groups, ceiling meshes; the ceiling materials carry their rest opacity', async () => {
    live = await mountLiveScene();
    const ceiling = all(live.scene, (o) => o.name === 'shell-ceiling')[0]!;
    expect(ceiling.userData.render).toBe('keep');
    expect(materialOf(ceiling).userData.renderRest).toEqual({ opacity: 1 });
    expect(all(live.scene, (o) => o.name === 'shell-ceiling-edge')[0]!.userData.render).toBe('keep');
    const keptGroups = all(live.scene, (o) => o.type === 'Group' && o.userData.render === 'keep' && !o.name.startsWith('placed-item') && o.name !== 'item-model');
    // 4 wall groups + 4 corner groups.
    expect(keptGroups).toHaveLength(8);
    // The floor mesh is tagged from its ref (an existing test finds it by "no userData prop").
    const floors = all(live.scene, (o) => o.type === 'Mesh' && o.userData.render === 'keep' && o.parent?.parent === live!.scene);
    expect(floors.length).toBeGreaterThanOrEqual(1);
  });

  it('a metal GLB material keeps its catalogue metalness in userData.renderOriginal', async () => {
    live = await mountLiveScene();
    const lamp = all(live.scene, (o) => o.name === 'placed-item-lamp-1')[0]!;
    const originals: unknown[] = [];
    lamp.traverse((o) => {
      const m = (o as Mesh).isMesh ? materialOf(o) : undefined;
      if (m?.userData.renderOriginal) originals.push(m.userData.renderOriginal);
    });
    expect(originals).toEqual([{ metalness: 0.9, envMapIntensity: 1 }]);
  });
});

describe('LV-8i: tags on a mounted live scene (touch)', () => {
  it('the touch hit boxes are excluded pick boxes', async () => {
    live = await mountLiveScene({ touch: true });
    const boxes = all(live.scene, (o) => o.name === 'touch-hit-box');
    expect(boxes).toHaveLength(6);
    for (const box of boxes) expect(box.userData).toMatchObject({ render: 'exclude', renderReason: 'pick-box' });
  });
});

describe('LV-8i: the selected pendant: height handle, touch proxy, floor marker', () => {
  it('are excluded handles / helpers (the handle keeps its interaction tag)', async () => {
    live = await mountLiveScene({ touch: true, selectedId: 'pendant-1', store: { dragging: true } });
    const handle = all(live.scene, (o) => o.userData.heightHandle === 'pendant-1');
    expect(handle).toHaveLength(1);
    expect(handle[0]!.userData).toMatchObject({ editorInteraction: 'handle', dropHandle: true, render: 'exclude', renderReason: 'handle' });
    expect(all(live.scene, (o) => o.userData.touchProxy === true)[0]!.userData).toMatchObject({ render: 'exclude', renderReason: 'handle' });
    expect(reason(live.scene, 'helper').length).toBeGreaterThan(0);
  });
});

describe('LV-8i: editorMaterial stores the originals once', () => {
  it('before the first mutation, never overwritten', () => {
    const material = new MeshStandardMaterial({ metalness: 0.9, envMapIntensity: 1 });
    applyEditorMaterial(material, null); // no environment: metalness falls back to 0
    expect(material.metalness).toBe(0);
    expect(material.userData.renderOriginal).toEqual({ metalness: 0.9, envMapIntensity: 1 });
    applyEditorMaterial(material, null);
    expect(material.userData.renderOriginal).toEqual({ metalness: 0.9, envMapIntensity: 1 });
    const plain = new MeshStandardMaterial({ metalness: 0 });
    applyEditorMaterial(plain, null);
    expect(plain.userData.renderOriginal).toBeUndefined();
  });
});
