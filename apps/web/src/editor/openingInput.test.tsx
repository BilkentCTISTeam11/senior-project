// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type RoomOpening } from '@keyif/scene-schema';
import type * as ApiClient from '../api/client';
import type * as ReactI18next from 'react-i18next';
import { api } from '../api/client';
import { useEditorStore } from './editor.store';
import { toOpeningInput } from './openingInput';
import { RoomSheet } from './sheets/StyleSheets';

vi.mock('../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base: RoomOpening = {
  id: 'o1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'NONE',
};

describe('toOpeningInput (P3-2f §3.4)', () => {
  it('sends a kind that fits the type and never sends captureConfidence', () => {
    const input = toOpeningInput({ ...base, kind: 'SLIDING_DOOR', captureConfidence: 'low' });
    expect(input).toEqual({ ...base, kind: 'SLIDING_DOOR' });
    expect(input).not.toHaveProperty('captureConfidence');
  });

  it('omits a missing kind and one that no longer fits the type (the API keep rule decides)', () => {
    expect(toOpeningInput(base)).not.toHaveProperty('kind');
    const retyped = toOpeningInput({ ...base, type: 'WINDOW', sillHeight: 0.9, kind: 'SLIDING_DOOR' });
    expect(retyped).not.toHaveProperty('kind');
    expect(retyped.type).toBe('WINDOW');
    expect(toOpeningInput({ ...base, type: 'WINDOW', kind: 'FOLDING_GLAZING' }).kind).toBe('FOLDING_GLAZING');
  });
});

describe('openings sheet', () => {
  let root: Root;
  let host: HTMLDivElement;
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.7,
    floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
    openings: [
      { ...base, id: 'slide', kind: 'SLIDING_DOOR', captureConfidence: 'medium' },
      { ...base, id: 'win', type: 'WINDOW', wallIndex: 1, sillHeight: 0.9, height: 1.2, kind: 'PASSAGE', captureConfidence: 'low' },
      { ...base, id: 'plain', wallIndex: 2 },
    ],
    capturedObjects: [],
  });

  beforeEach(() => {
    // The room PATCH answers with the room; product listings of the per-opening picker answer empty.
    vi.mocked(api).mockReset().mockImplementation(async (path: string) =>
      path === '/rooms/r' ? { id: 'r', document: room, updatedAt: '2026-10-31T00:00:00Z' } : { items: [], nextCursor: null });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'Room', version: 1, room, scene: emptyScene('r'), products: [] });
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <RoomSheet tab="openings" onClose={() => {}} />
        </QueryClientProvider>,
      ),
    );
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  const titles = () => [...host.querySelectorAll('[data-testid="opening-card"] p.font-semibold')].map((p) => p.textContent);

  it('titles a card with the kind label when a fitting kind is set, else with the type label', () => {
    const [slide, win, plain] = titles();
    expect(slide).toContain('editor.openingKinds.SLIDING_DOOR');
    // A stored kind that does not fit its type is ignored at read time: the card falls back to the type label.
    expect(win).toContain('editor.openingTypes.WINDOW');
    expect(win).not.toContain('openingKinds');
    expect(plain).toContain('editor.openingTypes.DOOR');
    expect(plain).not.toContain('openingKinds');
  });

  it('a save from the sheet sends kinds through toOpeningInput, without confidence', async () => {
    const remove = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="opening-card"] button[aria-label="editor.removeOpening"]')];
    expect(remove).toHaveLength(3);
    await act(async () => {
      remove[2]!.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const patch = vi.mocked(api).mock.calls.find(([path, options]) => path === '/rooms/r' && options?.method === 'PATCH');
    const body = patch![1]?.body as { openings: Record<string, unknown>[] };
    expect(body.openings.map((o) => [o.id, o.kind])).toEqual([['slide', 'SLIDING_DOOR'], ['win', undefined]]);
    expect(body.openings.every((o) => !('captureConfidence' in o))).toBe(true);
  });
});
