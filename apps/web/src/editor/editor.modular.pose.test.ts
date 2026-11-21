import { beforeEach, describe, expect, it } from 'vitest';
import { compositionBounds, freeDistance, FREE_MAX_DISTANCE, MODULAR_WALL_CLEARANCE, rotateComposition } from '@keyif/scene-engine';
import { useEditorStore } from './editor.store';
import { groupMemberIds } from './modularEditing';
import { state } from './recessTestKit';
import { compOf, guestOn, issueCodes, loadGroup, rev, sceneItem, storedGroupWithOttoman } from './modularStore.fixtures';

/**
 * MOD-7 7b-3 (MOD-7 §3.4, MOD-3 §3.2 guard rows): the editor's ottoman. Dragging the free member `o1` moves only its pose
 * (transient steps, one undo entry, `cancelDrag` restores), kept inside the 6 × 6 m room and within 2 m of the sofa; an
 * overlap with a seat is the existing BLOCK. Every other path treats it as a member of its group.
 */
const CONFIGURE = 'editor.modular.configureGroup';
const SEATS = ['m0', 'm1', 'm2'];
const at = (id: string) => ({ x: sceneItem(id).position.x, z: sceneItem(id).position.z, r: sceneItem(id).rotationY });
const positions = () => state().scene!.items.map((i) => [i.id, i.position.x, i.position.z, i.rotationY] as const);
const seats = () => positions().filter(([id]) => SEATS.includes(id));
const poseOf = () => compOf()!.modules.find((m) => m.itemId === 'o1')!.pose!;
const drag = (x: number, z: number) => state().moveItem('o1', { x, y: 0, z });
const ottomanBox = () => compositionBounds(compOf()!, rev)!.members.get('o1')!;
/** The ottoman straight in front of the sofa, exactly 2 m from it (default 0.25 m gap + 1.75 m). */
const atBound = () => {
  const front = storedGroupWithOttoman().comp.modules.find((m) => m.itemId === 'o1')!.pose!;
  return storedGroupWithOttoman({ pose: { ...front, z: front.z + FREE_MAX_DISTANCE - 0.25 } });
};

beforeEach(() => loadGroup(storedGroupWithOttoman().scene));

