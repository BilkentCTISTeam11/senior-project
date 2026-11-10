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

/**
 * CV2-16g1b-1c: the face choice ("Bu yüz" / "Diğer yüz") of a SURFACE (barn) door on an INTERIOR wall, next to the stack-side buttons. OUTWARD_* is
 * face 1; the face is kept when the side changes, the side is kept when the face changes. Every other door is as in `ShellSelectionToolbar.slide.test.tsx`.
 */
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

type Swing = 'INWARD_LEFT' | 'INWARD_RIGHT' | 'OUTWARD_LEFT' | 'OUTWARD_RIGHT' | 'NONE';
/** An interior wall x 0.5..4.5 at z 2 holding the door `door` (0.9 wide at `offset`); `outer` puts the same door in the room's wall 0 instead. */
const roomOf = (offset: number, swing: Swing = 'INWARD_LEFT', outer = false): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: outer ? [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset, swing }] : [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 4, depth: 0.1, rotationY: 0 }],
  structureOpenings: outer ? [] : [{ id: 'door', structureId: 'iw', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset, swing }],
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
const FACE = ['editor.slideFace.near', 'editor.slideFace.far'];

beforeEach(() => {
  mutateAsync.mockReset();
  useEditorStore.setState({ openDoors: {} });
});
afterEach(() => {
  document.body.innerHTML = '';
});
const pressed = (label: string) => button(label)!.getAttribute('aria-pressed');
const savedSwing = () => mutateAsync.mock.calls[0]![0].input.structureOpenings[0].swing;
const echo = (room: RoomDocument, swing: Swing) =>
  mutateAsync.mockResolvedValue({ document: { ...room, structureOpenings: [{ ...room.structureOpenings![0]!, swing }] }, updatedAt: 'x' });

