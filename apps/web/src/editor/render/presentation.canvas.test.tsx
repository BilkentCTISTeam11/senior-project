// @vitest-environment jsdom
import './liveScene.testkit'; // first: registers the mocks
import { act } from '@react-three/fiber';
import { afterEach, describe, expect, it } from 'vitest';
import type { Material, Mesh, Object3D } from 'three';
import { useBakeStore } from '../bake/bake.store';
import { useEditorStore } from '../editor.store';
import { mountLiveScene, type LiveScene } from './liveScene.testkit';
import { CAPTURED_GROUP_PREFIX, PLACED_ITEM_PREFIX, type RenderExcludeReason } from './renderTags';

/**
 * S1-02 §3 / §5 (canvas): with presentation mode on, no visible object tagged `renderExclude` (`renderTags.ts`) is left in the live
 * scene except the selection outline and the size label its switches allow. A REAL mount (the LV-8i live-scene kit: RoomShell, placed
 * items with a selected pendant (height handle), a hovered sofa, a selected door, a hovered wall, a selected captured object, the sun
 * handle, room measurements and spacing lines), with every editor overlay switched on that the kit can reach.
 *
 * "Visible" = every ancestor visible, and a material that draws colour (visible, colorWrite, opacity > 0), or a drei `Html` label
 * (the kit's stand-in is a Group tagged `label`; in the app it is a DOM node). Each reason has a policy, so a new reason fails to
 * compile here until it is decided:
 * - `colourless`: functional, never draws colour (pick boxes take the ray); asserted to stay so.
 * - `content`: part of the picture although the render rebuilds it on its own (the skylight's sky, a finish's fade-out on undo).
 * - `switch`: allowed only as the selection outline (P4 "Seçim çerçevesi") of the selected item / scanned object / shell element, or
 *   as the selected item's W/D/H label (P4 "Ölçü etiketi", its lines are `line` under the `label` group), each with its switch on.
 * - `chrome`: never.
 * A drawn object whose only tags are colourless ones is content inside a hit box (the draft door / window's frame inside its pick
 * box: the wall has its hole, so the draft stays in the frame; only its "placing" outline goes).
 * Not mounted by the kit (see its header): KitchenGhost, KitchenTargetChips, area-edit handles (gated in `Viewport.tsx`), the
 * placement hint line and the ceiling hole preview (need a drag; one-line gates in their components).
 */
const POLICY: Record<RenderExcludeReason, 'colourless' | 'content' | 'switch' | 'chrome'> = {
  'pick-box': 'colourless',
  'sky-card': 'content',
  leaving: 'content',
  // S1-03b: a switched-on lamp's glow is part of the picture (the render lights the lamp itself).
  'glow-halo': 'content',
  outline: 'switch',
  selection: 'switch',
  label: 'switch',
  line: 'switch',
  'door-arc': 'chrome',
  'hole-preview': 'chrome',
  'proxy-box': 'chrome',
  handle: 'chrome',
  'sun-handle': 'chrome',
  spacing: 'chrome',
  helper: 'chrome',
};

let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
  useEditorStore.setState({ presenting: false, presentationOptions: { outline: true, sizeLabel: true } });
  useBakeStore.getState().reset();
});

const chain = (o: Object3D): Object3D[] => {
  const out: Object3D[] = [];
  for (let c: Object3D | null = o; c; c = c.parent) out.push(c);
  return out;
};
const shown = (o: Object3D) => chain(o).every((c) => c.visible);
const reasonOf = (o: Object3D) => (o.userData.render === 'exclude' ? (o.userData.renderReason as RenderExcludeReason) : undefined);
const drawsColour = (o: Object3D) => {
  const material = (o as Mesh).material as Material | Material[] | undefined;
  if (!material) return false;
  return (Array.isArray(material) ? material : [material]).some((m) => m.visible && m.colorWrite && m.opacity > 0);
};
const htmlLabel = (o: Object3D) => o.type === 'Group' && reasonOf(o) === 'label';