describe('MOD-7 7b-3 ottoman drag (pose move)', () => {
  it('a drag commits transient pose steps, moves only the ottoman and makes ONE undo entry on the drop', () => {
    const start = positions();
    const comp = compOf()!;
    const o = at('o1');
    state().setDragging(true, 1);
    drag(o.x + 0.3, o.z + 0.1);
    drag(o.x + 0.5, o.z + 0.2);
    expect(state().past).toHaveLength(0);
    expect(at('o1').x).toBeCloseTo(o.x + 0.5, 3);
    expect(at('o1').z).toBeCloseTo(o.z + 0.2, 3);
    expect(seats()).toEqual(start.filter(([id]) => SEATS.includes(id)));
    expect(compOf()!.position).toEqual(comp.position);
    expect(compOf()!.rotationY).toBe(comp.rotationY);
    // The drop re-sends the item's own position (PlacedItemMesh): nothing more changes.
    drag(sceneItem('o1').position.x, sceneItem('o1').position.z);
    state().setDragging(false, 1);
    expect(state().past).toHaveLength(1);
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_LAYOUT_MISMATCH');
    state().undo();
    expect(positions()).toEqual(start);
  });

  it('cancelDrag restores the ottoman and adds no undo entry', () => {
    const start = positions();
    const o = at('o1');
    state().setDragging(true, 2);
    drag(o.x - 0.4, o.z + 0.3);
    expect(positions()).not.toEqual(start);
    state().cancelDrag();
    expect(positions()).toEqual(start);
    expect(state().past).toHaveLength(0);
  });

  it('a point past a wall stops the ottoman at the wall (inside the room), 5 mm off it (MOD-7 7a-5)', () => {
    const o = at('o1');
    drag(9, o.z);
    const box = ottomanBox();
    // MOD-7 7a-5: the wall clearance keeps an up to 1 cm larger product inside the room.
    expect(Math.max(...box.corners.map(([x]) => x))).toBeLessThanOrEqual(6 - MODULAR_WALL_CLEARANCE + 1e-9);
    expect(Math.max(...box.corners.map(([x]) => x))).toBeGreaterThan(6 - MODULAR_WALL_CLEARANCE - 0.003);
    expect(at('o1').z).toBeCloseTo(o.z, 3);
    expect(issueCodes().filter((c) => c.startsWith('BLOCK'))).toEqual([]);
  });

  it('a fast drag far beyond 2 m is projected: the ottoman ends at the 2 m bound (±1 cm), with no notice', () => {
    const o = at('o1');
    state().setDragging(true, 3);
    drag(o.x + 1, o.z + 2.5);
    state().setDragging(false, 3);
    const distance = freeDistance(compOf()!, rev, 'o1');
    expect(distance).toBeLessThanOrEqual(FREE_MAX_DISTANCE + 0.001);
    expect(distance).toBeGreaterThan(FREE_MAX_DISTANCE - 0.01);
    expect(state().placementNotice).toBeNull();
    expect(state().past).toHaveLength(1);
  });

  it('a drag refused on every step changes nothing and names the reason once, at the drop', () => {
    loadGroup(atBound().scene);
    const start = state().scene;
    const o = at('o1');
    state().setDragging(true, 5);
    drag(o.x, o.z + 0.5);
    drag(o.x, o.z + 1);
    expect(state().scene).toBe(start);
    expect(state().placementNotice).toBeNull();
    state().setDragging(false, 5);
    expect(state().scene).toBe(start);
    expect(state().past).toHaveLength(0);
    expect(state().placementNotice).toBe('configurator.reasons.too-far');
  });

  it('the notice reflects where the drag ends: refused step, then a passing one, then the drop: no notice', () => {
    loadGroup(atBound().scene);
    const o = at('o1');
    state().setDragging(true, 6);
    drag(o.x, o.z + 0.5);
    drag(o.x, o.z - 0.3);
    state().setDragging(false, 6);
    expect(state().placementNotice).toBeNull();
    expect(at('o1').z).toBeCloseTo(o.z - 0.3, 3);
    expect(state().past).toHaveLength(1);
  });

  it('an ottoman left beyond 2 m (seats removed next to it) can still be dragged closer, never farther', () => {
    const base = storedGroupWithOttoman();
    const front = base.comp.modules.find((m) => m.itemId === 'o1')!.pose!;
    const m0 = base.scene.items.find((i) => i.id === 'm0')!.position;
    const m2 = base.scene.items.find((i) => i.id === 'm2')!.position;
    loadGroup(storedGroupWithOttoman({ pose: { x: m2.x - m0.x, z: front.z + 1.7, rotationY: 0 } }).scene);
    expect(state().removeModuleFromComposition('m2').ok).toBe(true);
    expect(state().removeModuleFromComposition('m1').ok).toBe(true);
    const far = freeDistance(compOf()!, rev, 'o1');
    expect(far).toBeGreaterThan(FREE_MAX_DISTANCE);
    const o = at('o1');
    drag(o.x - 0.3, o.z);
    expect(at('o1').x).toBeCloseTo(o.x - 0.3, 3);
    expect(freeDistance(compOf()!, rev, 'o1')).toBeLessThan(far);
    const closer = freeDistance(compOf()!, rev, 'o1');
    drag(at('o1').x + 1, o.z + 0.5);
    expect(freeDistance(compOf()!, rev, 'o1')).toBeLessThanOrEqual(closer + 0.001);
  });

  it('a drag on a turned group lands the ottoman at the dragged world point (±2 mm)', () => {
    loadGroup(storedGroupWithOttoman({ rotationY: 0.5, at: { x: 2.6, z: 2.2 } }).scene);
    const o = at('o1');
    state().setDragging(true, 7);
    drag(o.x + 0.2, o.z + 0.15);
    state().setDragging(false, 7);
    expect(Math.abs(at('o1').x - (o.x + 0.2))).toBeLessThanOrEqual(0.002);
    expect(Math.abs(at('o1').z - (o.z + 0.15))).toBeLessThanOrEqual(0.002);
    expect(at('o1').r).toBeCloseTo(o.r, 9);
  });

  it('moveItem on the ottoman is a no-op in read-only and during an AI preview', () => {
    const start = state().scene;
    const o = at('o1');
    try {
      useEditorStore.setState({ readOnly: true });
      drag(o.x + 0.3, o.z);
      expect(state().scene).toBe(start);
      useEditorStore.setState({ readOnly: false, aiPhase: 'review' });
      drag(o.x + 0.3, o.z);
      expect(state().scene).toBe(start);
    } finally {
      useEditorStore.setState({ readOnly: false, aiPhase: 'idle' });
    }
    expect(state().past).toHaveLength(0);
  });

  it('an overlap with a seat is allowed and shows as the COMPOSITION_SELF_OVERLAP BLOCK', () => {
    drag(sceneItem('m1').position.x, sceneItem('m1').position.z + 0.2);
    expect(issueCodes()).toContain('BLOCK:COMPOSITION_SELF_OVERLAP');
    const block = state().validation!.issues.find((i) => i.code === 'COMPOSITION_SELF_OVERLAP')!;
    expect(block.itemIds).toContain('o1');
    // Back in front: the BLOCK is gone.
    state().undo();
    expect(issueCodes()).not.toContain('BLOCK:COMPOSITION_SELF_OVERLAP');
  });

  it('dragging a joined member still moves the whole group, the ottoman with an unchanged pose', () => {
    const pose = poseOf();
    const o = at('o1');
    const m = at('m1');
    state().moveItem('m1', { x: m.x + 0.5, y: 0, z: m.z + 0.25 });
    expect(at('o1').x).toBeCloseTo(o.x + 0.5, 6);
    expect(at('o1').z).toBeCloseTo(o.z + 0.25, 6);
    expect(poseOf()).toEqual(pose);
  });

  it('a guest on the ottoman rides with it during a pose drag', () => {
    const stored = storedGroupWithOttoman();
    const lamp = guestOn('g1', 'o1', stored.scene);
    loadGroup({ ...stored.scene, items: [...stored.scene.items, lamp] });
    const o = at('o1');
    state().setDragging(true, 4);
    drag(o.x - 0.3, o.z + 0.2);
    state().setDragging(false, 4);
    expect(sceneItem('g1').position.x).toBeCloseTo(lamp.position.x - 0.3, 3);
    expect(sceneItem('g1').position.z).toBeCloseTo(lamp.position.z + 0.2, 3);
  });

  it('a pose commit ends a rotation series: turning back keeps the dragged pose', () => {
    expect(state().rotateCompositionBy(15, 'c1').ok).toBe(true);
    const o = at('o1');
    drag(o.x + 0.3, o.z);
    const dragged = poseOf();
    const current = compOf()!;
    expect(state().rotateCompositionBy(-15, 'c1').ok).toBe(true);
    expect(poseOf()).toEqual(dragged);
    const expected = rotateComposition(current, rev, (-15 * Math.PI) / 180);
    expect(compOf()!.position.x).toBeCloseTo(expected.position.x, 6);
    expect(compOf()!.position.z).toBeCloseTo(expected.position.z, 6);
    expect(compOf()!.rotationY).toBeCloseTo(0, 9);
  });
});

