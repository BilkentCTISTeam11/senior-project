import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { AI_LOCK_EXEMPT, installInspectReconciler, useEditorStore, type PendingCameraPose } from './editor.store';
import { state } from './recessTestKit';
import { chair, loadGroup, storedGroup } from './modularStore.fixtures';

/**
 * INS-00 INS-2 (store): the inspect state, its enter/exit actions and the single reconciler of section 3.4. One loose
 * chair (`c0`), one loose lamp (`c1`) and the stored three-module group `c1`-composition (members m0..m2).
 */
const loose = (id: string, x: number): PlacedItem => ({
  id, productId: 'chair', variantId: null, assetVersion: 1, position: { x, y: 0, z: 4 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
});
const RETURN: PendingCameraPose = { position: [4, 3, 5], target: [1, 0.5, 1], fov: 50 };

function load(): void {
  const stored = storedGroup();
  loadGroup({ ...stored.scene, items: [...stored.scene.items, loose('c0', 1), loose('c1', 2.5)] });
  state().select('c0');
}
const enter = (id = 'c0') => state().enterInspect(id);
const inspecting = () => state().inspect !== null;
/** A change the reconciler must react to, applied the way the app applies it (a plain store write). */
const write = (patch: Partial<ReturnType<typeof state>>) => useEditorStore.setState(patch);

beforeEach(() => {
  load();
});

describe('enterInspect', () => {
  it('starts on the selected item, switches to ORBIT and remembers the mode it left', () => {
    write({ cameraMode: 'DOLLHOUSE' });
    expect(enter()).toBe(true);
    expect(state().inspect).toEqual({ itemId: 'c0', kind: 'item', compositionId: null, returnPose: null, returnMode: 'DOLLHOUSE', switched: false, retargetedFrom: null });
    expect(state().cameraMode).toBe('ORBIT');
  });

  it('is switched at once when the mode already was ORBIT', () => {
    enter();
    expect(state().inspect).toMatchObject({ returnMode: 'ORBIT', switched: true });
  });

  it('takes a whole composition for a modular member', () => {
    state().select('m1');
    expect(enter('m1')).toBe(true);
    expect(state().inspect).toMatchObject({ itemId: 'm1', kind: 'composition', compositionId: 'c1' });
  });

  it.each(['TOP_DOWN', 'WALKTHROUGH', 'FLOOR_PLAN'] as const)('is refused in %s', (cameraMode) => {
    write({ cameraMode });
    expect(enter()).toBe(false);
    expect(inspecting()).toBe(false);
    expect(state().cameraMode).toBe(cameraMode);
  });

  it.each(['ORBIT', 'DOLLHOUSE', 'TOP_3D', 'ELEVATION'] as const)('is allowed from %s', (cameraMode) => {
    write({ cameraMode });
    expect(enter()).toBe(true);
  });

  it('is refused for a viewer', () => {
    write({ readOnly: true });
    expect(enter()).toBe(false);
    expect(inspecting()).toBe(false);
  });

  it('is refused while aiPhase is not idle', () => {
    write({ aiPhase: 'pending' });
    expect(enter()).toBe(false);
    write({ aiPhase: 'review' });
    expect(enter()).toBe(false);
  });

  it('is refused for an unselected or missing item, a modular sheet, other sheets and the picks', () => {
    expect(enter('c1')).toBe(false);
    expect(enter('nope')).toBe(false);
    write({ sheet: 'lighting' });
    expect(enter()).toBe(false);
    write({ sheet: null, wallPick: true });
    expect(enter()).toBe(false);
    write({ wallPick: false, modularSheet: { mode: 'new', systemSlug: 'bagley' } });
    expect(enter()).toBe(false);
  });

  it('accepts the variant sheet, and the catalogue only as the replace of that item', () => {
    write({ sheet: 'variant' });
    expect(enter()).toBe(true);
    state().exitInspect();
    write({ sheet: 'catalog', replaceTarget: null });
    expect(enter()).toBe(false);
    write({ sheet: 'catalog', replaceTarget: { kind: 'item', id: 'c1' } });
    expect(enter()).toBe(false);
    write({ sheet: 'catalog', replaceTarget: { kind: 'item', id: 'c0' } });
    expect(enter()).toBe(true);
  });
});

describe('exitInspect', () => {
  it('clears inspect and restores the saved mode and pose for another mode', () => {
    write({ cameraMode: 'TOP_3D' });
    enter();
    state().setInspectReturnPose(RETURN);
    state().exitInspect();
    expect(state().inspect).toBeNull();
    expect(state().cameraMode).toBe('TOP_3D');
    expect(state().pendingCameraPose).toEqual(RETURN);
  });

  it('leaves the pose to the rig when the mode was ORBIT already (no pending pose)', () => {
    enter();
    state().setInspectReturnPose(RETURN);
    state().exitInspect();
    expect(state().inspect).toBeNull();
    expect(state().cameraMode).toBe('ORBIT');
    expect(state().pendingCameraPose).toBeNull();
  });

  it('without a return pose (before INS-3) just restores the mode', () => {
    write({ cameraMode: 'DOLLHOUSE' });
    enter();
    state().exitInspect();
    expect(state().cameraMode).toBe('DOLLHOUSE');
    expect(state().pendingCameraPose).toBeNull();
  });

  it('is wrapped by the editing guard (a no-op for a read-only editor), so the AI exit goes through the reconciler (R4)', () => {
    enter();
    useEditorStore.setState({ readOnly: true });
    state().exitInspect();
    expect(inspecting()).toBe(true);
    useEditorStore.setState({ readOnly: false });
    state().setAiPhase('pending');
    expect(inspecting()).toBe(false);
  });
});

describe('the reconciler clears inspect on every trigger of 3.4', () => {
  beforeEach(() => {
    enter();
  });

  it('item removed: delete', () => {
    state().removeItem('c0');
    expect(inspecting()).toBe(false);
  });

  it('item removed: undo of its placement and redo', () => {
    // Place a new chair, inspect it, undo the placement (it is gone), redo (it is back, inspect stays gone).
    state().exitInspect();
    const added = state().addItem(chair, { x: 4.5, z: 1 });
    expect(added.ok).toBe(true);
    const id = (added as { ok: true; value: string }).value;
    state().select(id);
    expect(enter(id)).toBe(true);
    state().undo();
    expect(inspecting()).toBe(false);
    expect(enter(id)).toBe(false);
    state().redo();
    expect(inspecting()).toBe(false);
  });

  it('item removed: a redo that removes it', () => {
    state().removeItem('c1');
    state().undo();
    state().select('c1');
    expect(enter('c1')).toBe(true);
    state().redo();
    expect(inspecting()).toBe(false);
  });

  it('design or room switch', () => {
    const stored = storedGroup();
    state().load({
      designId: 'd2', roomId: 'r2', name: 'D2', version: 1, room: state().room!, scene: { ...stored.scene, items: [loose('x', 1)] }, products: Object.values(state().products),
    } as never);
    expect(inspecting()).toBe(false);
  });

  it('selection change and duplicate (the selection moves to the copy)', () => {
    state().select('c1');
    expect(inspecting()).toBe(false);
    state().select('c0');
    expect(enter()).toBe(true);
    const copy = state().duplicateItem('c0');
    expect(copy.ok).toBe(true);
    expect(inspecting()).toBe(false);
  });

  it('deselect', () => {
    state().select(null);
    expect(inspecting()).toBe(false);
  });

  it('walkthrough', () => {
    state().enterWalkthrough();
    expect(inspecting()).toBe(false);
    // The walkthrough the user chose wins: no mode restore over it.
    expect(state().cameraMode).toBe('WALKTHROUGH');
  });

  it('a sheet outside the allow-list', () => {
    state().openSheet('lighting');
    expect(inspecting()).toBe(false);
  });

  it('the catalogue for a different replaceTarget, but not for a replace of the inspected item', () => {
    state().startReplace('c1');
    expect(inspecting()).toBe(false);
    state().openSheet(null);
    state().select('c0');
    expect(enter()).toBe(true);
    state().startReplace('c0');
    expect(inspecting()).toBe(true);
    state().openSheet('lighting');
    expect(inspecting()).toBe(false);
  });

  it('allow-listed sheets do not exit: none and variant', () => {
    state().openSheet('variant');
    expect(inspecting()).toBe(true);
    state().openSheet(null);
    expect(inspecting()).toBe(true);
  });

  it('aiPhase change clears even though the editing guard blocks editing actions', () => {
    state().setAiPhase('pending');
    expect(inspecting()).toBe(false);
  });

  it('a wall pick and a surface pick', () => {
    write({ wallPick: true });
    expect(inspecting()).toBe(false);
    enter();
    expect(inspecting()).toBe(false); // refused while the pick runs
    write({ wallPick: false });
    expect(enter()).toBe(true);
    write({ surfacePick: { guest: loose('g', 1) } as never });
    expect(inspecting()).toBe(false);
  });

  it('a user mode change clears at once, whether or not the rig has marked the switch landed, and the new mode wins', () => {
    for (const landed of [true, false]) {
      state().exitInspect();
      write({ cameraMode: 'DOLLHOUSE' });
      enter();
      state().setInspectReturnPose(RETURN);
      if (landed) state().markInspectSwitched();
      expect(state().inspect!.switched).toBe(landed);
      state().setCameraMode('TOP_3D');
      expect(inspecting()).toBe(false);
      expect(state().cameraMode).toBe('TOP_3D');
      expect(state().pendingCameraPose).toBeNull();
    }
  });

  it('the inspect-owned switch to ORBIT does not exit (the store holds ORBIT from enter on); `switched` is only the rig signal', () => {
    state().exitInspect();
    write({ cameraMode: 'ELEVATION' });
    enter();
    expect(state().cameraMode).toBe('ORBIT');
    expect(state().inspect).toMatchObject({ switched: false, returnMode: 'ELEVATION' });
    expect(inspecting()).toBe(true);
    state().markInspectSwitched();
    expect(state().inspect!.switched).toBe(true);
    expect(inspecting()).toBe(true);
  });

  it('enterInspect while already inspecting is refused, and changes nothing', () => {
    const before = state().inspect;
    expect(enter()).toBe(false);
    expect(enter('c1')).toBe(false);
    expect(state().inspect).toBe(before);
  });

  it('a pending pose an AI-phase exit leaves can be cleared during the AI phase (setPendingCameraPose is exempt)', () => {
    state().exitInspect();
    write({ cameraMode: 'DOLLHOUSE' });
    enter();
    state().setInspectReturnPose(RETURN);
    state().setAiPhase('pending');
    expect(inspecting()).toBe(false);
    expect(state().pendingCameraPose).toEqual(RETURN);
    state().setPendingCameraPose(null);
    expect(state().pendingCameraPose).toBeNull();
    state().setAiPhase('idle');
  });

  it('the rig bookkeeping actions are exempt from the AI editing lock', () => {
    expect([...AI_LOCK_EXEMPT]).toEqual(expect.arrayContaining(['setInspectReturnPose', 'markInspectSwitched']));
  });

  it('a viewer path: the reconciler still clears a read-only editor\'s inspect, but exitInspect does not run', () => {
    write({ readOnly: true });
    state().select('c0');
    useEditorStore.setState({ inspect: { itemId: 'c0', kind: 'item', compositionId: null, returnPose: null, returnMode: 'ORBIT', switched: true, retargetedFrom: null } });
    state().exitInspect();
    expect(inspecting()).toBe(true);
    useEditorStore.setState({ selectedId: 'c1' });
    expect(inspecting()).toBe(false);
  });

  it('ends when the item changes group: a member whose group is gone (the inspect no longer matches what was framed)', () => {
    state().exitInspect();
    state().select('m1');
    enter('m1');
    // The member is now loose (the group record gone, the item kept): the kind and group of the target changed.
    const scene = state().scene!;
    useEditorStore.setState({
      scene: { ...scene, compositions: [], items: scene.items.map((item) => (item.id === 'm1' ? { ...item, compositionId: undefined } : item)) },
    });
    expect(inspecting()).toBe(false);
  });

  it('restores the saved mode and pose when a trigger ends inspect from ORBIT', () => {
    state().exitInspect();
    write({ cameraMode: 'DOLLHOUSE' });
    enter();
    state().setInspectReturnPose(RETURN);
    state().select('c1');
    expect(inspecting()).toBe(false);
    expect(state().cameraMode).toBe('DOLLHOUSE');
    expect(state().pendingCameraPose).toEqual(RETURN);
  });
});

describe('what inspect never touches', () => {
  it('sets no dirty flag and adds no undo entry across enter, a toolbar rotation and exit', () => {
    const before = { dirty: state().dirty, past: state().past.length, future: state().future.length, scene: state().scene };
    state().enterInspect('c0');
    state().exitInspect();
    expect(state().dirty).toBe(before.dirty);
    expect(state().past.length).toBe(before.past);
    expect(state().future.length).toBe(before.future);
    expect(state().scene).toBe(before.scene);
  });

  it('the reconciler clearing does not dirty the design either', () => {
    state().enterInspect('c0');
    state().select('c1');
    expect(state().dirty).toBe(false);
    expect(state().past.length).toBe(0);
  });
});

describe('composition inspect', () => {
  beforeEach(() => {
    state().select('m1');
    enter('m1');
  });

  it('ends when another member (not the tapped one) is selected', () => {
    state().select('m2');
    expect(inspecting()).toBe(false);
  });

  it('ends when the group is removed', () => {
    state().removeComposition('c1');
    expect(inspecting()).toBe(false);
  });

  it('ends when the group is dissolved', () => {
    state().ungroupComposition('c1');
    expect(inspecting()).toBe(false);
  });
});

describe('opening the configurator from inspect (3.4a, R3 option b)', () => {
  const open = () => state().openModularSheet({ mode: 'reconfigure', compositionId: 'c1' });
  /** What the rig's modular subscriber does (CameraRig): saves the live pose when the sheet opens, unless it opened from inspect. */
  const rigLike = (live: PendingCameraPose) => (s: ReturnType<typeof state>, previous: ReturnType<typeof state>) => {
    if (!s.modularSheet || previous.modularSheet) return;
    if (s.cameraMode === 'WALKTHROUGH' || previous.cameraMode === 'WALKTHROUGH') return;
    if (previous.inspect && useEditorStore.getState().pendingCameraPose) return;
    s.setPendingCameraPose(live);
  };
  const LIVE: PendingCameraPose = { position: [9, 9, 9], target: [0, 0, 0], fov: 50 };

  function prepare() {
    useEditorStore.setState({ modularEnabled: true });
    write({ cameraMode: 'DOLLHOUSE' });
    state().select('m1');
    enter('m1');
    state().markInspectSwitched();
    state().setInspectReturnPose(RETURN);
  }

  it('hands back the pre-inspect pose and mode in the same set', () => {
    prepare();
    expect(open()).toBe(true);
    expect(state().inspect).toBeNull();
    expect(state().modularSheet).not.toBeNull();
    expect(state().pendingCameraPose).toEqual(RETURN);
    expect(state().cameraMode).toBe('DOLLHOUSE');
  });

  it.each(['rig subscribes before the reconciler', 'rig subscribes after the reconciler'])('%s: the pose is the pre-inspect pose', (order) => {
    // A fresh reconciler beside the module's own, so the order against the rig-like subscriber can be chosen.
    const unsubscribers: (() => void)[] = [];
    const rig = vi.fn(rigLike(LIVE));
    if (order.includes('before')) {
      unsubscribers.push(useEditorStore.subscribe(rig));
      unsubscribers.push(installInspectReconciler(useEditorStore));
    } else {
      unsubscribers.push(installInspectReconciler(useEditorStore));
      unsubscribers.push(useEditorStore.subscribe(rig));
    }
    try {
      prepare();
      rig.mockClear();
      expect(open()).toBe(true);
      expect(state().pendingCameraPose).toEqual(RETURN);
      expect(state().pendingCameraPose).not.toEqual(LIVE);
      expect(state().cameraMode).toBe('DOLLHOUSE');
      expect(state().inspect).toBeNull();
    } finally {
      unsubscribers.forEach((u) => u());
    }
  });

  it('without inspect the rig-like subscriber still saves the live pose', () => {
    useEditorStore.setState({ modularEnabled: true });
    const unsubscribe = useEditorStore.subscribe(rigLike(LIVE));
    try {
      state().select('m1');
      open();
      expect(state().pendingCameraPose).toEqual(LIVE);
    } finally {
      unsubscribe();
    }
  });

  it('a modular sheet set by a plain write (not openModularSheet) is still a trigger; only the other mode keeps the return pose', () => {
    prepare();
    write({ modularSheet: { mode: 'new', systemSlug: 'bagley' } });
    expect(inspecting()).toBe(false);
    expect(state().cameraMode).toBe('DOLLHOUSE');
    // The reconciler's restore carries the return pose for a mode it puts back.
    expect(state().pendingCameraPose).toEqual(RETURN);
  });

  it('a plain modularSheet write from ORBIT inspect loses the pre-inspect pose: the rig saves the live (inspect) pose', () => {
    useEditorStore.setState({ modularEnabled: true });
    state().select('m1');
    enter('m1'); // from ORBIT: no mode to restore, so no pending pose from the reconciler
    state().setInspectReturnPose(RETURN);
    const unsubscribe = useEditorStore.subscribe(rigLike(LIVE));
    try {
      write({ modularSheet: { mode: 'new', systemSlug: 'bagley' } });
      expect(state().pendingCameraPose).toEqual(LIVE);
      expect(state().pendingCameraPose).not.toEqual(RETURN);
    } finally {
      unsubscribe();
    }
  });

  it('closeModularSheet keeps its drop rule for the plan view and the walkthrough', () => {
    useEditorStore.setState({ cameraMode: 'FLOOR_PLAN', pendingCameraPose: RETURN });
    state().closeModularSheet();
    expect(state().pendingCameraPose).toBeNull();
    useEditorStore.setState({ cameraMode: 'WALKTHROUGH', pendingCameraPose: RETURN });
    state().closeModularSheet();
    expect(state().pendingCameraPose).toBeNull();
    useEditorStore.setState({ cameraMode: 'ORBIT', pendingCameraPose: RETURN });
    state().closeModularSheet();
    expect(state().pendingCameraPose).toEqual(RETURN);
  });
});

/**
 * 66-A hooks (#106, on main): sheet `guests`, the host is `selectedId`. A row pick is `select(guestId)` then `openSheet(null)`; a replace from a row
 * is `replaceTarget` on the guest with the catalogue open (`startGuestReplace`); `guestListReturn` ends in
 * `select(host)`, `openSheet('guests')`. Guests are items whose `parentItemId` is the host.
 */
describe('guest list hooks (66-A)', () => {
  const guest = (id: string, hostId: string): PlacedItem => ({
    id, productId: 'chair', variantId: null, assetVersion: 1, position: { x: 1, y: 0.5, z: 4 }, rotationY: 0, anchor: 'SURFACE', origin: 'MANUAL', parentItemId: hostId,
  });
  const openGuests = () => write({ sheet: 'guests' });
  /** A row pick: select the guest, then close the list. */
  const pick = (id: string) => {
    state().select(id);
    state().openSheet(null);
  };

  beforeEach(() => {
    const scene = state().scene!;
    useEditorStore.setState({ scene: { ...scene, items: [...scene.items, guest('g1', 'c0'), guest('g2', 'c0')] } });
    enter('c0');
    state().markInspectSwitched();
    state().setInspectReturnPose(RETURN);
  });

  it('keeps inspect with the guests sheet open', () => {
    openGuests();
    expect(inspecting()).toBe(true);
    expect(enter('c0')).toBe(false); // already inspecting
  });

  it('a duplicate of a guest, its copy selected while the host is inspected, exits (A3): new in the scene, not a listed guest', () => {
    openGuests();
    expect(state().inspect!.itemId).toBe('c0');
    // What a duplicate does to the store: one write that adds the copy (same parent) and moves the selection to it.
    const scene = state().scene!;
    useEditorStore.setState({
      scene: { ...scene, items: [...scene.items, { ...guest('g1-copy', 'c0') }] },
      selectedId: 'g1-copy',
    });
    expect(inspecting()).toBe(false);
  });

  it('selecting a guest re-targets inspect to the guest and keeps the original return pose and mode', () => {
    openGuests();
    state().select('g1');
    pick('g1');
    expect(state().inspect).toEqual({ itemId: 'g1', kind: 'item', compositionId: null, returnPose: RETURN, returnMode: 'ORBIT', switched: true, retargetedFrom: 'c0' });
  });

  it('a sibling of the re-targeted guest is not a direct guest of it: selecting it exits', () => {
    pick('g1');
    state().select('g2');
    expect(inspecting()).toBe(false);
  });

  it('the guest list return (select the host again, reopen the list) returns inspect to the host, not an exit', () => {
    pick('g1');
    expect(state().inspect!.itemId).toBe('g1');
    // guestListReturn is consumed in openSheet(null): it re-selects the host and reopens `guests`.
    state().select('c0');
    openGuests();
    expect(state().inspect).toMatchObject({ itemId: 'c0', retargetedFrom: null, returnPose: RETURN });
    // And the host can be re-targeted to another guest again.
    pick('g2');
    expect(state().inspect).toMatchObject({ itemId: 'g2', retargetedFrom: 'c0' });
  });

  it('an item that was not the host re-targeted from is not a way back: it exits', () => {
    pick('g1');
    state().select('c1');
    expect(inspecting()).toBe(false);
  });

  it('re-targeting keeps the saved mode and does not restore it', () => {
    state().exitInspect();
    write({ cameraMode: 'DOLLHOUSE' });
    state().select('c0');
    enter('c0');
    state().setInspectReturnPose(RETURN);
    state().markInspectSwitched();
    openGuests();
    pick('g1');
    expect(state().inspect).toMatchObject({ itemId: 'g1', returnMode: 'DOLLHOUSE' });
    expect(state().cameraMode).toBe('ORBIT');
    state().exitInspect();
    expect(state().cameraMode).toBe('DOLLHOUSE');
    expect(state().pendingCameraPose).toEqual(RETURN);
  });

  it('selecting something that is not a guest of the inspected item still exits', () => {
    openGuests();
    state().select('c1');
    expect(inspecting()).toBe(false);
  });

  it('a re-target the reconciler would clear anyway clears instead', () => {
    pick('g1'); // re-targeted
    expect(state().inspect!.itemId).toBe('g1');
    state().openSheet('lighting');
    expect(inspecting()).toBe(false);
  });

  it('a replace opened for a guest keeps the host inspect; a replace of a stranger does not', () => {
    write({ sheet: 'catalog', replaceTarget: { kind: 'item', id: 'g1' } });
    expect(inspecting()).toBe(true);
    expect(state().inspect!.itemId).toBe('c0');
    write({ replaceTarget: { kind: 'item', id: 'c1' } });
    expect(inspecting()).toBe(false);
  });

  it('after a re-target a replace of a sibling guest (the host is retargetedFrom) keeps inspect too', () => {
    pick('g1');
    write({ sheet: 'catalog', replaceTarget: { kind: 'item', id: 'g2' } });
    expect(inspecting()).toBe(true);
    write({ replaceTarget: { kind: 'item', id: 'c1' } });
    expect(inspecting()).toBe(false);
  });

  it('a captured-object replace never counts', () => {
    write({ sheet: 'catalog', replaceTarget: { kind: 'captured', id: 'g1' } });
    expect(inspecting()).toBe(false);
  });

  describe('the real guest-list actions (#106)', () => {
    it('startGuestReplace on a guest keeps the host inspect and the selection on the host; closing the catalogue returns to the list', () => {
      state().startGuestReplace('g1');
      expect(state().sheet).toBe('catalog');
      expect(state().replaceTarget).toEqual({ kind: 'item', id: 'g1' });
      expect(state().guestListReturn).toEqual({ hostId: 'c0' });
      expect(state().selectedId).toBe('c0');
      expect(state().inspect).toMatchObject({ itemId: 'c0', retargetedFrom: null, returnPose: RETURN });
      state().openSheet(null);
      expect(state().sheet).toBe('guests');
      expect(state().guestListReturn).toBeNull();
      expect(state().inspect).toMatchObject({ itemId: 'c0', retargetedFrom: null });
    });

    it('a sibling replace after a re-target keeps inspect, and the list return re-selects the host without exiting', () => {
      pick('g1');
      expect(state().inspect).toMatchObject({ itemId: 'g1', retargetedFrom: 'c0' });
      state().startGuestReplace('g2');
      expect(inspecting()).toBe(true);
      state().openSheet(null);
      expect(inspecting()).toBe(true);
    });

    it('openGuestList on the inspected host keeps inspect', () => {
      state().openGuestList('c0');
      expect(inspecting()).toBe(true);
    });
  });
});
