import { beforeEach, describe, expect, it } from 'vitest';
import {
  emptyScene,
  type PlacedItem,
  rectangularRoomPolygon,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { type EditorState, useEditorStore } from './editor.store';
import {
  pruneShell,
  selectionPatch,
  selectionToolbarVisible,
  shellClickAllowed,
  shellHoverAllowed,
  shellLabel,
  shellTargets,
  sameShell,
} from './shellSelection';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
    { id: 'window', wallIndex: 1, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' },
  ],
  capturedObjects: [
    {
      id: 'scan',
      category: 'appliances.refrigerator',
      anchor: 'FLOOR',
      width: 0.6,
      depth: 0.7,
      height: 1.8,
      position: { x: 4.5, y: 0, z: 4 },
      rotationY: 0,
      visible: true,
      userCorrected: false,
    },
  ],
  raisedAreas: [],
  ceilingAreas: [],
  structures: [{ id: 'col', kind: 'COLUMN', shape: 'RECT', x: 5, z: 1, width: 0.3, depth: 0.3, rotationY: 0 }],
};

const chair: EditorProduct = {
  displayOnly: false,
  id: 'chair',
  slug: 'chair',
  name: 'Chair',
  price: 0,
  currency: 'TRY',
  width: 0.5,
  depth: 0.5,
  height: 0.8,
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/chair.glb' },
  assetVersions: [],
};
const placed: PlacedItem = {
  id: 'item',
  productId: 'chair',
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 2 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
};
const scene: SceneDocument = { ...emptyScene('r'), items: [placed] };

const state = () => useEditorStore.getState();
const load = (r: RoomDocument = room) =>
  state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: r, scene, products: [chair] });

/** B3: at most one of the three selections is set. */
const selectedCount = (s: EditorState = state()) =>
  [s.selectedId, s.selectedCapturedId, s.selectedShell].filter((v) => v !== null).length;

beforeEach(() => {
  useEditorStore.setState({ placementLimit: null, readOnly: false });
  load();
});

