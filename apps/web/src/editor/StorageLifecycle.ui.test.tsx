// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { useEditorStore, type EditorState } from './editor.store';
import { StorageLifecycle } from './StorageLifecycle';
import { useStorageView } from './storageView.store';

vi.mock('../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
const group = [{ key: 'g', kind: 'HINGE' as const, partKeys: [], zones: ['b1z1'] }];
const seed = (scene = emptyScene('r')) => {
  useEditorStore.setState({ designId: 'd1', sheet: null, kitchenModule: null, scene, presenting: false });
  useStorageView.setState({ open: {}, order: [], motion: {}, announcement: null });
  useStorageView.getState().register('i1', group);
  useStorageView.getState().toggleItem('i1');
};
const settle = (patch: Partial<EditorState>) => act(async () => useEditorStore.setState(patch));

beforeEach(async () => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<StorageLifecycle />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('StorageLifecycle', () => {
  it('closes everything when the design is switched', async () => {
    seed();
    await settle({ designId: 'd2' });
    expect(useStorageView.getState().order).toEqual([]);
  });

  it('closes everything when the custom-design tool is left, not when it is entered', async () => {
    seed();
    await settle({ sheet: 'kitchen' });
    expect(useStorageView.getState().order).toEqual(['i1']);
    await settle({ sheet: null });
    expect(useStorageView.getState().order).toEqual([]);
  });

  it('entering presentation mode from the custom-design tool keeps the opened doors (S1-02)', async () => {
    seed();
    await settle({ sheet: 'kitchen', cameraMode: 'ORBIT', aiPhase: 'idle', modularSheet: null, presenting: false });
    await act(async () => void useEditorStore.getState().enterPresentation());
    expect(useEditorStore.getState().presenting).toBe(true);
    expect(useEditorStore.getState().sheet).toBeNull();
    expect(useStorageView.getState().order).toEqual(['i1']);
    await act(async () => useEditorStore.getState().exitPresentation());
    expect(useStorageView.getState().order).toEqual(['i1']);
    // Control: leaving the tool any other way still closes them.
    await settle({ sheet: 'kitchen' });
    await settle({ sheet: null });
    expect(useStorageView.getState().order).toEqual([]);
  });

  it('closes only auto-opened items when the module sheet closes', async () => {
    seed();
    await settle({ kitchenModule: 'i1' });
    await settle({ kitchenModule: null });
    expect(useStorageView.getState().order).toEqual(['i1']);
    useStorageView.getState().exposeZone('i1', 'b1z1');
    await settle({ kitchenModule: 'i1' });
    await settle({ kitchenModule: null });
    expect(useStorageView.getState().order).toEqual([]);
  });

  it('drops the entry of an item that left the scene', async () => {
    seed();
    expect(useStorageView.getState().motion.i1).toBeDefined();
    await settle({ scene: { ...emptyScene('r') } });
    expect(useStorageView.getState().motion.i1).toBeUndefined();
    expect(useStorageView.getState().order).toEqual([]);
  });

  it('O toggles the selected storage item, not while typing, not with a modifier', async () => {
    seed();
    useStorageView.getState().closeAll();
    useEditorStore.setState({ selectedId: 'i1' });
    const press = (init: KeyboardEventInit, target: EventTarget = window) => act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));
    await press({ key: 'o' });
    expect(useStorageView.getState().order).toEqual(['i1']);
    await press({ key: 'O' });
    expect(useStorageView.getState().order).toEqual([]);
    await press({ key: 'o', ctrlKey: true });
    expect(useStorageView.getState().order).toEqual([]);
    const input = document.createElement('input');
    document.body.append(input);
    await press({ key: 'o' }, input);
    expect(useStorageView.getState().order).toEqual([]);
    input.remove();
    useEditorStore.setState({ selectedId: 'other' });
    await press({ key: 'o' });
    expect(useStorageView.getState().order).toEqual([]);
  });
});
