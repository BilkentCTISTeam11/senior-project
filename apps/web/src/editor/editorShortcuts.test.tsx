// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { editorKeydown } from './editorShortcuts';
import { useEditorStore } from './editor.store';
import { Sheet } from './sheets/Sheet';
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.restoreAllMocks());
it('allows Escape, undo and save with a non-modal sheet focused; modal confirmation keeps its keys', () => {
  const previous = emptyScene('r');
  const current = { ...previous, floor: { key: 'floor/other' } };
  useEditorStore.setState({
    room: {
      schemaVersion: 1,
      source: 'CONFIGURATOR_RECT',
      originClass: 'C',
      floorPolygon: rectangularRoomPolygon(8, 8),
      ceilingHeight: 3,
      openings: [],
      capturedObjects: [],
      raisedAreas: [],
      ceilingAreas: [],
    },
    scene: current,
    products: {},
    past: [previous],
    future: [],
    surfacePick: null,
    deleteTarget: null,
    cameraMode: 'ORBIT',
    sheet: 'catalog',
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const save = vi.fn();
  const listener = (event: KeyboardEvent) => editorKeydown(event, save);
  window.addEventListener('keydown', listener);
  try {
    act(() =>
      root.render(
        <Sheet title="Catalog" onClose={() => useEditorStore.getState().openSheet(null)}>
          <p>Contents</p>
        </Sheet>,
      ),
    );
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    act(() =>
      dialog.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(useEditorStore.getState().scene).toBe(previous);
    act(() =>
      dialog.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(save).toHaveBeenCalledOnce();
    dialog.setAttribute('aria-modal', 'true');
    act(() => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(useEditorStore.getState().sheet).toBe('catalog');
    dialog.removeAttribute('aria-modal');
    act(() => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(useEditorStore.getState().sheet).toBeNull();
  } finally {
    window.removeEventListener('keydown', listener);
    act(() => root.unmount());
    host.remove();
  }
});

it('Delete, Backspace and R act only when the body or canvas has focus, not a button', () => {
  const requestRemoveItem = vi.fn();
  const rotateItem = vi.fn();
  useEditorStore.setState({
    scene: emptyScene('r'),
    selectedId: 'item-1',
    dragging: false,
    readOnly: false,
    surfacePick: null,
    deleteTarget: null,
    wallPick: false,
    cameraMode: 'ORBIT',
    requestRemoveItem,
    rotateItem,
  } as never);
  const button = document.createElement('button');
  const canvas = document.createElement('canvas');
  document.body.append(button, canvas);
  const press = (target: HTMLElement, key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'target', { value: target });
    editorKeydown(event, vi.fn());
  };
  try {
    for (const key of ['Delete', 'Backspace', 'r']) press(button, key);
    expect(requestRemoveItem).not.toHaveBeenCalled();
    expect(rotateItem).not.toHaveBeenCalled();
    press(document.body, 'Delete');
    press(canvas, 'Backspace');
    expect(requestRemoveItem).toHaveBeenCalledTimes(2);
    press(canvas, 'r');
    expect(rotateItem).toHaveBeenCalledOnce();
  } finally {
    button.remove();
    canvas.remove();
  }
});