describe('pure shell rules', () => {
  it('selectionPatch sets one selection and clears the other two', () => {
    expect(selectionPatch({ item: 'a' })).toEqual({ selectedId: 'a', selectedCapturedId: null, selectedShell: null });
    expect(selectionPatch({ captured: 'c' })).toEqual({ selectedId: null, selectedCapturedId: 'c', selectedShell: null });
    expect(selectionPatch({ shell: { kind: 'floor' } })).toEqual({
      selectedId: null,
      selectedCapturedId: null,
      selectedShell: { kind: 'floor' },
    });
    expect(selectionPatch(null)).toEqual({ selectedId: null, selectedCapturedId: null, selectedShell: null });
  });

  it('sameShell compares kind and identity', () => {
    expect(sameShell({ kind: 'wall', index: 1 }, { kind: 'wall', index: 1 })).toBe(true);
    expect(sameShell({ kind: 'wall', index: 1 }, { kind: 'wall', index: 2 })).toBe(false);
    expect(sameShell({ kind: 'opening', id: 'a' }, { kind: 'structure', id: 'a' })).toBe(false);
    expect(sameShell({ kind: 'floor' }, { kind: 'floor' })).toBe(true);
    expect(sameShell({ kind: 'ceiling' }, { kind: 'ceiling' })).toBe(true);
    expect(sameShell({ kind: 'ceiling' }, { kind: 'floor' })).toBe(false);
    expect(sameShell(null, null)).toBe(true);
    expect(sameShell(null, { kind: 'floor' })).toBe(false);
  });

  it('shellTargets points only the open sheet at the selection', () => {
    expect(shellTargets('wall', { kind: 'wall', index: 2 })).toEqual({ wallTarget: 2 });
    expect(shellTargets('wall', { kind: 'structure', id: 's' })).toEqual({ wallTarget: 'structure:s' });
    expect(shellTargets('wall', { kind: 'floor' })).toEqual({});
    expect(shellTargets('openings', { kind: 'opening', id: 'door' })).toEqual({ activeOpeningId: 'door' });
    expect(shellTargets('openings', { kind: 'wall', index: 0 })).toEqual({ activeOpeningId: null });
    expect(shellTargets('structures', { kind: 'structure', id: 's' })).toEqual({ activeStructureId: 's' });
    expect(shellTargets('floor', { kind: 'opening', id: 'door' })).toEqual({});
    // 60-F: the ceiling is the wall sheet's Tavan chip.
    expect(shellTargets('wall', { kind: 'ceiling' })).toEqual({ wallTarget: 'ceiling' });
    expect(shellTargets('floor', { kind: 'ceiling' })).toEqual({});
    expect(shellTargets(null, { kind: 'wall', index: 0 })).toEqual({});
  });

  it('pruneShell drops a removed opening or structure and a wall past the polygon', () => {
    expect(pruneShell(room, { kind: 'opening', id: 'door' })).toEqual({ kind: 'opening', id: 'door' });
    expect(pruneShell(room, { kind: 'opening', id: 'gone' })).toBeNull();
    expect(pruneShell(room, { kind: 'wall', index: 3 })).toEqual({ kind: 'wall', index: 3 });
    expect(pruneShell(room, { kind: 'wall', index: 4 })).toBeNull();
    expect(pruneShell(room, { kind: 'structure', id: 'col' })).toEqual({ kind: 'structure', id: 'col' });
    expect(pruneShell(room, { kind: 'structure', id: 'gone' })).toBeNull();
    expect(pruneShell(room, { kind: 'floor' })).toEqual({ kind: 'floor' });
    expect(pruneShell(null, { kind: 'floor' })).toBeNull();
    expect(pruneShell(room, { kind: 'ceiling' })).toEqual({ kind: 'ceiling' });
  });

  it('gates hover on orbit, drag, pick modes and editability; a click ignores only the orbit flag', () => {
    const idle = {
      readOnly: false,
      cameraMode: 'ORBIT' as const,
      orbiting: false,
      dragging: false,
      wallPick: false,
      surfacePick: null,
    };
    expect(shellHoverAllowed(idle)).toBe(true);
    for (const patch of [
      { orbiting: true },
      { dragging: true },
      { wallPick: true },
      { surfacePick: {} },
      { readOnly: true },
      { cameraMode: 'WALKTHROUGH' as const },
      { cameraMode: 'FLOOR_PLAN' as const },
    ])
      expect(shellHoverAllowed({ ...idle, ...patch })).toBe(false);
    expect(shellClickAllowed(idle)).toBe(true);
    expect(shellClickAllowed({ ...idle, dragging: true })).toBe(false);
    expect(shellClickAllowed({ ...idle, wallPick: true })).toBe(false);
    expect(shellClickAllowed({ ...idle, cameraMode: 'TOP_DOWN' })).toBe(true);
  });

  it('shows a selection toolbar only with no sheet, pick or tour', () => {
    const base = { sheet: null, wallPick: false, surfacePick: null, cameraMode: 'ORBIT' as const };
    expect(selectionToolbarVisible(base)).toBe(true);
    expect(selectionToolbarVisible({ ...base, sheet: 'wall' })).toBe(false);
    expect(selectionToolbarVisible({ ...base, wallPick: true })).toBe(false);
    expect(selectionToolbarVisible({ ...base, surfacePick: {} })).toBe(false);
    expect(selectionToolbarVisible({ ...base, cameraMode: 'WALKTHROUGH' })).toBe(false);
  });

  it('60.4: on a phone the catalogue at small keeps the toolbar; other sheets, other snaps and wide screens do not', () => {
    const base = { sheet: 'catalog' as const, sheetSnap: 'small', wallPick: false, surfacePick: null, cameraMode: 'ORBIT' as const };
    expect(selectionToolbarVisible(base, false)).toBe(true);
    expect(selectionToolbarVisible({ ...base, sheetSnap: 'half' }, false)).toBe(false);
    expect(selectionToolbarVisible({ ...base, sheet: 'wall' }, false)).toBe(false);
    expect(selectionToolbarVisible(base, true)).toBe(false);
    expect(selectionToolbarVisible({ ...base, surfacePick: {} }, false)).toBe(false);
  });

  it('labels each shell element', () => {
    const t = (key: string, options?: Record<string, unknown>) => `${key}${options ? JSON.stringify(options) : ''}`;
    expect(shellLabel(t, room, { kind: 'opening', id: 'window' })).toBe('editor.openingTypes.WINDOW 1');
    expect(shellLabel(t, room, { kind: 'wall', index: 2 })).toBe('editor.wallN{"n":3}');
    expect(shellLabel(t, room, { kind: 'floor' })).toBe('editor.shell.floor');
    expect(shellLabel(t, room, { kind: 'ceiling' })).toBe('editor.shell.ceiling');
    expect(shellLabel(t, room, { kind: 'structure', id: 'col' })).toBe('editor.structures.columnN{"n":1}');
  });
});

