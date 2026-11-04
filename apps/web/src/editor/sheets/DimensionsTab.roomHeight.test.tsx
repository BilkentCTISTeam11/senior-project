// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { type RoomDocument } from '@keyif/scene-schema';
import { ApiError, api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { hung, item, onWall, resetStore, roomOf, scenario } from '../roomHeight.testFixtures';
import { DimensionsTab } from './DimensionsTab';

/**
 * Task 61-C/H: the room form previews what a height change adapts, and refuses any change that causes an error in the
 * design (owner Q3: there is no "Yine de kaydet" any more), listing the reasons.
 */

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: vi.fn(),
}));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  // Interpolations show as `key{a=1,b=x}`, so the tests can see names and reasons.
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const parts = Object.entries(options ?? {})
        .filter(([k]) => k !== 'defaultValue')
        .map(([k, v]) => `${k}=${String(v)}`);
      return parts.length ? `${key}{${parts.join(',')}}` : key;
    },
    i18n: { language: 'tr' },
  }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewOf = (document: RoomDocument): RoomView => ({
  designCount: 1,
  id: 'room',
  name: 'Room',
  source: 'CONFIGURATOR_RECT',
  area: 16,
  ceilingHeight: document.ceilingHeight,
  updatedAt: '2026-11-03T00:00:00Z',
  document,
});

let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
const wait = (ms = 300) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const numbers = () => container.querySelectorAll<HTMLInputElement>('input[type="number"]');
const ceilingInput = () => numbers()[2]!; // width, depth, ceiling (rectangle)
const saveButton = () => container.querySelector<HTMLButtonElement>('[data-testid="room-save"]')!;
const impactBox = () => container.querySelector('[data-testid="room-impact"]')!;
const announcer = () => container.querySelector('[data-testid="room-announce"]')!;
const statusRegion = () => container.querySelector('[data-testid="room-status"]')!;
const errors = () => container.querySelector<HTMLElement>('[data-testid="room-errors"]');
const widthInput = () => numbers()[0]!;
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function mount(room: RoomDocument) {
  qc = new QueryClient();
  qc.setQueryData(['room', 'room'], viewOf(room));
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc}>
        <DimensionsTab />
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  vi.mocked(api).mockReset().mockImplementation(async (_path, options) => {
    const body = options?.body as { ceilingHeight: number };
    return viewOf(roomOf(body.ceilingHeight));
  });
});
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  document.body.innerHTML = '';
});

