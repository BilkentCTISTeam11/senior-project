// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import { StairEditorPanel, type StairEditorCloseReason } from './StairEditorPanel';

/** P3-6j: typed stepper values on the web panel (the phone twin is apps/mobile stairEditorTyped.test.tsx). */
const api = vi.hoisted(() => ({ add: vi.fn(), update: vi.fn(), del: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.value !== undefined ? `${key}|${String(o.value)}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('./homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  addStair: (...a: unknown[]) => api.add(...a),
  updateStair: (...a: unknown[]) => api.update(...a),
  deleteStair: (...a: unknown[]) => api.del(...a),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const big = [[0, 0], [6, 0], [6, 4], [0, 4]];
const space = (id: string, levelId: string, name: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: big, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [], hasCapturedStairs: true },
});
const home = (connections: unknown[]) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-b', 'l1', 'Salon'), space('s-c', 'l2', 'Landing')],
  connections,
}) as unknown as HomeDetail;
const stored = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
const uStored = { version: 1, type: 'U', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27, turn: 'LEFT', flightSplit: 8, landingDepth: 0.9, flightGap: 0.3 };
const row = (params: unknown) => ({ id: 'c1', kind: 'STAIR', spaceAId: 's-b', spaceBId: 's-c', openingAId: null, openingBId: null, stale: false, params, source: 'USER' });

let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
let closed: StairEditorCloseReason[];
async function mount(params: unknown) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  closed = [];
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><StairEditorPanel home={home([row(params)])} connectionId="c1" onClose={(r) => closed.push(r)} /></QueryClientProvider>); });
}
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });
beforeEach(() => {
  api.update.mockReset().mockResolvedValue({});
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 520, right: 800, bottom: 520, x: 0, y: 0, toJSON: () => ({}) });
});

const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (target: Element | null | undefined) => { await act(async () => { target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const key = async (target: Element, k: string) => { await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); };
const stepper = (id: string, which: 0 | 1) => q(`stair-stepper-${id}`)!.querySelectorAll('button')[which]!;
const shown = (id: string) => q(`stair-stepper-${id}`)!.querySelector('output')!.textContent;
const field = (id: string) => q(`stair-${id}-input`) as HTMLInputElement | null;
const setText = async (input: HTMLInputElement, v: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
/** Opens the value, types and presses Enter. */
const typeValue = async (id: string, text: string, how: 'Enter' | 'blur' = 'Enter') => {
  await click(q(`stair-${id}-value`));
  const input = field(id)!;
  await setText(input, text);
  if (how === 'Enter') await key(input, 'Enter');
  else await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
};
const CM = 'homes.stairs.editor.cm';

it('a click on the value opens a decimal input prefilled in the unit shown, labelled with the stepper name, with the buttons kept', async () => {
  await mount(stored);
  await click(q('stair-width-value'));
  const input = field('width')!;
  expect(input.getAttribute('inputmode')).toBe('decimal');
  expect(input.value).toBe('90');
  expect(input.getAttribute('aria-label')).toBe('homes.stairs.editor.width');
  expect(document.activeElement).toBe(input);
  expect(stepper('width', 0)).toBeTruthy();
  expect(stepper('width', 1)).toBeTruthy();
});

it('the value can be opened from the keyboard (Enter on it)', async () => {
  await mount(stored);
  const out = q('stair-width-value')!;
  expect(out.getAttribute('tabindex')).toBe('0');
  await key(out, 'Enter');
  expect(field('width')).toBeTruthy();
});

it('comma and dot both work and the value rounds to the step; Enter applies', async () => {
  await mount(stored);
  await typeValue('width', '97,4');
  expect(field('width')).toBeNull();
  expect(shown('width')).toBe(`${CM}|95`);
  await typeValue('width', '112.6');
  expect(shown('width')).toBe(`${CM}|115`);
  expect(q('stair-width-limit')).toBeNull();
});

it('clamps to the same limits as the buttons and says which one applied', async () => {
  await mount(stored);
  await typeValue('width', '20');
  expect(shown('width')).toBe(`${CM}|50`);
  expect(q('stair-width-limit')!.textContent).toBe(`homes.stairs.editor.limitMin|${CM}|50`);
  await typeValue('width', '999');
  expect(shown('width')).toBe(`${CM}|300`);
  expect(q('stair-width-limit')!.textContent).toBe(`homes.stairs.editor.limitMax|${CM}|300`);
  await click(stepper('width', 0));
  expect(q('stair-width-limit')).toBeNull();
});

it('a count has no unit in the limit line', async () => {
  await mount(stored);
  await typeValue('riserCount', '1');
  expect(shown('riserCount')).toBe('2');
  expect(q('stair-riserCount-limit')!.textContent).toBe('homes.stairs.editor.limitMin|2');
});

it('an empty or unparsable entry restores the previous value; nothing changed so Save stays disabled', async () => {
  await mount(stored);
  await typeValue('width', '');
  expect(shown('width')).toBe(`${CM}|90`);
  await typeValue('width', 'abc');
  expect(shown('width')).toBe(`${CM}|90`);
  expect(q('stair-width-limit')).toBeNull();
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true);
});

it('Escape cancels without applying and without closing the panel; blur applies', async () => {
  await mount(stored);
  await click(q('stair-width-value'));
  const input = field('width')!;
  await setText(input, '120');
  await key(input, 'Escape');
  expect(field('width')).toBeNull();
  expect(shown('width')).toBe(`${CM}|90`);
  expect(closed).toEqual([]);
  expect(document.activeElement).toBe(q('stair-width-value'));
  await typeValue('width', '100', 'blur');
  expect(shown('width')).toBe(`${CM}|100`);
});

it('a − / + press cancels an open field and steps from the stored value', async () => {
  await mount(stored);
  await click(q('stair-width-value'));
  await setText(field('width')!, '200');
  await click(stepper('width', 1));
  expect(field('width')).toBeNull();
  expect(shown('width')).toBe(`${CM}|95`);
});

it('goes through the same handler as the buttons: the saved draft is the same', async () => {
  await mount(stored);
  await click(stepper('width', 1));
  await click(q('stair-save'));
  const viaButton = api.update.mock.calls.at(-1)![3].params;
  act(() => root.unmount()); el.remove();
  await mount(stored);
  await typeValue('width', '95');
  await click(q('stair-save'));
  expect(api.update.mock.calls.at(-1)![3].params).toEqual(viaButton);
  expect(api.update.mock.calls.at(-1)![3].params.width).toBe(0.95);
});

it('works in a section stepper (flight gap on a U stair) with its own limits', async () => {
  await mount(uStored);
  await typeValue('flightGap', '12');
  expect(shown('flightGap')).toBe(`${CM}|10`);
  await typeValue('flightGap', '80');
  expect(shown('flightGap')).toBe(`${CM}|50`);
  expect(q('stair-flightGap-limit')!.textContent).toBe(`homes.stairs.editor.limitMax|${CM}|50`);
});

it('the top header scrolls with the panel (it is inside the scroll area), so there is no separate bar to hide', async () => {
  await mount(stored);
  const scroller = q('stair-editor')!;
  expect(scroller.className).toContain('overflow-y-auto');
  expect(scroller.contains(el.querySelector('#stair-editor-title'))).toBe(true);
  expect(el.querySelector('#stair-editor-title')!.closest('.sticky, .fixed')).toBe(scroller);
});

it('ArrowUp / ArrowDown on the value step like + / − (stopping at the limits)', async () => {
  await mount(stored);
  const out = q('stair-width-value')!;
  await key(out, 'ArrowUp');
  expect(shown('width')).toBe(`${CM}|95`);
  await key(out, 'ArrowDown');
  await key(out, 'ArrowDown');
  expect(shown('width')).toBe(`${CM}|85`);
  await typeValue('width', '20');
  expect(shown('width')).toBe(`${CM}|50`);
  await key(q('stair-width-value')!, 'ArrowDown');
  expect(shown('width')).toBe(`${CM}|50`);
});

it('the limit line is a polite live region that is in the DOM before its text is set, and is empty again after a button press', async () => {
  await mount(stored);
  const region = q('stair-stepper-width')!.parentElement!.parentElement!.querySelector<HTMLElement>('[role="status"]')!;
  expect(region.getAttribute('aria-live')).toBe('polite');
  expect(region.textContent).toBe('');
  await typeValue('width', '20');
  expect(q('stair-stepper-width')!.parentElement!.parentElement!.querySelector('[role="status"]')).toBe(region); // the same element, now with text
  expect(region.textContent).toBe(`homes.stairs.editor.limitMin|${CM}|50`);
  await click(stepper('width', 1));
  expect(region.textContent).toBe('');
});
