// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { StorageLifecycle } from './StorageLifecycle';
import { useStorageView } from './storageView.store';

vi.mock('../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
const group = [{ key: 'g', kind: 'HINGE' as const, partKeys: [], zones: ['b1z1'] }];
const seed = (scene = emptyScene('r')) => {
  useEditorStore.setState({ designId: 'd1', sheet: null, kitchenModule: null, scene });
  useStorageView.setState({ open: {}, order: [], motion: {}, announcement: null });
  useStorageView.getState().register('i1', group);
  useStorageView.getState().toggleItem('i1');
};
const settle = (patch: Parameters<typeof useEditorStore.setState>[0]) => act(async () => useEditorStore.setState(patch));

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
});
