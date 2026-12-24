// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { ShellSelectionToolbar } from './ShellSelectionToolbar';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../rooms/rooms.api', () => ({ useUpdateRoom: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
  unobserve() {}
} as unknown as typeof ResizeObserver;

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' }],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

let host: HTMLDivElement;
async function render() {
  host = document.createElement('div');
  document.body.append(host);
  await act(async () =>
    createRoot(host).render(
      <QueryClientProvider client={new QueryClient()}>
        <ShellSelectionToolbar />
      </QueryClientProvider>,
    ),
  );
}
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

beforeEach(() => {
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: emptyScene('r'), products: [] });
});
afterEach(() => {
  document.body.innerHTML = '';
});

it('a door toolbar: a named toolbar, a swing group with a visible pressed state, a plain open/close action, Sil and Seçimi bırak', async () => {
  useEditorStore.getState().selectShell({ kind: 'opening', id: 'door' });
  await render();
  expect(host.querySelector('[role="toolbar"]')!.getAttribute('aria-label')).toBe('editor.shell.toolbar');
  const group = host.querySelector('[role="group"]')!;
  expect(group.getAttribute('aria-label')).toBe('editor.doorSwing.title');
  const inward = button('editor.shell.swingInward')!;
  expect(group.contains(inward)).toBe(true);
  expect(inward.getAttribute('aria-pressed')).toBe('true');
  expect(inward.className).toContain('bg-ink-200');
  expect(button('editor.shell.swingOutward')!.className).not.toContain('bg-ink-200');
  expect(button('editor.doorSwing.open')!.hasAttribute('aria-pressed')).toBe(false);
  expect(button('common.delete')).not.toBeNull();

  // Sil asks first; meanwhile the swing and Sil are unavailable (one busy state).
  await act(async () => button('common.delete')!.click());
  expect(useEditorStore.getState().openingDeleteTarget).toBe('door');
  expect(button('editor.shell.swingOutward')!.getAttribute('aria-disabled')).toBe('true');
  expect(button('common.delete')!.className).toContain('opacity-50');
  await act(async () => useEditorStore.getState().cancelRemoveOpening());

  await act(async () => button('editor.shell.deselect')!.click());
  expect(useEditorStore.getState().selectedShell).toBeNull();
  expect(useEditorStore.getState().shellNotice).toMatchObject({ key: 'editor.shell.deselected' });
});

it('a wall toolbar marks "Kapı ekle" with a plus so it differs from the door state icon', async () => {
  useEditorStore.getState().selectShell({ kind: 'wall', index: 0 });
  await render();
  expect(button('editor.shell.addDoor')!.querySelectorAll('svg')).toHaveLength(2);
  expect(button('editor.shell.addWindow')!.querySelectorAll('svg')).toHaveLength(2);
  expect(button('editor.shell.material')).not.toBeNull();
});

it('a second add from a wall toolbar leads to the unconfirmed door instead of leaving it behind (GENEL-08)', async () => {
  useEditorStore.getState().selectShell({ kind: 'wall', index: 1 });
  await render();
  await act(async () => button('editor.shell.addDoor')!.click());
  const first = useEditorStore.getState().draftOpeningId;
  expect(first).not.toBeNull();
  await act(async () => useEditorStore.getState().openSheet(null));
  for (const [index, label] of [[2, 'editor.shell.addWindow'], [1, 'editor.shell.addDoor']] as const) {
    await act(async () => useEditorStore.getState().selectShell({ kind: 'wall', index }));
    await act(async () => button(label)!.click());
    const state = useEditorStore.getState();
    expect(state.room!.openings.map((o) => o.id)).toEqual(['door', first]);
    expect(state).toMatchObject({ draftOpeningId: first, sheet: 'openings', activeOpeningId: first, openingPickFailed: false });
    await act(async () => useEditorStore.getState().openSheet(null));
  }
});

it('addendum D / 60-F: a ceiling toolbar names the ceiling; Malzeme opens the wall sheet on Tavan and keeps it selected', async () => {
  useEditorStore.getState().selectShell({ kind: 'ceiling' });
  await render();
  expect(host.querySelector('[data-testid="shell-selection-label"]')!.textContent).toBe('editor.shell.ceiling');
  expect(button('common.delete')).toBeNull();
  expect(button('editor.shell.deselect')).not.toBeNull();
  await act(async () => button('editor.shell.material')!.click());
  expect(useEditorStore.getState()).toMatchObject({
    sheet: 'wall',
    wallTarget: 'ceiling',
    selectedShell: { kind: 'ceiling' },
  });
});
