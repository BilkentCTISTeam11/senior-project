// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, type RoomStructure } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { StructuresTab } from './StructuresTab';

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: vi.fn(),
}));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const saved: RoomView = {
  designCount: 0,
  id: 'r1',
  name: 'Room',
  source: 'CONFIGURATOR_RECT',
  area: 20,
  ceilingHeight: 2.7,
  updatedAt: '2026-10-30T00:00:00Z',
  document: {
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: [
      [0, 0],
      [5, 0],
      [5, 4],
      [0, 4],
    ],
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
  },
};
let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const button = (text: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
beforeEach(() => {
  vi.mocked(api).mockReset();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  useEditorStore.setState({
    roomId: saved.id,
    room: saved.document,
    scene: emptyScene(saved.id),
    activeStructureId: null,
  });
  qc = new QueryClient();
  qc.setQueryData(['room', saved.id], saved);
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc}>
        <StructuresTab />
      </QueryClientProvider>,
    );
  });
});
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('a new card follows the id the server gives the saved structure (CV3-01a rule 9)', async () => {
  // The server keeps no client id for a new structure: it answers with its own.
  vi.mocked(api).mockImplementation(async (_path, options) => {
    const sent = (options?.body as { structures: RoomStructure[] }).structures;
    return {
      ...saved,
      updatedAt: '2026-10-30T00:00:01Z',
      document: { ...saved.document, structures: sent.map((s) => ({ ...s, id: 'server-id' })) },
    };
  });
  act(() => button('editor.structures.addColumn').click());
  const clientId = useEditorStore.getState().activeStructureId;
  expect(clientId).toBeTruthy();
  expect(container.textContent).toContain('editor.structures.unsaved');
  act(() => button('editor.structures.addToRoom').click());
  await flush();
  const body = vi.mocked(api).mock.calls[0]![1]?.body as { structures: RoomStructure[] };
  expect(body.structures[0]!.id).toBe(clientId);
  expect(useEditorStore.getState().room!.structures![0]!.id).toBe('server-id');
  expect(useEditorStore.getState().activeStructureId).toBe('server-id');
  expect(container.textContent).not.toContain('editor.structures.unsaved');
  const cards = container.querySelectorAll('[data-testid="structure-card"]');
  expect(cards).toHaveLength(1);
  // The success message shows in the saved card, not in the panel-level slot for removed cards.
  expect(cards[0]!.textContent).toContain('editor.structures.saved');
});

it('PRO-V2-14: a 3 mm move is saved, an untouched card is not, and the other numbers go back as stored', async () => {
  const column: RoomStructure = { id: 'c', kind: 'COLUMN', shape: 'RECT', x: 1.2, z: 0.807, width: 0.303, depth: 0.498, rotationY: 0.3 };
  act(() => useEditorStore.setState({ room: { ...saved.document, structures: [column] } }));
  vi.mocked(api).mockImplementation(async (_path, options) => ({
    ...saved, document: { ...saved.document, structures: (options?.body as { structures: RoomStructure[] }).structures },
  }));
  expect((button('editor.structures.save') as HTMLButtonElement).disabled).toBe(true);
  const x = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].find((i) => i.value === '120')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(x, '120.3');
    x.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => button('editor.structures.save').click());
  await flush();
  const { structures } = vi.mocked(api).mock.calls[0]![1]?.body as { structures: RoomStructure[] };
  expect(structures).toEqual([{ ...column, x: 1.203 }]);
});

it('PRO-V2-14: switching a stored wall between "from a wall" and "free" leaves nothing to save', () => {
  // 2.1 mm off the room wall it is attached to.
  const wall: RoomStructure = { id: 'w', kind: 'WALL', shape: 'RECT', x: 1.4, z: 0.7521, width: 1.5, depth: 0.1, rotationY: -Math.PI / 2 };
  act(() => useEditorStore.setState({ room: { ...saved.document, structures: [wall] } }));
  for (const placement of ['free', 'attached']) {
    act(() => button(`editor.structures.placements.${placement}`).click());
    expect((button('editor.structures.save') as HTMLButtonElement).disabled).toBe(true);
    expect(useEditorStore.getState().structureDrafts).toEqual([wall]);
  }
});
