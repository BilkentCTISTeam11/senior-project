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
    // 60-A: Escape with focus on the phone sheet's height handle closes the sheet too.
    act(() => useEditorStore.setState({ sheet: 'catalog' }));
    const handle = host.querySelector<HTMLElement>('[role="slider"]')!;
    handle.focus();
    act(() => handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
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

it('Ctrl/Cmd+D duplicates the selected item and keeps the browser bookmark shortcut away', () => {
  const duplicateItem = vi.fn(() => ({ ok: true as const, value: 'copy' }));
  useEditorStore.setState({
    selectedId: 'item',
    sheet: null,
    readOnly: false,
    dragging: false,
    surfacePick: null,
    deleteTarget: null,
    wallPick: false,
    cameraMode: 'ORBIT',
    duplicateItem,
  });
  const press = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true, ...init });
    editorKeydown(event, vi.fn());
    return event;
  };
  // The plan limit is read by the store action itself (`placementLimit`), not passed by the shortcut.
  expect(press({ ctrlKey: true }).defaultPrevented).toBe(true);
  expect(duplicateItem).toHaveBeenLastCalledWith('item');
  expect(press({ metaKey: true }).defaultPrevented).toBe(true);
  expect(duplicateItem).toHaveBeenCalledTimes(2);
  expect(press({}).defaultPrevented).toBe(false);
  expect(duplicateItem).toHaveBeenCalledTimes(2);
  useEditorStore.setState({ selectedId: null });
  press({ ctrlKey: true });
  expect(duplicateItem).toHaveBeenCalledTimes(2);
});

it('58-C: Delete on a selected door/window asks to confirm; never with a sheet open; a wall, the floor or a structure say why; Esc deselects and announces', () => {
  useEditorStore.setState({
    readOnly: false,
    dragging: false,
    surfacePick: null,
    deleteTarget: null,
    wallPick: false,
    cameraMode: 'ORBIT',
    sheet: null,
    selectedId: null,
    selectedCapturedId: null,
    selectedShell: { kind: 'opening', id: 'door' },
    draftOpeningId: null,
    openingRemoveRequest: null,
    openingDeleteTarget: null,
    placementNotice: null,
    room: {
      schemaVersion: 1,
      source: 'CONFIGURATOR_RECT',
      originClass: 'C',
      floorPolygon: rectangularRoomPolygon(8, 8),
      ceilingHeight: 3,
      openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' }],
      capturedObjects: [],
      raisedAreas: [],
      ceilingAreas: [],
    },
  });
  const press = (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
    editorKeydown(event, vi.fn());
    return event;
  };
  // With a panel open the key belongs to the panel.
  useEditorStore.setState({ sheet: 'catalog' });
  press('Delete');
  expect(useEditorStore.getState().openingDeleteTarget).toBeNull();
  useEditorStore.setState({ sheet: null });
  expect(press('Delete').defaultPrevented).toBe(true);
  // Only the confirmation is asked for; nothing is removed yet, and the dialog then owns the keys.
  expect(useEditorStore.getState()).toMatchObject({ openingDeleteTarget: 'door', openingRemoveRequest: null });
  press('Escape');
  expect(useEditorStore.getState().selectedShell).toEqual({ kind: 'opening', id: 'door' });
  useEditorStore.getState().cancelRemoveOpening();
  for (const [selectedShell, notice] of [
    [{ kind: 'wall', index: 1 }, 'editor.shell.cannotDelete.wall'],
    [{ kind: 'floor' }, 'editor.shell.cannotDelete.floor'],
    [{ kind: 'ceiling' }, 'editor.shell.cannotDelete.ceiling'],
    [{ kind: 'structure', id: 'col' }, 'editor.shell.cannotDelete.structure'],
  ] as const) {
    useEditorStore.setState({ selectedShell, placementNotice: null });
    press('Backspace');
    press('r');
    press('d', { ctrlKey: true });
    expect(useEditorStore.getState()).toMatchObject({ openingDeleteTarget: null, selectedShell, placementNotice: notice });
  }
  press('Escape');
  expect(useEditorStore.getState().selectedShell).toBeNull();
  expect(useEditorStore.getState().shellNotice).toMatchObject({ key: 'editor.shell.deselected' });
});

it('Ctrl+Y and Ctrl/Cmd+Shift+Z redo; Ctrl+Y never fires while typing in an input', () => {
  const previous = emptyScene('r');
  const current = { ...previous, floor: { key: 'floor/other' } };
  const base = {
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
    products: {},
    past: [] as typeof previous[],
    future: [] as typeof previous[],
    surfacePick: null,
    deleteTarget: null,
    openingDeleteTarget: null,
    wallPick: false,
    cameraMode: 'ORBIT' as const,
    sheet: null,
    selectedId: null,
    readOnly: false,
    dragging: false,
  };
  const press = (init: KeyboardEventInit, target?: HTMLElement) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    if (target) Object.defineProperty(event, 'target', { value: target });
    editorKeydown(event, vi.fn());
    return event;
  };
  // Ctrl+Y redoes.
  useEditorStore.setState({ ...base, scene: previous, future: [current] } as never);
  expect(press({ key: 'y', ctrlKey: true }).defaultPrevented).toBe(true);
  expect(useEditorStore.getState().scene).toBe(current);
  // Ctrl+Shift+Z still redoes.
  useEditorStore.setState({ ...base, scene: previous, future: [current] } as never);
  expect(press({ key: 'Z', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
  expect(useEditorStore.getState().scene).toBe(current);
  // Cmd+Shift+Z redoes on macOS.
  useEditorStore.setState({ ...base, scene: previous, future: [current] } as never);
  expect(press({ key: 'Z', metaKey: true, shiftKey: true }).defaultPrevented).toBe(true);
  expect(useEditorStore.getState().scene).toBe(current);
  // Ctrl+Z still undoes.
  useEditorStore.setState({ ...base, scene: current, past: [previous], future: [] } as never);
  expect(press({ key: 'z', ctrlKey: true }).defaultPrevented).toBe(true);
  expect(useEditorStore.getState().scene).toBe(previous);
  // Typing in an input: no redo, the key keeps its native meaning.
  const input = document.createElement('input');
  document.body.append(input);
  try {
    useEditorStore.setState({ ...base, scene: previous, future: [current] } as never);
    expect(press({ key: 'y', ctrlKey: true }, input).defaultPrevented).toBe(false);
    expect(useEditorStore.getState().scene).toBe(previous);
  } finally {
    input.remove();
  }
});
