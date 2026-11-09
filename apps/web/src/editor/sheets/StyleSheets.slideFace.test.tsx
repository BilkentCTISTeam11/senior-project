// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { oak } from '../surfaceProducts.fixtures';
import { RoomSheet } from './StyleSheets';

/**
 * CV2-16g1b-1c: the "Kapı & pencere" card of a SURFACE (barn) door on an INTERIOR wall adds the face choice (Bu yüz / Diğer yüz) under the stack
 * side; OUTWARD_* is face 1. Every other door is as in `StyleSheets.slideSide.test.tsx`.
 */
vi.mock('../../api/client', () => ({
  api: vi.fn(),
  isApiError: (e: unknown) => typeof e === 'object' && e !== null && 'statusCode' in e,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PID = '00000000-0000-4000-8000-0000000000b1';
const product = (slideMode: 'SURFACE' | 'POCKET' | 'IN_FRAME' | null, operation: 'SLIDING' | 'SINGLE_LEAF' = 'SLIDING'): EditorProduct => ({
  ...oak,
  id: PID,
  slug: 'p',
  name: 'Deneme kapı',
  kind: 'OBJECT',
  width: slideMode === 'SURFACE' ? 1 : 0.9,
  height: slideMode === 'SURFACE' ? 2.2 : 2.1,
  depth: 0.05,
  anchorType: 'WALL',
  variants: [],
  surface: null,
  opening: { productId: PID, openingType: 'DOOR', operation, slideMode, clearWidth: 0.9, clearHeight: 2.1, slideDepth: 0.1, stackHint: 'LEFT' },
});

const baseRoom = {
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  ceilingHeight: 2.6,
  floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
};
const outerRoom = (offset: number, swing: string) =>
  RoomDocumentSchema.parse({ ...baseRoom, openings: [{ id: 'o1', wallIndex: 0, type: 'DOOR', offset, width: 0.9, height: 2.1, swing }] });
const interiorRoom = (swing: string, offset = 1) =>
  RoomDocumentSchema.parse({
    ...baseRoom,
    openings: [],
    structures: [{ id: 'w1', kind: 'WALL', shape: 'RECT', x: 3, z: 2.5, width: 3, depth: 0.1, rotationY: 0 }],
    structureOpenings: [{ id: 'o1', structureId: 'w1', type: 'DOOR', offset, width: 0.9, height: 2.1, swing }],
  });

let root: Root;
let container: HTMLDivElement;
let catalogue: EditorProduct[] = [];
let patched: unknown[] = [];
async function mount(room: ReturnType<typeof outerRoom>, fitted: EditorProduct | null, pickerOpen = false) {
  catalogue = fitted ? [fitted] : [];
  patched = [];
  const scene = { ...emptyScene('r'), ...(fitted ? { openings: [{ openingId: 'o1', productId: fitted.id }] } : {}) };
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'd', version: 1, room, scene, products: fitted ? [fitted] : [] });
  useEditorStore.setState({ openingPickerFor: pickerOpen ? 'o1' : null, openDoors: {} });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RoomSheet tab="openings" onClose={() => {}} />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 25)); });
}
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(api).mockReset().mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    if (path.startsWith('/rooms/') && options?.method === 'PATCH') {
      patched.push(options.body);
      const body = options.body as { openings?: unknown[]; structureOpenings?: unknown[]; structures?: unknown[] };
      const room = useEditorStore.getState().room!;
      return {
        id: 'r',
        updatedAt: 'x',
        document: { ...room, openings: body.openings ?? room.openings, structureOpenings: body.structureOpenings ?? room.structureOpenings, structures: body.structures ?? room.structures },
      };
    }
    if (path.startsWith('/designs/d/opening-product'))
      return { design: { version: 2, scene: useEditorStore.getState().scene }, room: { id: 'r', updatedAt: 'x', document: useEditorStore.getState().room } };
    if (path.startsWith('/products/batch')) return catalogue;
    return { items: catalogue, page: 1, pageSize: 40, total: catalogue.length };
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const card = () => container.querySelector('[data-testid="opening-card"]')!;
const chips = () => [...card().querySelectorAll('button[aria-pressed]')].map((b) => b.textContent);
const chip = (label: string) => [...card().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });

const faceChips = () => ['Bu yüz', 'Diğer yüz'].map((label) => chip(label));

