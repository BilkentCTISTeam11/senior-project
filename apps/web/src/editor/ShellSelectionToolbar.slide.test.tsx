// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { type EditorProduct } from './editor.api';
import { ShellSelectionToolbar } from './ShellSelectionToolbar';
import { oak } from './surfaceProducts.fixtures';

/** CV2-16g1b-1b-UI: a door whose fitted product slides gets stack-side buttons instead of the hinge ones; every other door keeps today's. */
const mutateAsync = vi.fn();
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../rooms/rooms.api', () => ({ useUpdateRoom: () => ({ mutateAsync, isPending: false }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
  unobserve() {}
} as unknown as typeof ResizeObserver;

const PID = '00000000-0000-4000-8000-0000000000b1';
const slider = (slideMode: 'SURFACE' | 'POCKET' | 'IN_FRAME' | null, operation: 'SLIDING' | 'SINGLE_LEAF' = 'SLIDING'): EditorProduct => ({
  ...oak,
  id: PID,
  slug: 'p',
  name: 'Kapı',
  kind: 'OBJECT',
  width: slideMode === 'SURFACE' ? 1 : 0.9,
  height: slideMode === 'SURFACE' ? 2.2 : 2.1,
  depth: 0.05,
  anchorType: 'WALL',
  variants: [],
  surface: null,
  opening: { productId: PID, openingType: 'DOOR', operation, slideMode, clearWidth: 0.9, clearHeight: 2.1, slideDepth: 0.1, stackHint: 'LEFT' },
});

const roomOf = (offset: number, swing: 'INWARD_LEFT' | 'INWARD_RIGHT' | 'NONE' = 'INWARD_LEFT'): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset, swing }],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});

let host: HTMLDivElement;
async function mount(product: EditorProduct | null, room: RoomDocument) {
  const scene = { ...emptyScene('r'), ...(product ? { openings: [{ openingId: 'door', productId: product.id }] } : {}) };
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene, products: product ? [product] : [] });
  useEditorStore.getState().selectShell({ kind: 'opening', id: 'door' });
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
const HINGE = ['editor.shell.swingInward', 'editor.shell.swingOutward', 'editor.shell.swingNone'];

beforeEach(() => {
  mutateAsync.mockReset();
  useEditorStore.setState({ openDoors: {} });
});
afterEach(() => {
  document.body.innerHTML = '';
});

it.each(['SURFACE', 'POCKET', 'IN_FRAME'] as const)('a %s sliding door: stack-side buttons, no inward / outward / none, the group is named for the stack side', async (mode) => {
  await mount(slider(mode), roomOf(2));
  expect(host.querySelector('[role="group"]')!.getAttribute('aria-label')).toBe('editor.slideSide.title');
  expect(button('editor.slideSide.left')!.getAttribute('aria-pressed')).toBe('true');
  expect(button('editor.slideSide.right')!.getAttribute('aria-pressed')).toBe('false');
  for (const label of HINGE) expect(button(label)).toBeNull();
});

it('the pressed side follows the swing; with NONE the effective side (stackHint, else LEFT) is pressed', async () => {
  await mount(slider('POCKET'), roomOf(2, 'INWARD_RIGHT'));
  expect(button('editor.slideSide.right')!.getAttribute('aria-pressed')).toBe('true');
  expect(button('editor.slideSide.left')!.getAttribute('aria-pressed')).toBe('false');
  document.body.innerHTML = '';
  await mount(slider('POCKET'), roomOf(2, 'NONE')); // stackHint LEFT
  expect(button('editor.slideSide.left')!.getAttribute('aria-pressed')).toBe('true');
  expect(button('editor.slideSide.right')!.getAttribute('aria-pressed')).toBe('false');
  expect(button('editor.doorSwing.open')).toBeNull(); // no side, nothing to open (as for a hinged door)
  document.body.innerHTML = '';
  const right = slider('POCKET');
  await mount({ ...right, opening: { ...right.opening!, stackHint: 'RIGHT' } }, roomOf(2, 'NONE'));
  expect(button('editor.slideSide.right')!.getAttribute('aria-pressed')).toBe('true');
});

it('with NONE, pressing the (effective, pressed) side sets it: INWARD_<side> is saved', async () => {
  const room = roomOf(2, 'NONE');
  mutateAsync.mockResolvedValue({ document: { ...room, openings: [{ ...room.openings[0]!, swing: 'INWARD_LEFT' }] }, updatedAt: 'x' });
  await mount(slider('POCKET'), room);
  await act(async () => button('editor.slideSide.left')!.click());
  expect(mutateAsync.mock.calls[0]![0].input.openings).toEqual([expect.objectContaining({ swing: 'INWARD_LEFT' })]);
});