interface Finding {
  object: Object3D;
  reasons: RenderExcludeReason[];
  allowed: 'outline' | 'sizeLabel' | null;
}

/** Every visible object inside an excluded subtree, with the switch that allows it (or null). */
function findings(scene: Object3D): Finding[] {
  const s = useEditorStore.getState();
  const out: Finding[] = [];
  scene.traverse((o) => {
    if (!shown(o) || !(drawsColour(o) || htmlLabel(o))) return;
    const ancestors = chain(o);
    const reasons = ancestors.map(reasonOf).filter((r): r is RenderExcludeReason => r !== undefined);
    if (reasons.length === 0) return;
    const named = (prefix: string) => ancestors.find((c) => c.name.startsWith(prefix))?.name.slice(prefix.length);
    const item = named(PLACED_ITEM_PREFIX);
    const captured = named(CAPTURED_GROUP_PREFIX);
    const openingOutline = named('opening-outline-');
    // A drawn child of a colourless parent (the captured selection edges sit in the pick box) is judged by its own tags.
    const tags = reasons.filter((r) => POLICY[r] !== 'colourless');
    if (tags.length === 0) return;
    const onlySwitch = tags.length > 0 && tags.every((r) => POLICY[r] === 'switch');
    let allowed: Finding['allowed'] = null;
    if (onlySwitch && item !== undefined && item === s.selectedId) {
      if (tags.includes('label')) allowed = 'sizeLabel';
      else if (tags.every((r) => r === 'outline')) allowed = 'outline';
    } else if (onlySwitch && captured !== undefined && captured === s.selectedCapturedId && tags.every((r) => r === 'selection')) {
      allowed = 'outline';
    } else if (onlySwitch && openingOutline !== undefined && s.selectedShell?.kind === 'opening' && s.selectedShell.id === openingOutline) {
      allowed = 'outline';
    }
    out.push({ object: o, reasons, allowed });
  });
  return out;
}

const describeFinding = (f: Finding) => `${f.reasons.join('<')} ${f.object.type} ${f.object.name}`.trim();

/** Findings presentation mode must not show: chrome, content-free colourless tags drawing colour, and switch tags outside their place. */
function violations(scene: Object3D): string[] {
  const { presentationOptions } = useEditorStore.getState();
  return findings(scene)
    .filter((f) => !f.reasons.some((r) => POLICY[r] === 'content'))
    .filter((f) => f.allowed === null || !presentationOptions[f.allowed])
    .map(describeFinding);
}

const mount = (presentationOptions: { outline: boolean; sizeLabel: boolean }, presenting = true, draftOpeningId?: string) =>
  mountLiveScene({
    selectedId: 'pendant-1',
    ...(draftOpeningId ? { draftOpeningId } : {}),
    store: {
      presenting,
      presentationOptions,
      // The size label must not depend on the persisted preference (P4): "Ürün boyutları" is off here.
      measurements: { room: true, dimensions: false, spacing: true },
    },
  });