describe('store selection (B3)', () => {
  it('keeps at most one selection through every selection writer', () => {
    const steps: [string, () => unknown][] = [
      ['select item', () => state().select('item')],
      ['select shell', () => state().selectShell({ kind: 'opening', id: 'door' })],
      ['select captured', () => state().selectCaptured('scan')],
      ['select floor', () => state().selectShell({ kind: 'floor' })],
      ['add item', () => state().addItem(chair, { x: 1, z: 1 })],
      ['select wall', () => state().selectShell({ kind: 'wall', index: 1 })],
      ['duplicate', () => state().duplicateItem('item')],
      ['select structure', () => state().selectShell({ kind: 'structure', id: 'col' })],
      ['undo', () => state().undo()],
      ['redo', () => state().redo()],
      ['select item again', () => state().select('item')],
      ['remove item', () => state().removeItem('item')],
      ['select door', () => state().selectShell({ kind: 'opening', id: 'door' })],
      ['open wall sheet with a target', () => state().openSheet('wall', { target: { kind: 'wall', index: 2 } })],
      ['wall pick', () => state().startWallPick()],
      ['select captured again', () => state().selectCaptured('scan')],
      ['hide captured', () => state().hideCaptured('scan', true)],
      ['reload', () => load()],
    ];
    for (const [name, step] of steps) {
      step();
      expect(selectedCount(), name).toBeLessThanOrEqual(1);
    }
  });

  it('select(null) clears all three; selectShell(null) clears the shell only', () => {
    state().selectShell({ kind: 'floor' });
    state().select(null);
    expect(selectedCount()).toBe(0);
    state().select('item');
    state().selectShell(null);
    expect(state().selectedId).toBe('item');
  });

  it('an item or scan selection replaces the shell selection and the other way round', () => {
    state().selectShell({ kind: 'wall', index: 0 });
    state().select('item');
    expect(state()).toMatchObject({ selectedId: 'item', selectedShell: null });
    state().selectShell({ kind: 'floor' });
    expect(state()).toMatchObject({ selectedId: null, selectedShell: { kind: 'floor' } });
    state().selectCaptured('scan');
    expect(state()).toMatchObject({ selectedCapturedId: 'scan', selectedShell: null });
  });

  it('keeps the shell selection through undo/redo and while a sheet opens and closes', () => {
    state().selectShell({ kind: 'opening', id: 'door' });
    state().rotateItem('item', 0.2);
    state().undo();
    state().redo();
    expect(state().selectedShell).toEqual({ kind: 'opening', id: 'door' });
    state().openSheet('catalog');
    state().openSheet(null);
    expect(state().selectedShell).toEqual({ kind: 'opening', id: 'door' });
  });

  it('openSheet derives the wall target, active opening and structure from the selection', () => {
    state().selectShell({ kind: 'wall', index: 2 });
    state().openSheet('wall');
    expect(state().wallTarget).toBe(2);
    state().openSheet(null);
    state().select(null);
    state().openSheet('wall');
    expect(state().wallTarget).toBe('all');
    state().openSheet('openings', { target: { kind: 'opening', id: 'window' } });
    expect(state()).toMatchObject({ activeOpeningId: 'window', selectedShell: { kind: 'opening', id: 'window' } });
    state().openSheet('structures', { target: { kind: 'structure', id: 'col' } });
    expect(state()).toMatchObject({ activeStructureId: 'col', activeOpeningId: null });
    state().openSheet('wall', { target: { kind: 'structure', id: 'col' } });
    expect(state().wallTarget).toBe('structure:col');
  });

  it('a canvas pick with a sheet open moves that sheet; the chips and cards move the selection back', () => {
    state().openSheet('wall');
    state().selectShell({ kind: 'wall', index: 3 });
    expect(state().wallTarget).toBe(3);
    state().setWallTarget(1);
    expect(state().selectedShell).toEqual({ kind: 'wall', index: 1 });
    state().setWallTarget('structure:col');
    expect(state().selectedShell).toEqual({ kind: 'structure', id: 'col' });
    state().setWallTarget('all');
    expect(state().selectedShell).toBeNull();

    state().openSheet('openings');
    state().selectShell({ kind: 'opening', id: 'door' });
    expect(state().activeOpeningId).toBe('door');
    state().setActiveOpening('window');
    expect(state().selectedShell).toEqual({ kind: 'opening', id: 'window' });
    state().setActiveOpening(null);
    expect(state().selectedShell).toBeNull();

    // 61-G (owner, reverses 58): a card picked with nothing selected on the canvas selects its door/window, and
    // clears an item selection like a canvas click.
    state().select('item');
    state().setActiveOpening('door');
    expect(state()).toMatchObject({ selectedShell: { kind: 'opening', id: 'door' }, selectedId: null });
    // A card for an id that is not in the room selects nothing.
    state().selectShell(null);
    state().setActiveOpening('missing');
    expect(state()).toMatchObject({ activeOpeningId: 'missing', selectedShell: null });
    // The sheet's own unmount after it closed keeps a canvas selection.
    state().selectShell({ kind: 'opening', id: 'door' });
    state().openSheet(null);
    state().setActiveOpening(null);
    expect(state().selectedShell).toEqual({ kind: 'opening', id: 'door' });
  });

  it('60-F: the Tavan chip follows the selection both ways and never selects a wall NaN (B1)', () => {
    // N3: the menu's "Duvar ve tavan" with the ceiling selected lands on Tavan; the toolbar's Malzeme does the same.
    state().selectShell({ kind: 'ceiling' });
    state().openSheet('wall');
    expect(state()).toMatchObject({ wallTarget: 'ceiling', selectedShell: { kind: 'ceiling' } });
    state().openSheet(null);
    state().select(null);
    state().openSheet('wall', { target: { kind: 'ceiling' } });
    expect(state()).toMatchObject({ sheet: 'wall', wallTarget: 'ceiling', selectedShell: { kind: 'ceiling' } });
    // Duvar n with the ceiling selected moves the selection to that wall, and Tavan moves it back.
    state().setWallTarget(2);
    expect(state().selectedShell).toEqual({ kind: 'wall', index: 2 });
    state().setWallTarget('ceiling');
    expect(state()).toMatchObject({ wallTarget: 'ceiling', selectedShell: { kind: 'ceiling' } });
    state().setWallTarget('structure:col');
    expect(state().selectedShell).toEqual({ kind: 'structure', id: 'col' });
    state().setWallTarget('ceiling');
    expect(state().selectedShell).toEqual({ kind: 'ceiling' });
    // A canvas ceiling pick with the sheet open moves the chip; "Tüm duvarlar" lets go of the ceiling.
    state().selectShell({ kind: 'wall', index: 0 });
    expect(state().wallTarget).toBe(0);
    state().selectShell({ kind: 'ceiling' });
    expect(state().wallTarget).toBe('ceiling');
    state().setWallTarget('all');
    expect(state()).toMatchObject({ wallTarget: 'all', selectedShell: null });
    // 61-G (owner, reverses 58): with nothing selected, Tavan selects the ceiling and a wall chip selects that wall,
    // like a canvas click (an item selection is cleared).
    state().select('item');
    state().setWallTarget('ceiling');
    expect(state()).toMatchObject({ wallTarget: 'ceiling', selectedShell: { kind: 'ceiling' }, selectedId: null });
    state().select('item');
    state().setWallTarget(1);
    expect(state()).toMatchObject({ wallTarget: 1, selectedShell: { kind: 'wall', index: 1 }, selectedId: null });
    state().setWallTarget('all');
    // A finished wall pick follows the same rule (review nit): a shell selection moves to the picked wall.
    state().selectShell({ kind: 'ceiling' });
    state().finishWallPick(3);
    expect(state()).toMatchObject({ sheet: 'wall', wallTarget: 3, selectedShell: { kind: 'wall', index: 3 } });
    state().selectShell(null);
    state().finishWallPick(1);
    expect(state()).toMatchObject({ wallTarget: 1, selectedShell: null });
  });

  it('prunes the selection and hover on a room change, clears them in the plan and the tour', () => {
    state().selectShell({ kind: 'opening', id: 'window' });
    state().setHoveredShell({ kind: 'wall', index: 3 });
    state().setRoom({ ...room, openings: room.openings.slice(0, 1), floorPolygon: rectangularRoomPolygon(6, 5).slice(0, 3) });
    expect(state()).toMatchObject({ selectedShell: null, hoveredShell: null });

    load();
    state().selectShell({ kind: 'floor' });
    state().setCameraMode('ELEVATION');
    expect(state().selectedShell).toEqual({ kind: 'floor' });
    state().setCameraMode('FLOOR_PLAN');
    expect(state().selectedShell).toBeNull();
    state().setCameraMode('ORBIT');
    state().selectShell({ kind: 'floor' });
    state().enterWalkthrough();
    expect(state().selectedShell).toBeNull();
  });

  it('turning the camera or dragging drops the hover; a read-only view never selects the shell', () => {
    state().setHoveredShell({ kind: 'floor' });
    state().setOrbiting(true);
    expect(state().hoveredShell).toBeNull();
    state().setOrbiting(false);
    state().setHoveredShell({ kind: 'floor' });
    state().setDragging(true);
    expect(state().hoveredShell).toBeNull();
    state().setDragging(false);

    state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene, products: [chair], readOnly: true });
    state().selectShell({ kind: 'floor' });
    state().openSheet('wall', { target: { kind: 'wall', index: 0 } });
    expect(state().selectedShell).toBeNull();
  });

  it('records an opening removal request and its outcome', () => {
    state().requestRemoveOpening('door');
    expect(state().openingRemoveRequest).toBe('door');
    state().finishRemoveOpening('nope');
    expect(state()).toMatchObject({ openingRemoveRequest: null, shellActionError: 'nope' });
  });

  it('hiding a scan clears only its own selection', () => {
    state().selectShell({ kind: 'floor' });
    state().hideCaptured('scan', true);
    expect(state().selectedShell).toEqual({ kind: 'floor' });
    state().hideCaptured('scan', false);
    state().selectCaptured('scan');
    state().hideCaptured('scan', true);
    expect(selectedCount()).toBe(0);
  });

  it('61-G: the floor sheet selects the floor; sheet picks select nothing in the plan, the tour or read-only', () => {
    state().select('item');
    state().openSheet('floor');
    expect(state()).toMatchObject({ sheet: 'floor', selectedShell: { kind: 'floor' }, selectedId: null });
    state().openSheet(null);
    state().select(null);
    state().setCameraMode('FLOOR_PLAN');
    state().openSheet('wall');
    state().setWallTarget(2);
    expect(state()).toMatchObject({ wallTarget: 2, selectedShell: null });
    state().openSheet('floor');
    expect(state().selectedShell).toBeNull();
    state().setCameraMode('ORBIT');
    state().openSheet(null);
    state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene, products: [chair], readOnly: true });
    state().openSheet('floor');
    expect(state().selectedShell).toBeNull();
  });

  it('61-G review: a draft door/window card selects nothing; cancelling a draft prunes a selection of it', () => {
    useEditorStore.setState({ draftOpeningId: 'window' });
    state().setActiveOpening('window');
    expect(state()).toMatchObject({ activeOpeningId: 'window', selectedShell: null });
    // A stale selection of the draft (set by any other path) goes when the draft is cancelled.
    useEditorStore.setState({ selectedShell: { kind: 'opening', id: 'window' } });
    state().cancelOpeningDraft();
    expect(state()).toMatchObject({ draftOpeningId: null, selectedShell: null });
    // Re-picking the same card keeps the very same state object (no per-keystroke churn).
    state().setActiveOpening('door');
    const before = state().selectedShell;
    state().setActiveOpening('door');
    expect(state().selectedShell).toBe(before);
  });

  it('a structure card moves a structure selection, like an opening card', () => {
    const second = { id: 'col2', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 1, z: 4, width: 0.3, depth: 0.3, rotationY: 0 };
    load({ ...room, structures: [...room.structures!, second] });
    // 61-G (owner, reverses 58): a card picked with nothing selected selects its structure; a new unsaved draft (not in
    // the room yet) selects nothing.
    state().setActiveStructure('col');
    expect(state().selectedShell).toEqual({ kind: 'structure', id: 'col' });
    state().selectShell(null);
    state().setActiveStructure('draft-new');
    expect(state()).toMatchObject({ activeStructureId: 'draft-new', selectedShell: null });
    state().openSheet('structures', { target: { kind: 'structure', id: 'col' } });
    state().setActiveStructure('col2');
    expect(state().selectedShell).toEqual({ kind: 'structure', id: 'col2' });
    state().setActiveStructure(null);
    expect(state().selectedShell).toBeNull();
  });

  it('asks before removing a door/window, never for the draft or while a removal runs', () => {
    state().askRemoveOpening('missing');
    expect(state().openingDeleteTarget).toBeNull();
    useEditorStore.setState({ draftOpeningId: 'window' });
    state().askRemoveOpening('window');
    expect(state().openingDeleteTarget).toBeNull();
    state().askRemoveOpening('door');
    expect(state().openingDeleteTarget).toBe('door');
    state().cancelRemoveOpening();
    expect(state()).toMatchObject({ openingDeleteTarget: null, openingRemoveRequest: null });
    state().askRemoveOpening('door');
    state().confirmRemoveOpening();
    expect(state()).toMatchObject({ openingDeleteTarget: null, openingRemoveRequest: 'door' });
    state().askRemoveOpening('door');
    expect(state().openingDeleteTarget).toBeNull();
    state().announceShell('editor.shell.removed', 'Kapı 1');
    state().announceShell('editor.shell.removed', 'Kapı 1');
    expect(state().shellNotice).toEqual({ key: 'editor.shell.removed', name: 'Kapı 1', seq: 2 });
  });
});
