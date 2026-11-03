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
import { item, onWall, resetStore, roomOf, scenario } from '../roomHeight.testFixtures';
import { DimensionsTab } from './DimensionsTab';

/** Task 61-C: the room form previews what a height change does, asks "Yine de kaydet" and pre-checks interior walls. */

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: vi.fn(),
}));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({
    t: (key: string, options?: { count?: number; summary?: string }) =>
      options?.count !== undefined ? `${key}:${options.count}` : options?.summary !== undefined ? `${key}[${options.summary}]` : key,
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
const cancelButton = () => container.querySelector<HTMLButtonElement>('[data-testid="room-cancel-confirm"]');
const impactBox = () => container.querySelector('[data-testid="room-impact"]')!;
const announcer = () => container.querySelector('[data-testid="room-announce"]')!;
const statusRegion = () => container.querySelector('[data-testid="room-status"]')!;
const armedMessage = () => container.querySelector('[data-testid="room-armed"]');
/** Past the 400 ms double-tap guard of "Yine de kaydet" (A-B1). */
const ARM_WAIT = 450;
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

describe('DimensionsTab room height preview (61-C)', () => {
  it('285 -> 200: warning tied to the field; first save arms "Yine de kaydet", second saves', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    // A-S2: the visible box is not live; a separate visually hidden polite node carries the announcement.
    expect(impactBox().getAttribute('role')).toBeNull();
    expect(impactBox().getAttribute('aria-live')).toBeNull();
    expect(announcer().getAttribute('role')).toBe('status');
    expect(announcer().getAttribute('aria-live')).toBe('polite');
    expect(announcer().className).toContain('sr-only');
    expect(impactBox().textContent).toBe('');

    type(ceilingInput(), '200');
    await wait();
    const text = impactBox().textContent!;
    expect(text).toContain('editor.roomHeight.impactTitle');
    expect(text).toContain('editor.roomHeight.impactTooTall:1');
    expect(text).toContain('editor.roomHeight.impactOpenings:1');
    expect(text).toContain('editor.roomHeight.impactShortened:1');
    expect(text).toContain('editor.roomHeight.impactLowered:1');
    expect(text).not.toContain('impactBlocks');
    // Not colour only: a text title and an icon; the field points at the summary.
    const summaryId = impactBox().firstElementChild!.id;
    expect(summaryId).not.toBe('');
    expect(ceilingInput().getAttribute('aria-describedby')).toContain(summaryId);
    // A-B2: dark text on the amber tint (the border, tint and icon stay amber).
    expect(impactBox().firstElementChild!.className).toContain('text-warning-800');

    expect(saveButton().textContent).toBe('editor.applyDimensions');
    expect(saveButton().type).toBe('submit');
    expect(saveButton().className).toContain('h-11');
    expect(saveButton().dataset.armed).toBeUndefined();
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    // A-B1: armed: a different label and look, a message in the polite status region the button points at, "Vazgeç".
    expect(saveButton().textContent).toBe('editor.roomHeight.saveAnyway');
    expect(saveButton().dataset.armed).toBe('true');
    expect(saveButton().className).toContain('border-warning-600');
    const armed = armedMessage()!;
    expect(statusRegion().contains(armed)).toBe(true);
    expect(statusRegion().getAttribute('aria-live')).toBe('polite');
    expect(armed.textContent).toContain('editor.roomHeight.armedMessage[editor.roomHeight.impactTitle');
    expect(armed.textContent).toContain('editor.roomHeight.impactTooTall:1');
    expect(saveButton().getAttribute('aria-describedby')).toContain(armed.id);
    expect(cancelButton()!.textContent).toBe('editor.roomHeight.cancelConfirm');

    await wait(ARM_WAIT);
    act(() => saveButton().click());
    await wait(20);
    expect(api).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api).mock.calls[0]![1]?.body).toMatchObject({ ceilingHeight: 2 });
    const state = useEditorStore.getState();
    expect(state.room!.ceilingHeight).toBe(2);
    // The chandelier went flush (bottom 1.40 m), the design still saves (warnings only).
    expect(state.scene!.items.find((i) => i.id === 'c')!.position.y).toBeCloseTo(1.4, 6);
    expect(state.validation!.ok).toBe(true);
    expect(container.textContent).toContain('editor.dimensionsSaved');
    expect(container.textContent).toContain('editor.roomHeight.impactTooTall:1');
    expect(saveButton().textContent).toBe('editor.applyDimensions');
    expect(cancelButton()).toBeNull();
    expect(armedMessage()).toBeNull();
  });

  it('A-S2: the live node is updated only once the draft has held still for ~800 ms', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '200');
    await wait(300);
    expect(impactBox().textContent).toContain('impactTooTall:1');
    expect(announcer().textContent).toBe('');
    await wait(600);
    expect(announcer().textContent).toContain('editor.roomHeight.impactTitle');
    expect(announcer().textContent).toContain('editor.roomHeight.impactTooTall:1');
  });

  it('A-B1: a second activation within 400 ms of arming is ignored (no double-tap bypass)', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '200');
    await wait();
    act(() => saveButton().click());
    act(() => saveButton().click());
    await wait(100);
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    expect(saveButton().textContent).toBe('editor.roomHeight.saveAnyway');
  });

  it('A-B1: "Vazgeç" disarms and returns focus to the save button', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '200');
    await wait();
    act(() => saveButton().click());
    await wait(20);
    act(() => cancelButton()!.click());
    await wait(20);
    expect(saveButton().textContent).toBe('editor.applyDimensions');
    expect(saveButton().dataset.armed).toBeUndefined();
    expect(armedMessage()).toBeNull();
    expect(cancelButton()).toBeNull();
    expect(document.activeElement).toBe(saveButton());
    expect(api).not.toHaveBeenCalled();
  });

  it('any draft change drops a pending "Yine de kaydet"', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '200');
    await wait();
    act(() => saveButton().click());
    await wait(20);
    expect(saveButton().textContent).toBe('editor.roomHeight.saveAnyway');
    type(ceilingInput(), '210');
    await wait();
    expect(saveButton().textContent).toBe('editor.applyDimensions');
  });

  it('N1: 200 -> 201 -> 200 does not come back armed', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '200');
    await wait();
    act(() => saveButton().click());
    await wait(20);
    expect(saveButton().textContent).toBe('editor.roomHeight.saveAnyway');
    type(ceilingInput(), '201');
    type(ceilingInput(), '200');
    await wait();
    expect(saveButton().textContent).toBe('editor.applyDimensions');
    await wait(ARM_WAIT);
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled(); // it arms again instead of saving
    expect(saveButton().textContent).toBe('editor.roomHeight.saveAnyway');
  });

  it('a click inside the debounce window still asks for confirmation', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '200');
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    expect(saveButton().textContent).toBe('editor.roomHeight.saveAnyway');
  });

  it('A-N2: Enter in the field submits the form (arms the confirm, then saves)', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '200');
    await wait();
    const form = container.querySelector('form')!;
    act(() => form.requestSubmit());
    await wait(20);
    expect(saveButton().textContent).toBe('editor.roomHeight.saveAnyway');
    await wait(ARM_WAIT);
    act(() => form.requestSubmit());
    await wait(20);
    expect(api).toHaveBeenCalledTimes(1);
    // The other buttons of the form never submit it.
    const buttons = [...container.querySelectorAll('button')].filter((b) => b !== saveButton());
    expect(buttons.every((b) => b.type === 'button')).toBe(true);
  });

  it('only notices (shortened drop, lowered wall items) save in one click', async () => {
    resetStore([item('c', 'chandelier', { position: { x: 2, y: 1.95, z: 2 } })]);
    mount(roomOf(2.85, { openings: [] }));
    type(ceilingInput(), '250');
    await wait();
    expect(impactBox().textContent).toContain('editor.roomHeight.impactShortened:1');
    expect(impactBox().textContent).not.toContain('impactTooTall');
    act(() => saveButton().click());
    await wait(20);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('C1: a 2.10 m wardrobe on a 15 cm raised area under a 220 cm ceiling is a new BLOCK: shown and confirmed', async () => {
    const podium = { id: 'podium', x: 1, z: 1, width: 2, depth: 2, elevation: 0.15 };
    const room = roomOf(2.85, { openings: [], raisedAreas: [podium] });
    resetStore([item('w', 'wardrobe', { productId: 'tall210', position: { x: 2, y: 0.15, z: 2 } })], room);
    useEditorStore.setState((s) => ({ products: { ...s.products, tall210: { ...s.products.wardrobe!, id: 'tall210', height: 2.1 } } }));
    mount(room);
    type(ceilingInput(), '220');
    await wait();
    expect(impactBox().textContent).toContain('editor.roomHeight.impactBlocks:1');
    expect(impactBox().textContent).not.toContain('impactTooTall');
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    expect(saveButton().textContent).toBe('editor.roomHeight.saveAnyway');
    expect(armedMessage()!.textContent).toContain('editor.roomHeight.impactBlocks:1');
    vi.mocked(api).mockResolvedValueOnce(viewOf({ ...room, ceilingHeight: 2.2 }));
    await wait(ARM_WAIT);
    act(() => saveButton().click());
    await wait(20);
    expect(api).toHaveBeenCalledTimes(1);
    // The room saved; the design now shows the BLOCK the user was told about.
    expect(useEditorStore.getState().validation!.ok).toBe(false);
  });

  it('C1: a wall item lowered into the door frame zone is a new BLOCK: shown and confirmed', async () => {
    // The AC sits above the 210 cm door (top 260 cm); a 235 cm ceiling pushes it down to 205 cm, into the door's frame
    // zone (OPENING_FRAME_COLLISION, a BLOCK).
    const room = roomOf(2.85);
    resetStore([onWall('a', 'ac', 0, 0.95, 2.3)], room);
    mount(room);
    type(ceilingInput(), '235');
    await wait();
    expect(impactBox().textContent).toContain('editor.roomHeight.impactBlocks:1');
    expect(impactBox().textContent).toContain('editor.roomHeight.impactLowered:1');
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    expect(saveButton().textContent).toBe('editor.roomHeight.saveAnyway');
  });

  it('an unchanged or out-of-range draft shows no preview', async () => {
    resetStore(scenario());
    mount(roomOf(2.85));
    type(ceilingInput(), '285');
    await wait();
    expect(impactBox().textContent).toBe('');
    type(ceilingInput(), '150');
    await wait();
    expect(impactBox().textContent).toBe('');
  });

  it('an interior-wall door taller than the new ceiling blocks the save with no "Yine de kaydet" (B3, A-S1, A-S3)', async () => {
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
    // A-S3: blocked at once (synchronous check), but focusable and not natively disabled.
    expect(saveButton().disabled).toBe(false);
    expect(saveButton().getAttribute('aria-disabled')).toBe('true');
    expect(saveButton().className).toContain('aria-disabled:opacity-50');
    await wait();
    // A-S1: the message waits for the draft to settle, then appears in the polite status region (not an alert).
    expect(statusRegion().textContent).toBe('');
    await wait(600);
    const message = statusRegion().querySelector('[data-room-error]')!;
    expect(message.textContent).toBe('editor.roomHeight.structureOpeningTooTall');
    expect(message.closest('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(ceilingInput().getAttribute('aria-describedby')).toContain(message.id);
    expect(saveButton().textContent).toBe('editor.applyDimensions');
    act(() => saveButton().click());
    await wait(20);
    expect(api).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(message);
  });

  it('A-S3: a press inside the debounce window shows the interior-wall error at once and focuses it', async () => {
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
    act(() => saveButton().click());
    await wait(20);
    const message = statusRegion().querySelector('[data-room-error]');
    expect(message?.textContent).toBe('editor.roomHeight.structureOpeningTooTall');
    expect(document.activeElement).toBe(message);
    expect(api).not.toHaveBeenCalled();
  });

  it('maps a server STRUCTURE_OPENING_INVALID to the interior-wall message', async () => {
    resetStore([]);
    mount(roomOf(2.85));
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError({ statusCode: 400, code: 'STRUCTURE_OPENING_INVALID', message: 'bad' }),
    );
    type(ceilingInput(), '260');
    await wait();
    act(() => saveButton().click());
    await wait(20);
    // The save-time error is the one alert.
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('editor.roomHeight.structureOpeningTooTall');
  });
});