describe('S1-02: presentation mode in the live scene', () => {
  it('control: outside the mode the sweep finds the editor overlays (the check is not vacuous)', async () => {
    live = await mount({ outline: true, sizeLabel: true }, false);
    await act(async () => useEditorStore.setState({ measurements: { room: true, dimensions: true, spacing: true } }));
    await live.advance(2);
    const found = violations(live.scene).join('\n');
    for (const expected of ['sun-handle', 'spacing', 'door-arc', 'handle', 'proxy-box', 'wall-outline-2']) expect(found).toContain(expected);
  });

  it('with both switches on, only the selection outlines and the selected item\'s W/D/H label remain', async () => {
    live = await mount({ outline: true, sizeLabel: true });
    expect(violations(live.scene)).toEqual([]);
    const kept = findings(live.scene).filter((f) => f.allowed !== null);
    // The pendant's outline edges and its W/D/H label (three lines with ticks, three labels) are there, the hovered sofa has none.
    expect(kept.some((f) => f.allowed === 'outline' && f.object.type === 'LineSegments')).toBe(true);
    expect(kept.filter((f) => f.allowed === 'sizeLabel' && htmlLabel(f.object) && f.object.parent?.type === 'Group').length).toBeGreaterThanOrEqual(3);
    expect(kept.some((f) => f.allowed === 'sizeLabel' && f.object.type === 'Line')).toBe(true);
    const sofa = live.scene.getObjectByName(`${PLACED_ITEM_PREFIX}sofa-1`)!;
    expect(findings(sofa).length).toBe(0);
  });

  it('with both switches off, no editor-only object is visible at all', async () => {
    live = await mount({ outline: false, sizeLabel: false });
    expect(violations(live.scene)).toEqual([]);
    expect(findings(live.scene).filter((f) => !f.reasons.some((r) => POLICY[r] === 'content'))).toEqual([]);
  });

  it('the switches act live, without leaving the mode', async () => {
    live = await mount({ outline: true, sizeLabel: true });
    await act(async () => useEditorStore.setState({ presentationOptions: { outline: true, sizeLabel: false } }));
    await live.advance(2);
    expect(findings(live.scene).some((f) => f.allowed === 'sizeLabel')).toBe(false);
    expect(findings(live.scene).some((f) => f.allowed === 'outline')).toBe(true);
    expect(violations(live.scene)).toEqual([]);
  });

  it('colourless tags never draw colour (so leaving them in the scene changes no pixel)', async () => {
    live = await mount({ outline: true, sizeLabel: true });
    const colourless: Object3D[] = [];
    live.scene.traverse((o) => {
      const reason = reasonOf(o);
      if (reason && POLICY[reason] === 'colourless') colourless.push(o);
    });
    // S1-03a: the shell's shadow stand-ins (most of the colourless objects before) are gone; the pick boxes remain.
    expect(colourless.length).toBeGreaterThan(0);
    for (const o of colourless) expect(drawsColour(o), o.name).toBe(false);
  });

  it('S1-03b: the switched-on fixtures\' glow halos stay in the picture (content), one instanced draw for every lamp', async () => {
    live = await mount({ outline: false, sizeLabel: false });
    const halos = findings(live.scene).filter((f) => f.reasons.includes('glow-halo'));
    expect(halos).toHaveLength(1);
    const mesh = halos[0]!.object as Mesh & { isInstancedMesh?: boolean; count: number };
    expect(mesh.isInstancedMesh).toBe(true);
    // S7-07d: lighting is shown only in the bake: before one is applied the halos draw nothing.
    expect(mesh.count).toBe(0);
    // The bake applied: the kit's three lamps are on (spot, floor lamp, pendant): one quad each.
    await act(async () => useBakeStore.setState({ lightmapApplied: true }));
    await live.advance(2);
    expect(mesh.count).toBe(3);
    expect(violations(live.scene)).toEqual([]);
  });

  it('S1-03c: at night the window\'s night sky card stays in the picture (content, `sky-card`)', async () => {
    live = await mount({ outline: false, sizeLabel: false });
    expect(findings(live.scene).filter((f) => f.object.name === 'window-night-sky')).toEqual([]);
    await live.update((s) => ({ ...s, lighting: { ...s.lighting, exterior: { azimuth: 180, elevation: 30, intensity: 0.1, mode: 'MOON' } } }), 4);
    const cards = findings(live.scene).filter((f) => f.object.name === 'window-night-sky');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.reasons).toEqual(['sky-card']);
    expect(violations(live.scene)).toEqual([]);
  });

  it('a draft door / window left from the openings sheet keeps its frame but not its "placing" outline', async () => {
    const draftOutlines = (scene: Object3D) => findings(scene).filter((f) => f.reasons.includes('pick-box') && f.reasons.includes('outline'));
    live = await mount({ outline: true, sizeLabel: true }, false, 'window-1');
    expect(draftOutlines(live.scene).length).toBeGreaterThan(0);
    await live.unmount();
    live = await mount({ outline: true, sizeLabel: true }, true, 'window-1');
    expect(draftOutlines(live.scene)).toEqual([]);
    expect(violations(live.scene)).toEqual([]);
  });
});
