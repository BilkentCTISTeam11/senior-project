// @vitest-environment jsdom
import { act, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import type * as ReactI18next from 'react-i18next';
import { useAiPanelStore } from './ai-panel/ai-panel.store';
import { useEditorStore } from './editor.store';
import { useEditorDeepLink } from './useEditorDeepLink';
import { RoomSheet } from './sheets/StyleSheets';
import { FloorPlanView } from './FloorPlanView';
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  ceilingHeight: 3,
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ],
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', offset: 1, width: 1, height: 2 }],
  structures: [
    {
      id: 'column',
      kind: 'COLUMN',
      shape: 'RECT',
      x: 2,
      z: 2,
      width: 0.2,
      depth: 0.2,
      rotationY: 0,
    },
  ],
  capturedObjects: [
    {
      id: 'sofa',
      category: 'seating.sofa',
      width: 1,
      depth: 1,
      height: 1,
      position: { x: 2, y: 0, z: 2 },
      rotationY: 0,
    },
  ],
});
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let search = '';
let setLoaded: (loaded: boolean) => void;
function Harness() {
  const [loaded, updateLoaded] = useState(false);
  useLayoutEffect(() => {
    setLoaded = updateLoaded;
  }, []);
  useEditorDeepLink('d', loaded);
  const location = useLocation();
  useLayoutEffect(() => {
    search = location.search;
  }, [location.search]);
  return null;
}
function mount(query: string, content = <Harness />) {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[`/editor/d?${query}`]}>{content}</MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'r',
    name: 'Room',
    version: 1,
    room,
    scene: emptyScene('r'),
    products: [],
  });
  useEditorStore.getState().openSheet(null);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});
it.each([
  ['dimensions', 'room', '', null],
  ['openings', 'openings', 'door', 'activeOpeningId'],
  ['structures', 'structures', 'column', 'activeStructureId'],
  ['dimensions', 'room', 'sofa', 'selectedCapturedId'],
] as const)(
  'loads %s/%s only after room load then consumes the link once',
  (panel, sheet, focus, key) => {
    mount(`panel=${panel}&focus=${focus}&keep=1`);
    expect(useEditorStore.getState().sheet).toBeNull();
    act(() => setLoaded(true));
    expect(useEditorStore.getState().sheet).toBe(sheet);
    if (key) expect(useEditorStore.getState()[key]).toBe(focus);
    expect(search).toBe('?keep=1');
    act(() => {
      useEditorStore.getState().openSheet(null);
      setLoaded(false);
    });
    act(() => setLoaded(true));
    expect(useEditorStore.getState().sheet).toBeNull();
  },
);
it('ignores unknown panel and missing focus; place takes precedence over both', () => {
  mount('panel=unknown&focus=missing');
  act(() => setLoaded(true));
  expect(useEditorStore.getState()).toMatchObject({
    sheet: null,
    activeOpeningId: null,
    selectedCapturedId: null,
  });
  act(() => root.unmount());
  root = createRoot(host);
  mount('place=product&panel=openings&focus=door');
  act(() => setLoaded(true));
  expect(useEditorStore.getState()).toMatchObject({ sheet: null, activeOpeningId: null });
});
it('focused opening scrolls its marked card into view and has a distinct plan outline', () => {
  act(() => useEditorStore.getState().setActiveOpening('door'));
  mount(
    '',
    <>
      <RoomSheet tab="openings" onClose={() => {}} />
      <FloorPlanView />
    </>,
  );
  const card = host.querySelector('[data-testid="opening-card"]')!;
  expect(card.getAttribute('aria-current')).toBe('true');
  expect(card.textContent).toContain('✓');
  expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  expect(host.querySelector('[data-testid="opening-plan"]')!.getAttribute('data-selected')).toBe(
    'true',
  );
  expect(host.querySelector('[data-testid="opening-plan"] line[stroke-dasharray]')).not.toBeNull();
});

it('opens the unified proposal view for panel=ai and consumes the deep link once', () => {
  useAiPanelStore.getState().show('home');
  mount('panel=ai&keep=1');
  act(() => setLoaded(true));
  expect(useEditorStore.getState().sheet).toBe('ai');
  expect(useAiPanelStore.getState().view).toBe('proposal');
  expect(search).toBe('?keep=1');
});