describe('MOD-7 7b-3 guard rows for a selected ottoman (MOD-3 §3.2)', () => {
  it('tapping the ottoman selects its group (it is the primary) and the outline includes every member', () => {
    state().select('o1');
    expect(state().selectedId).toBe('o1');
    expect(state().selectedCompositionId).toBe('c1');
    expect([...groupMemberIds(state().scene, state().selectedCompositionId)].sort()).toEqual(['m0', 'm1', 'm2', 'o1']);
  });

  it('arrow-key nudge and R / rotate act on the whole group', () => {
    state().select('o1');
    const before = positions();
    expect(state().nudgeComposition(0.05, 0).ok).toBe(true);
    for (const [id, x] of before) expect(sceneItem(id).position.x).toBeCloseTo(x + 0.05, 6);
    state().rotateItem('o1', Math.PI / 12);
    expect(compOf()!.rotationY).toBeCloseTo(Math.PI / 12, 6);
    expect(sceneItem('m0').rotationY).toBeCloseTo(Math.PI / 12, 6);
    expect(state().past).toHaveLength(2);
  });

  it('height, product swap and duplicate are refused with "Grubu yapılandır"', () => {
    const refused = (act: () => unknown) => {
      useEditorStore.setState({ placementNotice: null });
      const scene = state().scene;
      act();
      expect(state().scene).toBe(scene);
      expect(state().placementNotice).toBe(CONFIGURE);
    };
    refused(() => state().setItemHeight('o1', 1));
    refused(() => state().startReplace('o1'));
    refused(() => expect(state().duplicateItem('o1')).toEqual({ ok: false, reason: 'GROUP_MEMBER' }));
  });

  it('Kaldır (Modülü çıkar) removes only the ottoman; the seats stay where they are', () => {
    const before = seats();
    state().select('o1');
    state().removeItem('o1');
    expect(state().scene!.items.some((i) => i.id === 'o1')).toBe(false);
    expect(compOf()!.modules.map((m) => m.itemId)).toEqual(SEATS);
    expect(seats()).toEqual(before);
    expect(state().selectedCompositionId).toBe('c1');
  });

  it('Kanepeyi sil deletes the seats and the ottoman', () => {
    expect(state().removeComposition('c1').ok).toBe(true);
    expect(state().scene!.items.filter((i) => [...SEATS, 'o1'].includes(i.id))).toEqual([]);
    expect(state().scene!.compositions ?? []).toEqual([]);
  });

  it('Dağıt turns the ottoman into a loose item like the others, where it stands', () => {
    const o = at('o1');
    expect(state().ungroupComposition('c1').ok).toBe(true);
    expect(sceneItem('o1').compositionId).toBeUndefined();
    expect(at('o1')).toEqual(o);
    const m0 = at('m0');
    state().moveItem('o1', { x: o.x + 0.2, y: 0, z: o.z });
    expect(sceneItem('o1').position.x).toBeCloseTo(o.x + 0.2, 6);
    expect(at('m0')).toEqual(m0);
  });

  it('the last seat cannot go while the ottoman remains: the configurator wording', () => {
    expect(state().removeModuleFromComposition('m0').ok).toBe(true);
    expect(state().removeModuleFromComposition('m2').ok).toBe(true);
    const scene = state().scene;
    expect(state().removeModuleFromComposition('m1')).toMatchObject({ ok: false, reason: 'last-module' });
    expect(state().scene).toBe(scene);
    expect(state().placementNotice).toBe('configurator.reasons.last-module-free');
  });
});