it('an OUTWARD door counts as stacking that side: it shows pressed, and pressing it saves no no-op; the other side saves INWARD', async () => {
  const room = { ...roomOf(2), openings: [{ ...roomOf(2).openings[0]!, swing: 'OUTWARD_LEFT' as const }] };
  mutateAsync.mockResolvedValue({ document: room, updatedAt: 'x' });
  await mount(slider('SURFACE'), room);
  expect(button('editor.slideSide.left')!.getAttribute('aria-pressed')).toBe('true');
  await act(async () => button('editor.slideSide.left')!.click());
  expect(mutateAsync).not.toHaveBeenCalled();
  await act(async () => button('editor.slideSide.right')!.click());
  expect(mutateAsync.mock.calls[0]![0].input.openings).toEqual([expect.objectContaining({ swing: 'INWARD_RIGHT' })]);
});

it('pressing the other side saves INWARD_<side> through the room PATCH, as the hinge buttons do', async () => {
  const room = roomOf(2);
  mutateAsync.mockResolvedValue({ document: { ...room, openings: [{ ...room.openings[0]!, swing: 'INWARD_RIGHT' }] }, updatedAt: 'x' });
  await mount(slider('SURFACE'), room);
  await act(async () => button('editor.slideSide.right')!.click());
  expect(mutateAsync).toHaveBeenCalledTimes(1);
  const input = mutateAsync.mock.calls[0]![0].input;
  expect(input.openings).toEqual([expect.objectContaining({ id: 'door', swing: 'INWARD_RIGHT' })]);
  expect(useEditorStore.getState().room!.openings[0]!.swing).toBe('INWARD_RIGHT');
  // The pressed side is the one that now stacks.
  expect(button('editor.slideSide.right')!.getAttribute('aria-pressed')).toBe('true');
});

it('pressing the side that is already set saves nothing', async () => {
  await mount(slider('SURFACE'), roomOf(2));
  await act(async () => button('editor.slideSide.left')!.click());
  expect(mutateAsync).not.toHaveBeenCalled();
});

it('a side with no free wall for the leaf is unavailable with the reason, and pressing it saves nothing', async () => {
  // Barn leaf 1.0 m: 1.0 m from the left end leaves 1.0 m, short of 1.02.
  await mount(slider('SURFACE'), roomOf(1.0, 'INWARD_RIGHT'));
  const left = button('editor.slideSide.left')!;
  expect(left.getAttribute('aria-disabled')).toBe('true');
  expect(left.getAttribute('title')).toBe('editor.openingNoStackSpace');
  expect(button('editor.slideSide.right')!.getAttribute('aria-disabled')).toBeNull();
  await act(async () => left.click());
  expect(mutateAsync).not.toHaveBeenCalled();
});

it('an in-frame (sürme) door never blocks a side for space', async () => {
  await mount(slider('IN_FRAME'), roomOf(0.1));
  expect(button('editor.slideSide.left')!.getAttribute('aria-disabled')).toBeNull();
  expect(button('editor.slideSide.right')!.getAttribute('aria-disabled')).toBeNull();
});

it('the aç/kapat button stays for a sliding door and toggles the open flag that drives the slide animation', async () => {
  await mount(slider('SURFACE'), roomOf(2));
  expect(useEditorStore.getState().openDoors.door).toBeUndefined();
  await act(async () => button('editor.doorSwing.open')!.click());
  expect(useEditorStore.getState().openDoors.door).toBe(true);
  expect(button('editor.doorSwing.close')).not.toBeNull();
  await act(async () => button('editor.doorSwing.close')!.click());
  expect(useEditorStore.getState().openDoors.door).toBeUndefined();
});

it('a hinged door keeps the three hinge buttons and no stack-side buttons', async () => {
  await mount(slider(null, 'SINGLE_LEAF'), roomOf(2));
  expect(host.querySelector('[role="group"]')!.getAttribute('aria-label')).toBe('editor.doorSwing.title');
  for (const label of HINGE) expect(button(label)).not.toBeNull();
  expect(button('editor.slideSide.left')).toBeNull();
  expect(button('editor.slideSide.right')).toBeNull();
});

it('a door with no product keeps the hinge buttons', async () => {
  await mount(null, roomOf(2));
  for (const label of HINGE) expect(button(label)).not.toBeNull();
  expect(button('editor.slideSide.left')).toBeNull();
});

it('a SLIDING product with no slide mode still swings, so it keeps the hinge buttons (live products are unchanged)', async () => {
  await mount(slider(null), roomOf(2));
  for (const label of HINGE) expect(button(label)).not.toBeNull();
  expect(button('editor.slideSide.left')).toBeNull();
});
