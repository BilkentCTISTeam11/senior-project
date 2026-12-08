import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { presentationBlockReason, useEditorStore, VIEWER_ACTIONS } from './editor.store';
import { guestProducts, guestRoom, guestScene, worldItems } from './guests.fixtures';
import { useRenderUi } from './render/renderUi.store';

/** S1-02 §4 / §5 (store): presentation mode is view state: refusals, what entry closes, the switches, load. */
const state = () => useEditorStore.getState();
const load = (extra: { readOnly?: boolean } = {}) => {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(worldItems()), products: guestProducts, ...extra });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT', aiPhase: 'idle', modularSheet: null, modularEnabled: false });
};

beforeEach(() => {
  load();
  useEditorStore.setState({ presenting: false, presentationOptions: { outline: true, sizeLabel: true } });
});
afterEach(() => useRenderUi.setState({ open: false }));

describe('enterPresentation', () => {
  it.each(['ORBIT', 'TOP_3D', 'DOLLHOUSE', 'ELEVATION', 'TOP_DOWN'] as const)('enters from %s', (cameraMode) => {
    useEditorStore.setState({ cameraMode });
    expect(state().enterPresentation()).toBe(true);
    expect(state().presenting).toBe(true);
  });

  it.each(['FLOOR_PLAN', 'WALKTHROUGH'] as const)('is refused in %s', (cameraMode) => {
    useEditorStore.setState({ cameraMode });
    expect(state().enterPresentation()).toBe(false);
    expect(state().presenting).toBe(false);
    expect(presentationBlockReason(state(), false)).toBe('editor.presentation.unavailableView');
  });

  it.each(['pending', 'review'] as const)('is refused during the AI phase %s', (aiPhase) => {
    useEditorStore.setState({ aiPhase });
    expect(state().enterPresentation()).toBe(false);
    expect(state().presenting).toBe(false);
    expect(presentationBlockReason(state(), false)).toBe('editor.presentation.aiLocked');
  });

  it('is refused with the modular sheet open (the Viewport is unmounted then) and with the render view open', () => {
    useEditorStore.setState({ modularEnabled: true, modularSheet: { mode: 'new', systemSlug: 'sofa' } as never });
    expect(state().enterPresentation()).toBe(false);
    expect(presentationBlockReason(state(), false)).toBe('editor.presentation.modularOpen');
    useEditorStore.setState({ modularSheet: null });
    useRenderUi.setState({ open: true });
    expect(state().enterPresentation()).toBe(false);
    expect(presentationBlockReason(state(), true)).toBe('editor.presentation.renderOpen');
    useRenderUi.setState({ open: false });
    expect(state().enterPresentation()).toBe(true);
  });

  it('owner option A: is refused while a kitchen or storage draft is open, and the draft is kept', () => {
    const draft = { id: 'draft' } as never;
    useEditorStore.setState({ sheet: 'kitchen', kitchenDraft: draft });
    expect(state().enterPresentation()).toBe(false);
    expect(presentationBlockReason(state(), false)).toBe('editor.presentation.draftOpen');
    expect(state().kitchenDraft).toBe(draft);
    expect(state().sheet).toBe('kitchen');
    useEditorStore.setState({ kitchenDraft: null, storageDraft: draft });
    expect(state().enterPresentation()).toBe(false);
    expect(state().storageDraft).toBe(draft);
    useEditorStore.setState({ storageDraft: null });
    expect(state().enterPresentation()).toBe(true);
  });

  it('closes every sheet, the kitchen / storage pickers, the surface pick, both delete targets, the notice and the hover, and keeps the selection', () => {
    state().select('table');
    useEditorStore.setState({
      sheet: 'kitchen',
      kitchenModule: 'm1',
      kitchenPicker: { kind: 'front', scope: 'run' } as never,
      kitchenModulePicker: true,
      kitchenInsert: { templateId: 't' } as never,
      surfacePick: { hostIds: new Set(['table']) } as never,
      pendingPick: { id: 'p' } as never,
      deleteTarget: 'vase1',
      openingDeleteTarget: 'door-1',
      placementNotice: 'editor.recess.renderUnsupported',
      hoveredItemId: 'sofa',
      hoveredShell: { kind: 'wall', index: 1 },
      wallPick: true,
    });
    expect(state().enterPresentation()).toBe(true);
    const s = state();
    expect(s).toMatchObject({
      presenting: true,
      sheet: null,
      kitchenModule: null,
      kitchenPicker: null,
      kitchenModulePicker: false,
      kitchenInsert: null,
      surfacePick: null,
      pendingPick: null,
      deleteTarget: null,
      openingDeleteTarget: null,
      placementNotice: null,
      hoveredItemId: null,
      hoveredShell: null,
      wallPick: false,
      selectedId: 'table',
    });
  });

  it('closes the catalogue opened from the guest list to nothing (no return to "Üzerindekiler")', () => {
    state().openGuestList('table');
    state().startGuestReplace('vase1');
    expect(state().sheet).toBe('catalog');
    expect(state().guestListReturn).toEqual({ hostId: 'table' });
    const selected = state().selectedId;
    expect(state().enterPresentation()).toBe(true);
    expect(state().sheet).toBeNull();
    expect(state().guestListReturn).toBeNull();
    expect(state().selectedId).toBe(selected);
  });

  it('is view state: not dirty, no undo entry, the scene object untouched', () => {
    const scene = state().scene;
    const past = state().past.length;
    useEditorStore.setState({ dirty: false });
    state().enterPresentation();
    state().setPresentationOption('outline', false);
    state().exitPresentation();
    expect(state().dirty).toBe(false);
    expect(state().past.length).toBe(past);
    expect(state().scene).toBe(scene);
  });

  it('a viewer may present (the actions are viewer actions)', () => {
    load({ readOnly: true });
    for (const name of ['enterPresentation', 'exitPresentation', 'setPresentationOption']) expect(VIEWER_ACTIONS.has(name)).toBe(true);
    expect(state().enterPresentation()).toBe(true);
    expect(state().presenting).toBe(true);
    state().exitPresentation();
    expect(state().presenting).toBe(false);
  });
});

describe('the switches, leaving, load', () => {
  it('options are on by default and survive exit and a new entry', () => {
    expect(state().presentationOptions).toEqual({ outline: true, sizeLabel: true });
    state().setPresentationOption('sizeLabel', false);
    state().enterPresentation();
    state().exitPresentation();
    state().enterPresentation();
    expect(state().presentationOptions).toEqual({ outline: true, sizeLabel: false });
  });

  it('a notice raised while presenting does not come back on exit', () => {
    state().enterPresentation();
    useEditorStore.setState({ placementNotice: 'editor.shell.cannotDelete.wall' });
    state().exitPresentation();
    expect(state().placementNotice).toBeNull();
  });

  it('load (and so a design switch) leaves the mode; the plan, the tour and an AI phase do too', () => {
    state().enterPresentation();
    load();
    expect(state().presenting).toBe(false);
    state().enterPresentation();
    state().setCameraMode('FLOOR_PLAN');
    expect(state().presenting).toBe(false);
    state().setCameraMode('ORBIT');
    state().enterPresentation();
    state().enterWalkthrough();
    expect(state().presenting).toBe(false);
    state().exitWalkthrough();
    state().enterPresentation();
    state().setAiPhase('pending');
    expect(state().presenting).toBe(false);
  });
});
