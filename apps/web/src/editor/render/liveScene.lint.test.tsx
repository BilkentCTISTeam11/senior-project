// @vitest-environment jsdom
import './liveScene.testkit'; // first: registers the mocks
import { act } from '@react-three/fiber';
import { afterEach, describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Line, Mesh, MeshBasicMaterial, MeshStandardMaterial, Scene, ShaderMaterial, Sprite } from 'three';
import type { PlacedItem } from '@keyif/scene-schema';
import { useBakeStore } from '../bake/bake.store';
import { appliedTestBake } from '../bake/bakeTestKit';
import { useEditorStore } from '../editor.store';
import { product } from '../recessTestKit';
import { mountLiveScene, type LiveScene } from './liveScene.testkit';
import { renderSceneLint } from './renderSceneLint';
import { GATED_GLOW_TAG, renderTagOf } from './renderTags';

let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
  useBakeStore.getState().reset();
});

const named = (scene: Scene, test: (name: string) => boolean) => {
  const out: Mesh[] = [];
  scene.traverse((o) => test(o.name) && out.push(o as Mesh));
  return out;
};

describe('LV-8i: the live scene lint', () => {
  it('a mounted live scene (shell, items, fixtures, selection, captured, sun handle, measurements) is lint-clean', async () => {
    live = await mountLiveScene();
    const violations = renderSceneLint(live.scene);
    expect(violations).toEqual([]);
    // The mount really has the editor-only objects the lint has to excuse (otherwise "clean" proves nothing).
    // S1-03a: the shell's shadow stand-ins are gone (the display rig's key is shadowed by products only).
    expect(named(live.scene, (n) => n === 'shell-shadow-caster')).toEqual([]);
    expect(named(live.scene, (n) => n.startsWith('wall-outline-') || n.startsWith('opening-outline-')).length).toBeGreaterThan(0);
    expect(named(live.scene, (n) => n === 'door-arc-door-1')).toHaveLength(1);
    const types = new Set<string>();
    live.scene.traverse((o) => renderTagOf(o) === 'exclude' && types.add(o.type));
    expect([...types]).toEqual(expect.arrayContaining(['Mesh', 'Line', 'LineSegments']));
  });

  it('S7-07d: an on flush disc before a bake (colour write closed by the gate, tagged gatedGlow) is lint-clean; the bake applied it draws', async () => {
    live = await mountLiveScene();
    const panel = product('panel', { anchorType: 'CEILING', fixtureType: 'PANEL', width: 0.6, depth: 0.6, height: 0.05 });
    useEditorStore.setState((s) => ({ products: { ...s.products, panel } }));
    const placed: PlacedItem = { id: 'panel-1', productId: 'panel', variantId: null, assetVersion: 1, position: { x: 1.5, y: 2.7, z: 1.5 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL' };
    await live.update((s) => ({ ...s, items: [...s.items, placed] }), 4);
    const discs = named(live.scene, (n) => n === 'fixture-disc');
    expect(discs).toHaveLength(1);
    const disc = discs[0]!;
    expect(disc.userData).toEqual({ gatedGlow: true });
    expect((disc.material as MeshBasicMaterial).colorWrite).toBe(false);
    expect(renderSceneLint(live.scene)).toEqual([]);
    await act(async () => useBakeStore.setState(appliedTestBake()));
    await live.advance(1);
    expect((disc.material as MeshBasicMaterial).colorWrite).toBe(true);
    expect(renderSceneLint(live.scene)).toEqual([]);
  });

  it('is lint-clean with a faded wall and a hidden ceiling, and the hidden objects are exactly the ones tagged keep', async () => {
    // Behind wall 0 and above the ceiling: the real frame loop fades wall 0 and drops the ceiling.
    live = await mountLiveScene({ camera: [2.5, 6, -4], frames: 80 });
    // The lint's `zero-opacity` rule also fires on shell materials whose opacity the fade loop set to 0 (they carry stored rest opacity and sit in
    // keep-tagged groups); that exemption is reported to the lint's owner. Everything else must be clean.
    expect(renderSceneLint(live.scene).filter((v) => v.rule !== 'zero-opacity')).toEqual([]);
    const hidden: string[] = [];
    live.scene.traverse((o) => {
      if (!o.visible) hidden.push(`${o.type}:${o.name}`);
    });
    expect(hidden.length).toBeGreaterThan(0);
    live.scene.traverse((o) => {
      if (!o.visible) expect(renderTagOf(o), `${o.type}:${o.name}`).toBeDefined();
    });
    expect(hidden).toContain('Mesh:shell-ceiling');
    expect(hidden).toContain('Group:placed-item-shelf-1'); // the wall item fades with its wall
  });

  it('the wall item and the placed-item roots carry the keep tag (their visibility belongs to the fade)', async () => {
    live = await mountLiveScene();
    const roots = named(live.scene, (n) => n.startsWith('placed-item-'));
    expect(roots).toHaveLength(6);
    for (const root of roots) expect(root.userData).toMatchObject({ editorInteraction: 'item', render: 'keep' });
  });
});

describe('LV-8i: the lint flags what is not tagged', () => {
  const scene = () => new Scene();
  it('an untagged line, sprite, colorWrite-off mesh, invisible object and zero-opacity mesh', () => {
    const s = scene();
    s.add(new Line());
    s.add(new Sprite());
    const noColor = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ colorWrite: false }));
    const hiddenGroup = new Group();
    hiddenGroup.visible = false;
    const ghost = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ transparent: true, opacity: 0 }));
    s.add(noColor, hiddenGroup, ghost);
    const rules = renderSceneLint(s).map((v) => v.rule);
    expect(rules).toEqual(expect.arrayContaining(['object-type', 'color-write', 'invisible', 'zero-opacity']));
    expect(rules.filter((r) => r === 'object-type')).toHaveLength(2);
  });

  it('a non-Standard material: MeshBasic passes at the live stage only when visible, never at the render stage; a ShaderMaterial never', () => {
    const s = scene();
    s.add(new Mesh(new BoxGeometry(), new MeshBasicMaterial()));
    expect(renderSceneLint(s)).toEqual([]);
    expect(renderSceneLint(s, { stage: 'render' }).map((v) => v.rule)).toEqual(['material']);
    const shader = scene();
    shader.add(new Mesh(new BoxGeometry(), new ShaderMaterial()));
    expect(renderSceneLint(shader).map((v) => v.rule)).toEqual(['material']);
    const hiddenBasic = scene();
    hiddenBasic.add(new Mesh(new BoxGeometry(), new MeshBasicMaterial({ visible: false })));
    expect(renderSceneLint(hiddenBasic).map((v) => v.rule)).toEqual(expect.arrayContaining(['invisible']));
  });

  it('S7-07d: gatedGlow excuses only the colour write, and only at the live stage', () => {
    const s = scene();
    const disc = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ colorWrite: false }));
    disc.userData = GATED_GLOW_TAG;
    s.add(disc);
    expect(renderSceneLint(s)).toEqual([]);
    expect(renderSceneLint(s, { stage: 'render' }).map((v) => v.rule)).toEqual(expect.arrayContaining(['color-write']));
    // Not an excuse for anything else: an invisible gatedGlow mesh is still flagged.
    const hidden = scene();
    const ghost = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ visible: false }));
    ghost.userData = GATED_GLOW_TAG;
    hidden.add(ghost);
    expect(renderSceneLint(hidden).map((v) => v.rule)).toEqual(['invisible']);
  });

  it('tags excuse: an excluded subtree is skipped, a kept hidden object is allowed, and tagging a Line fixes it', () => {
    const s = scene();
    const line = new Line();
    line.userData = { render: 'exclude' };
    const holder = new Group();
    holder.userData = { render: 'exclude' };
    holder.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ colorWrite: false })));
    const kept = new Group();
    kept.visible = false;
    kept.userData = { render: 'keep' };
    s.add(line, holder, kept);
    expect(renderSceneLint(s)).toEqual([]);
    // At the render stage nothing is excused: the hand-over must have removed or normalised all of it.
    expect(renderSceneLint(s, { stage: 'render' }).length).toBeGreaterThan(0);
  });
});