it('a SURFACE door on an interior wall shows the face choice next to the stack side; the groups are named', async () => {
  await mount(slider('SURFACE'), roomOf(1.5));
  const groups = [...host.querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-label'));
  expect(groups).toEqual(['editor.slideSide.title', 'editor.slideFace.title']);
  expect(pressed('editor.slideFace.near')).toBe('true');
  expect(pressed('editor.slideFace.far')).toBe('false');
  expect(pressed('editor.slideSide.left')).toBe('true');
});

// The stack-side labels are what a viewer at the face the leaf hangs on calls the side: on face 1 they are the stored (face 0) side's opposite.
it.each([
  ['INWARD_LEFT', 'near', 'left'],
  ['INWARD_RIGHT', 'near', 'right'],
  ['OUTWARD_LEFT', 'far', 'right'],
  ['OUTWARD_RIGHT', 'far', 'left'],
] as const)('%s: face %s is pressed and the side button labelled %s (viewer-relative on face 1)', async (swing, face, label) => {
  await mount(slider('SURFACE'), roomOf(1.5, swing));
  for (const f of ['near', 'far'] as const) expect(pressed(`editor.slideFace.${f}`)).toBe(String(f === face));
  for (const s of ['left', 'right'] as const) expect(pressed(`editor.slideSide.${s}`)).toBe(String(s === label));
});

it('NONE: no face is pressed (none is chosen yet); either press saves, the near face as INWARD_<effective side>, the far face as OUTWARD_<effective side>', async () => {
  const room = roomOf(1.5, 'NONE');
  echo(room, 'INWARD_LEFT');
  await mount(slider('SURFACE'), room);
  expect(pressed('editor.slideFace.near')).toBe('false');
  expect(pressed('editor.slideFace.far')).toBe('false');
  await act(async () => button('editor.slideFace.near')!.click());
  expect(savedSwing()).toBe('INWARD_LEFT');
  mutateAsync.mockReset();
  echo(room, 'OUTWARD_LEFT');
  await act(async () => button('editor.slideFace.far')!.click());
  expect(savedSwing()).toBe('OUTWARD_LEFT');
});

it('one rule for the face buttons: a button is pressed exactly when pressing it saves nothing', async () => {
  for (const swing of ['NONE', 'INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'] as const)
    for (const face of ['near', 'far'] as const) {
      mutateAsync.mockReset();
      document.body.innerHTML = '';
      const room = roomOf(1.5, swing);
      echo(room, 'INWARD_LEFT');
      await mount(slider('SURFACE'), room);
      const isPressed = pressed(`editor.slideFace.${face}`) === 'true';
      await act(async () => button(`editor.slideFace.${face}`)!.click());
      expect(mutateAsync.mock.calls.length === 0, `${swing}/${face}`).toBe(isPressed);
    }
});

it('"Diğer yüz" keeps the side: INWARD_RIGHT -> OUTWARD_RIGHT, INWARD_LEFT -> OUTWARD_LEFT, saved through the room PATCH on the structure opening', async () => {
  for (const [from, to] of [['INWARD_RIGHT', 'OUTWARD_RIGHT'], ['INWARD_LEFT', 'OUTWARD_LEFT']] as const) {
    mutateAsync.mockReset();
    document.body.innerHTML = '';
    const room = roomOf(1.5, from);
    echo(room, to);
    await mount(slider('SURFACE'), room);
    await act(async () => button('editor.slideFace.far')!.click());
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    const input = mutateAsync.mock.calls[0]![0].input;
    expect(input.openings).toEqual([]);
    expect(input.structureOpenings).toEqual([expect.objectContaining({ id: 'door', structureId: 'iw', swing: to })]);
    expect(useEditorStore.getState().room!.structureOpenings![0]!.swing).toBe(to);
    expect(pressed('editor.slideFace.far')).toBe('true');
  }
});

it('"Bu yüz" brings an OUTWARD door back to INWARD_<same side>; the face already set saves nothing', async () => {
  const room = roomOf(1.5, 'OUTWARD_RIGHT');
  echo(room, 'INWARD_RIGHT');
  await mount(slider('SURFACE'), room);
  await act(async () => button('editor.slideFace.far')!.click());
  expect(mutateAsync).not.toHaveBeenCalled();
  await act(async () => button('editor.slideFace.near')!.click());
  expect(savedSwing()).toBe('INWARD_RIGHT');
});

it('a side button keeps the face (OUTWARD_LEFT -> OUTWARD_RIGHT, INWARD_LEFT -> INWARD_RIGHT); the side already set saves nothing', async () => {
  // On face 1 the stored LEFT is what the viewer calls "Sağa topla": that button is the pressed one, "Sola topla" saves the stored RIGHT.
  const room = roomOf(1.5, 'OUTWARD_LEFT');
  echo(room, 'OUTWARD_RIGHT');
  await mount(slider('SURFACE'), room);
  expect(pressed('editor.slideSide.right')).toBe('true');
  await act(async () => button('editor.slideSide.right')!.click());
  expect(mutateAsync).not.toHaveBeenCalled();
  await act(async () => button('editor.slideSide.left')!.click());
  expect(savedSwing()).toBe('OUTWARD_RIGHT');
  mutateAsync.mockReset();
  document.body.innerHTML = '';
  const inward = roomOf(1.5, 'INWARD_LEFT');
  echo(inward, 'INWARD_RIGHT');
  await mount(slider('SURFACE'), inward);
  await act(async () => button('editor.slideSide.right')!.click());
  expect(savedSwing()).toBe('INWARD_RIGHT');
});

it('a side with no free wall stays blocked on face 1 too (the run is along the wall), under the viewer-relative label, and nothing is saved', async () => {
  // hole at 0.5 of a 4 m wall: 0.5 m free on the stored LEFT. On face 1 the viewer calls that side "Sağa topla".
  const room = roomOf(0.5, 'OUTWARD_RIGHT');
  await mount(slider('SURFACE'), room);
  const blocked = button('editor.slideSide.right')!;
  expect(blocked.getAttribute('aria-disabled')).toBe('true');
  expect(blocked.getAttribute('title')).toBe('editor.openingNoStackSpace');
  expect(button('editor.slideSide.left')!.getAttribute('aria-disabled')).toBeNull();
  await act(async () => blocked.click());
  expect(mutateAsync).not.toHaveBeenCalled();
});

it('the open / close button stays for a door with a side, on either face', async () => {
  await mount(slider('SURFACE'), roomOf(1.5, 'OUTWARD_LEFT'));
  expect(button('editor.doorSwing.open')).not.toBeNull();
});

it('no face choice for POCKET, IN_FRAME, a barn on an OUTER wall, a hinged door or a NULL-mode sliding door', async () => {
  const cases: [EditorProduct, RoomDocument][] = [
    [slider('POCKET'), roomOf(1.5)],
    [slider('IN_FRAME'), roomOf(1.5)],
    [slider('SURFACE'), roomOf(1.5, 'INWARD_LEFT', true)],
    [slider(null, 'SINGLE_LEAF'), roomOf(1.5)],
    [slider(null), roomOf(1.5)],
  ];
  for (const [product, room] of cases) {
    document.body.innerHTML = '';
    await mount(product, room);
    for (const label of FACE) expect(button(label)).toBeNull();
    expect([...host.querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-label'))).not.toContain('editor.slideFace.title');
  }
});