it('a barn on an interior wall shows the face choice under the stack side; face 0 is pressed for INWARD', async () => {
  await mount(interiorRoom('INWARD_LEFT'), product('SURFACE'));
  expect(card().textContent).toContain('Toplanma yönü');
  expect(card().textContent).toContain('Hangi yüzde');
  expect(chips()).toEqual(expect.arrayContaining(['Sola topla', 'Sağa topla', 'Bu yüz', 'Diğer yüz']));
  expect(chip('Bu yüz').getAttribute('aria-pressed')).toBe('true');
  expect(chip('Diğer yüz').getAttribute('aria-pressed')).toBe('false');
  expect(chip('Sola topla').getAttribute('aria-pressed')).toBe('true');
});

it.each([
  ['INWARD_LEFT', 'Bu yüz', 'Sola topla'],
  ['INWARD_RIGHT', 'Bu yüz', 'Sağa topla'],
  ['OUTWARD_LEFT', 'Diğer yüz', 'Sola topla'],
  ['OUTWARD_RIGHT', 'Diğer yüz', 'Sağa topla'],
] as const)('%s presses %s and %s (the face matrix)', async (swing, face, side) => {
  await mount(interiorRoom(swing, 1.03), product('SURFACE'));
  const [near, far] = faceChips();
  expect(near!.getAttribute('aria-pressed')).toBe(String(face === 'Bu yüz'));
  expect(far!.getAttribute('aria-pressed')).toBe(String(face === 'Diğer yüz'));
  expect(chip(side).getAttribute('aria-pressed')).toBe('true');
});

it('Diğer yüz keeps the side and saves OUTWARD_<side> on the structure opening; Bu yüz brings it back', async () => {
  await mount(interiorRoom('INWARD_RIGHT', 1.03), product('SURFACE'));
  await click(chip('Diğer yüz'));
  expect(patched).toHaveLength(1);
  const first = patched[0] as { openings: unknown[]; structureOpenings: Array<{ id: string; swing: string }> };
  expect(first.openings).toEqual([]);
  expect(first.structureOpenings).toEqual([expect.objectContaining({ id: 'o1', swing: 'OUTWARD_RIGHT' })]);
  // the store follows the response: the far face is pressed now, the near one is back one tap away
  expect(chip('Diğer yüz').getAttribute('aria-pressed')).toBe('true');
  await click(chip('Bu yüz'));
  expect((patched[1] as { structureOpenings: Array<{ swing: string }> }).structureOpenings[0]!.swing).toBe('INWARD_RIGHT');
});

it('a side chip keeps the face; the face already set saves nothing', async () => {
  await mount(interiorRoom('OUTWARD_LEFT', 1.03), product('SURFACE'));
  await click(chip('Diğer yüz'));
  expect(patched).toHaveLength(0);
  await click(chip('Sağa topla'));
  expect((patched[0] as { structureOpenings: Array<{ swing: string }> }).structureOpenings[0]!.swing).toBe('OUTWARD_RIGHT');
});

it('from NONE the near face is pressed; choosing the far face saves OUTWARD_<effective side>', async () => {
  await mount(interiorRoom('NONE', 1.03), product('SURFACE'));
  expect(chip('Bu yüz').getAttribute('aria-pressed')).toBe('true');
  await click(chip('Diğer yüz'));
  expect((patched[0] as { structureOpenings: Array<{ swing: string }> }).structureOpenings[0]!.swing).toBe('OUTWARD_LEFT');
});

it('a blocked side stays blocked on the far face, with the reason', async () => {
  // hole at 1.0 of a 3 m wall: 1.0 free on the left (needs 1.02), 1.1 on the right
  await mount(interiorRoom('OUTWARD_RIGHT', 1.0), product('SURFACE'));
  expect(chip('Sola topla').disabled).toBe(true);
  expect(chip('Sola topla').title).toContain('yeterli boş duvar yok');
  expect(chip('Sağa topla').disabled).toBe(false);
  expect(card().textContent).toContain('Kanat sola toplanamaz: yeterli boş duvar yok.');
});

it('no face choice for a barn on an outer wall, POCKET, IN_FRAME, a hinged door, a NULL-mode door or a window-less card', async () => {
  const cases: Array<[ReturnType<typeof outerRoom>, EditorProduct]> = [
    [outerRoom(2, 'INWARD_LEFT'), product('SURFACE')],
    [interiorRoom('INWARD_LEFT'), product('POCKET')],
    [interiorRoom('INWARD_LEFT'), product('IN_FRAME')],
    [interiorRoom('INWARD_LEFT'), product(null, 'SINGLE_LEAF')],
    [interiorRoom('INWARD_LEFT'), product(null)],
  ];
  for (const [room, fitted] of cases) {
    await mount(room, fitted);
    expect(card().textContent).not.toContain('Hangi yüzde');
    expect(chips()).not.toContain('Diğer yüz');
    act(() => root.unmount());
    container.remove();
  }
});