describe('DimensionsTab room change (61-C/H)', () => {
  it('285 -> 200: adaptations are named, the wardrobe and the door block the save with their reasons', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    // A-S2: the visible box is not live; a separate visually hidden polite node carries the announcement.
    expect(impactBox().getAttribute('role')).toBeNull();
    expect(announcer().getAttribute('aria-live')).toBe('polite');
    expect(announcer().className).toContain('sr-only');
    expect(impactBox().textContent).toBe('');

    type(ceilingInput(), '200');
    await wait();
    const text = impactBox().textContent!;
    expect(text).toContain('editor.roomHeight.impactTitle');
    expect(text).toContain('editor.roomHeight.impactShortened{count=1,names=chandelier}');
    expect(text).toContain('editor.roomHeight.impactLowered{count=1,names=ac}');
    // A-B2: dark text on the amber tint; the field points at the summary.
    expect(impactBox().firstElementChild!.className).toContain('text-warning-800');
    expect(ceilingInput().getAttribute('aria-describedby')).toContain(impactBox().firstElementChild!.id);
    // 61-H: blocked at once (aria-disabled, still focusable); the error list waits for the draft to settle (A-S1).
    expect(saveButton().disabled).toBe(false);
    expect(saveButton().getAttribute('aria-disabled')).toBe('true');
    expect(errors()).toBeNull();
    await wait(600);
    const box = errors()!;
    expect(statusRegion().contains(box)).toBe(true);
    expect(box.closest('[role="alert"]')).toBeNull();
    expect(box.textContent).toContain('editor.roomHeight.errorsTitle');
    expect(box.textContent).toContain('editor.roomHeight.errorsFix');
    expect(box.textContent).toContain('editor.roomHeight.errorItem{name=wardrobe,reason=editor.roomHeight.reasonAboveCeiling}');
    expect(box.textContent).toContain('editor.roomHeight.errorOpening{type=editor.openingTypes.DOOR,wall=1,headCm=210}');
    expect(box.querySelectorAll('li')).toHaveLength(2);
    expect(ceilingInput().getAttribute('aria-describedby')).toContain(box.id);
    expect(saveButton().getAttribute('aria-describedby')).toContain(box.id);
    // No "Yine de kaydet": a press points at the reasons and saves nothing.
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(box);
    expect(saveButton().textContent).toBe('editor.applyDimensions');
    expect(container.textContent).not.toContain('saveAnyway');
    expect(container.querySelector('[data-testid="room-cancel-confirm"]')).toBeNull();
    expect(useEditorStore.getState().room!.ceilingHeight).toBe(2.85);
  });

  it('without the wardrobe and the door the same edit saves in one click; adaptations are applied', async () => {
    resetStore([hung(), onWall('a', 'ac', 2, 1.5, 2.4)], roomOf(2.85, { openings: [] }));
    mount(roomOf(2.85, { openings: [] }));
    vi.mocked(api).mockResolvedValueOnce(viewOf(roomOf(2.0, { openings: [] })));
    type(ceilingInput(), '200');
    await wait();
    expect(saveButton().getAttribute('aria-disabled')).toBeNull();
    act(() => saveButton().click());
    await wait(20);
    expect(api).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api).mock.calls[0]![1]?.body).toMatchObject({ ceilingHeight: 2 });
    expect(vi.mocked(api).mock.calls[0]![1]?.body).not.toHaveProperty('designId');
    const state = useEditorStore.getState();
    expect(state.room!.ceilingHeight).toBe(2);
    expect(state.scene!.items.find((i) => i.id === 'c')!.position.y).toBeCloseTo(1.4, 6);
    expect(state.validation!.ok).toBe(true);
    expect(container.textContent).toContain('editor.dimensionsSaved');
    expect(container.textContent).toContain('editor.roomHeight.impactLowered{count=1,names=ac}');
  });

  it('A-S2: the live node is updated only once the draft has held still for ~800 ms', async () => {
    resetStore([hung()], roomOf(2.85, { openings: [] }));
    mount(roomOf(2.85, { openings: [] }));
    type(ceilingInput(), '200');
    await wait(300);
    expect(impactBox().textContent).toContain('impactShortened');
    expect(announcer().textContent).toBe('');
    await wait(600);
    expect(announcer().textContent).toContain('editor.roomHeight.impactTitle');
    expect(announcer().textContent).toContain('editor.roomHeight.impactShortened');
  });

  it('a press inside the debounce window shows the errors at once and focuses them', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '200');
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    expect(errors()!.textContent).toContain('reasonAboveCeiling');
    expect(document.activeElement).toBe(errors());
  });

  it('A-N2: Enter in the field submits the form: blocked it points at the errors, clean it saves', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '200');
    await wait();
    const form = container.querySelector('form')!;
    act(() => form.requestSubmit());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(errors());
    type(ceilingInput(), '260');
    await wait();
    act(() => form.requestSubmit());
    await wait(20);
    expect(api).toHaveBeenCalledTimes(1);
    // The other buttons of the form never submit it.
    const buttons = [...container.querySelectorAll('button')].filter((b) => b !== saveButton());
    expect(buttons.every((b) => b.type === 'button')).toBe(true);
  });

  it('owner Q3: a 2.10 m wardrobe on a 15 cm raised area under a 220 cm ceiling blocks', async () => {
    const podium = { id: 'podium', x: 1, z: 1, width: 2, depth: 2, elevation: 0.15 };
    const room = roomOf(2.85, { openings: [], raisedAreas: [podium] });
    resetStore([item('w', 'wardrobe', { productId: 'tall210', position: { x: 2, y: 0.15, z: 2 } })], room);
    useEditorStore.setState((s) => ({ products: { ...s.products, tall210: { ...s.products.wardrobe!, id: 'tall210', name: 'Dolap', height: 2.1 } } }));
    mount(room);
    type(ceilingInput(), '220');
    await wait(900);
    expect(errors()!.textContent).toContain('errorItem{name=Dolap,reason=editor.roomHeight.reasonAboveCeiling}');
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
  });

  it('owner Q3: a wall item lowered into the door frame zone blocks with its reason', async () => {
    // The AC sits above the 210 cm door (top 260 cm); a 235 cm ceiling pushes it down to 205 cm, into the door's frame
    // zone (OPENING_FRAME_COLLISION, a BLOCK).
    const room = roomOf(2.85);
    resetStore([onWall('a', 'ac', 0, 0.95, 2.3)], room);
    mount(room);
    type(ceilingInput(), '235');
    await wait(900);
    expect(impactBox().textContent).toContain('editor.roomHeight.impactLowered{count=1,names=ac}');
    expect(errors()!.textContent).toContain('errorItem{name=ac,reason=editor.roomHeight.reasonDoorFrame}');
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
  });

  it('owner Q3: an item left outside a shrunk room blocks with its reason', async () => {
    const room = roomOf(2.85, { openings: [] });
    resetStore([item('w', 'wardrobe', { position: { x: 3.3, y: 0, z: 2 }, rotationY: -Math.PI / 2 })], room);
    mount(room);
    type(widthInput(), '200');
    await wait(900);
    expect(errors()!.textContent).toContain('errorItem{name=wardrobe,reason=editor.roomHeight.reasonOutside}');
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
  });

  it('owner Q2: a scanned object above the new ceiling blocks', async () => {
    const scanned = [
      { id: 'cap', category: 'storage', userCorrected: false, position: { x: 1, y: 0, z: 1 }, width: 0.8, depth: 0.5, height: 2.3, rotationY: 0, visible: true },
    ] as RoomDocument['capturedObjects'];
    const room = roomOf(2.85, { openings: [], capturedObjects: scanned });
    resetStore([], room);
    mount(room);
    type(ceilingInput(), '220');
    await wait(900);
    expect(errors()!.textContent).toContain('editor.roomHeight.errorCaptured{name=');
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
  });

  it('lists at most five offenders, then "+N"', async () => {
    const room = roomOf(2.85, { openings: [] });
    resetStore(
      Array.from({ length: 7 }, (_, k) => item(`w${k}`, 'wardrobe', { position: { x: 0.4 + k * 0.5, y: 0, z: 2 }, rotationY: Math.PI / 2 })),
      room,
    );
    mount(room);
    type(ceilingInput(), '200');
    await wait(900);
    const lines = errors()!.querySelectorAll('li');
    expect(lines).toHaveLength(6);
    expect(lines[5]!.textContent).toBe('editor.roomHeight.errorsMore{count=2}');
  });

  it('an unchanged or out-of-range draft shows no preview', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '285');
    await wait();
    expect(impactBox().textContent).toBe('');
    type(ceilingInput(), '150');
    await wait(900);
    expect(impactBox().textContent).toBe('');
    expect(errors()).toBeNull();
  });

  it('an interior-wall door taller than the new ceiling is one line of the error block (B3, A-S1, A-S3)', async () => {
    const room = roomOf(2.85, {
      openings: [],
      structures: [{ id: 'wall1', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 3, depth: 0.1, rotationY: 0 }],
      structureOpenings: [
        { id: 'sd', structureId: 'wall1', type: 'DOOR', offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
      ],
    } as Partial<RoomDocument>);
    resetStore([], room);
    mount(room);
    type(ceilingInput(), '200');
    expect(saveButton().getAttribute('aria-disabled')).toBe('true');
    expect(saveButton().className).toContain('aria-disabled:opacity-50');
    await wait();
    expect(statusRegion().textContent).toBe('');
    await wait(600);
    const message = errors()!;
    expect(message.textContent).toContain('editor.roomHeight.structureOpeningTooTall');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(message);
  });

  it('saves a dirty open design first; a design that cannot be saved (and the edit does not fix) refuses the room save (architect 4)', async () => {
    // An item outside the room: a BLOCK this edit does not cause (not new) and does not fix.
    resetStore([hung(), item('out', 'wardrobe', { position: { x: 5, y: 0, z: 2 } })], roomOf(2.85, { openings: [] }));
    mount(roomOf(2.85, { openings: [] }));
    const order: string[] = [];
    const flush = vi.fn(async (): Promise<string | null> => {
      order.push('design');
      return 'editor.blockedSave';
    });
    useEditorStore.setState({ dirty: true, flushDesignSave: flush });
    type(ceilingInput(), '260');
    await wait();
    act(() => saveButton().click());
    await wait(20);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(api).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain(
      'editor.roomHeight.designSaveFirst{reason=editor.blockedSave}',
    );
    flush.mockImplementation(async () => {
      order.push('design');
      return null;
    });
    vi.mocked(api).mockImplementationOnce(async () => {
      order.push('room');
      return viewOf(roomOf(2.6, { openings: [] }));
    });
    act(() => saveButton().click());
    await wait(20);
    expect(order).toEqual(['design', 'design', 'room']);
    useEditorStore.setState({ flushDesignSave: undefined });
  });

  it('review 2: a legacy too-tall design that cannot be saved still lets the ceiling be raised (the edit fixes it)', async () => {
    const low = roomOf(2.2, { openings: [] });
    resetStore([hung(), item('w', 'wardrobe', { position: { x: 3.3, y: 0, z: 2 }, rotationY: -Math.PI / 2 })], low);
    mount(low);
    const flush = vi.fn(async (): Promise<string | null> => 'editor.blockedSave');
    useEditorStore.setState({ dirty: true, flushDesignSave: flush });
    expect(useEditorStore.getState().validation).toBeDefined();
    vi.mocked(api).mockResolvedValueOnce(viewOf(roomOf(2.5, { openings: [] })));
    type(ceilingInput(), '250');
    await wait();
    act(() => saveButton().click());
    await wait(20);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().room!.ceilingHeight).toBe(2.5);
    // The design (still dirty) now saves: its autosave persists it.
    expect(useEditorStore.getState().validation!.ok).toBe(true);
    expect(useEditorStore.getState().dirty).toBe(true);
    // Raising only to 2.30 leaves the 2.40 wardrobe too tall: still refused.
    useEditorStore.setState({ room: low, dirty: true });
    useEditorStore.getState().setRoom(low);
    vi.mocked(api).mockClear();
    flush.mockClear();
    type(ceilingInput(), '230');
    await wait();
    act(() => saveButton().click());
    await wait(20);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(api).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('editor.roomHeight.designSaveFirst');
    useEditorStore.setState({ flushDesignSave: undefined });
  });

  it('review 4/5: a second press during the design save does nothing; autosave is held while the room saves', async () => {
    resetStore([hung()], roomOf(2.85, { openings: [] }));
    mount(roomOf(2.85, { openings: [] }));
    let release!: (value: string | null) => void;
    const pendingDuring: boolean[] = [];
    const flush = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          pendingDuring.push(useEditorStore.getState().roomSavePending);
          release = resolve;
        }),
    );
    useEditorStore.setState({ dirty: true, flushDesignSave: flush });
    vi.mocked(api).mockImplementation(async () => {
      pendingDuring.push(useEditorStore.getState().roomSavePending);
      return viewOf(roomOf(2.6, { openings: [] }));
    });
    type(ceilingInput(), '260');
    await wait();
    act(() => saveButton().click());
    act(() => saveButton().click());
    await wait(20);
    expect(flush).toHaveBeenCalledTimes(1);
    await act(async () => release(null));
    await wait(20);
    expect(api).toHaveBeenCalledTimes(1);
    expect(pendingDuring).toEqual([true, true]);
    expect(useEditorStore.getState().roomSavePending).toBe(false);
    expect(container.textContent).toContain('editor.dimensionsSaved');
    expect(container.textContent).not.toContain('designSaveBusy');
    useEditorStore.setState({ flushDesignSave: undefined });
  });

  it('maps the server errors: STRUCTURE_OPENING_INVALID, ROOM_ITEMS_ABOVE_CEILING (names the designs), ROOM_DESIGNS_CHANGED, OPENING_ABOVE_CEILING', async () => {
    resetStore([]);
    mount(roomOf(2.85));
    vi.mocked(api)
      .mockRejectedValueOnce(new ApiError({ statusCode: 400, code: 'STRUCTURE_OPENING_INVALID', message: 'bad' }))
      .mockRejectedValueOnce(
        new ApiError({
          statusCode: 400,
          code: 'ROOM_ITEMS_ABOVE_CEILING',
          message: 'bad',
          details: { count: 2, designs: [{ id: 'd2', name: 'Yatak odası B', itemIds: ['w'] }, { id: 'd3', name: 'C', itemIds: ['x'] }] },
        }),
      )
      .mockRejectedValueOnce(
        new ApiError({ statusCode: 409, code: 'ROOM_DESIGNS_CHANGED', message: 'busy' }),
      )
      .mockRejectedValueOnce(
        new ApiError({
          statusCode: 400,
          code: 'OPENING_ABOVE_CEILING',
          message: 'bad',
          details: { ceilingCm: 260, openings: [{ id: 'door', type: 'DOOR', wallIndex: 0, headCm: 270 }] },
        }),
      );
    type(ceilingInput(), '260');
    await wait();
    const alert = () => container.querySelector('[role="alert"]')!.textContent;
    act(() => saveButton().click());
    await wait(20);
    expect(alert()).toContain('editor.roomHeight.structureOpeningTooTall');
    act(() => saveButton().click());
    await wait(20);
    expect(alert()).toContain('editor.roomHeight.otherDesignsAboveCeiling{names=“Yatak odası B”, “C”}');
    act(() => saveButton().click());
    await wait(20);
    // Review 5: its own copy, and no room reload (the room did not change).
    expect(alert()).toContain('editor.roomHeight.designsChanged');
    act(() => saveButton().click());
    await wait(20);
    expect(alert()).toContain('editor.roomHeight.openingsAboveTitle{ceilingCm=260}');
    expect(alert()).toContain('editor.roomHeight.errorOpening{type=editor.openingTypes.DOOR,wall=1,headCm=270}');
  });
});
