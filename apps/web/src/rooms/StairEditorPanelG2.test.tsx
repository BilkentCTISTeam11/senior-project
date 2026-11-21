// @vitest-environment jsdom
/* P3-6g g2: picture cards, help popovers, ready examples with undo, and the lazy 3B preview. */
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { StairEditorPanel, type StairEditorCloseReason } from './StairEditorPanel';
import type { HomeDollhouseProps } from './HomeDollhouse';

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
const stub = vi.hoisted(() => ({ props: [] as unknown[] }));
vi.mock('./HomeDollhouse', () => ({
  default: (p: HomeDollhouseProps) => { stub.props.push(p); return <div data-testid="dollhouse-stub" data-rev={p.draft?.rev} />; },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hall = [[0, 0], [12, 0], [12, 8], [0, 8]];
const big = [[0, 0], [6, 0], [6, 4], [0, 4]];
const space = (id: string, levelId: string, name: string, poly: number[][], extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, floorPolygon: poly, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
  ...extra,
});
const baseHome = (connections: unknown[] = []) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1', 'Hall', hall, { kind: 'STAIR_HALL' }), space('s-b', 'l1', 'Salon', big), space('s-c', 'l2', 'Landing', big), space('s-d', 'l1', 'Kitchen', big, { elevation: 0 }), space('s-bad', 'l2', 'Unplaced', big, { placed: false })],
  connections,
}) as unknown as HomeDetail;

let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
let closed: StairEditorCloseReason[];
let client: QueryClient;
async function mount(home: HomeDetail, connectionId: string | null = null) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  closed = [];
  client = new QueryClient();
  await act(async () => { root.render(<QueryClientProvider client={client}><StairEditorPanel home={home} connectionId={connectionId} onClose={(r) => closed.push(r)} /></QueryClientProvider>); });
}
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });
beforeEach(() => {
  stub.props.length = 0;
  api.add.mockReset().mockResolvedValue({});
  api.update.mockReset().mockResolvedValue({});
  api.del.mockReset().mockResolvedValue(undefined);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 520, right: 800, bottom: 520, x: 0, y: 0, toJSON: () => ({}) });
});

const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (target: Element | null | undefined) => { await act(async () => { target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const stepper = (id: string, which: 0 | 1) => q(`stair-stepper-${id}`)!.querySelectorAll('button')[which]!;
const radio = (id: string) => q(`stair-${id}`) as HTMLInputElement;
const toU = async () => { await click(el.querySelector('input[name="stair-type"][value="U"]')); for (let i = 0; i < 4; i++) await click(q('stair-down')); }; // the U sticks out of the hall's wall by 0.3 m after the switch: move it in
const saved = () => api.add.mock.calls.at(-1)![2].params;


const lastProps = () => stub.props.at(-1) as HomeDollhouseProps;
const key = (target: Element, k: string) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });

it('Tür / Dönüş / Göz / Korkuluk / Babalar render as radio cards with drawings, plain names and one line', async () => {
  await mount(baseHome());
  const group = (label: string) => el.querySelector(`[role="radiogroup"][aria-label="${label}"]`)!;
  const type = group('homes.stairs.editor.typeLabel');
  expect([...type.querySelectorAll('input')].map((i) => i.value)).toEqual(['STRAIGHT', 'L', 'U', 'SPIRAL', 'HELICAL']);
  expect(type.querySelectorAll('svg[data-drawing]')).toHaveLength(5);
  expect(type.querySelector('svg')!.getAttribute('width')).toBe('64');
  expect(type.querySelector('svg')!.getAttribute('height')).toBe('48');
  expect(type.textContent).toContain('homes.stairs.editor.card.U.name');
  expect(type.textContent).toContain('homes.stairs.editor.card.U.hint');
  expect(radio('type-SPIRAL').disabled).toBe(false);
  expect(radio('type-HELICAL').disabled).toBe(false);
  expect(radio('type-STRAIGHT').checked).toBe(true);
  expect(radio('type-STRAIGHT').closest('label')!.dataset.selected).toBe('true');
  expect(radio('type-STRAIGHT').closest('label')!.className).toContain('min-h-11');
  await click(radio('type-U'));
  expect(radio('type-U').checked).toBe(true);
  expect(radio('landing-LANDING').closest('[role="radiogroup"]')!.querySelectorAll('svg[data-drawing]')).toHaveLength(2);
  expect(q('stair-section-goz')!.querySelectorAll('svg[data-well-option]')).toHaveLength(3); // P3-6h: the well cards carry WellOptionPicture
  expect(q('stair-section-korkuluk')!.querySelectorAll('svg[data-railing-option]').length).toBeGreaterThanOrEqual(4 + 4); // the rail kind cards carry RailingOptionPicture
  expect(q('stair-section-korkuluk')!.querySelectorAll('svg[data-drawing]').length).toBeGreaterThanOrEqual(4); // newel cards keep their drawings
  await click(radio('type-L'));
  expect(radio('type-L').checked).toBe(true);
  expect(q('stair-section-merdiven')).toBeTruthy();
});

it('the cards dispatch: winders, the four well cards (mode + infill kind), rail kind, newel and finial', async () => {
  await mount(baseHome());
  await toU();
  await click(radio('landing-WINDERS'));
  await click(stepper('flightGap', 1)); await click(stepper('flightGap', 1));
  await click(radio('well-COLUMN'));
  expect(radio('well-COLUMN').checked).toBe(true);
  await click(radio('well-INFILL'));
  expect(radio('well-INFILL').checked).toBe(true);
  expect(radio('infill-LOW_WALL').checked).toBe(true);
  expect(radio('well-COLUMN').checked).toBe(false);
  await click(radio('infill-FULL'));
  expect(radio('infill-FULL').checked).toBe(true);
  expect(q('stair-stepper-infillHeight')).toBeNull();
  await click(radio('infill-LOW_WALL'));
  expect(q('stair-stepper-infillHeight')).toBeTruthy();
  await click(radio('rail-inner-GLASS'));
  await click(radio('rail-outer-BAR'));
  await click(radio('newel-at-START'));
  await click(radio('newel-finial-FLAT'));
  await click(q('stair-save'));
  expect(saved()).toMatchObject({ type: 'U', well: { mode: 'INFILL', infill: { kind: 'LOW_WALL' } }, landing: { kind: 'WINDERS' },
    railings: { inner: { kind: 'GLASS' }, outer: { kind: 'BAR' }, newel: { at: 'START', finial: 'FLAT' } } });
  await click(radio('well-OPEN'));
  expect(radio('well-OPEN').checked).toBe(true);
});

it('help buttons: a one-sentence note opens, is linked, and Escape closes only it', async () => {
  await mount(baseHome());
  await toU();
  await click(radio('landing-WINDERS'));
  const ids = ['width', 'riserCount', 'treadDepth', 'innerRadius', 'flightGap'];
  await click(radio('type-L'));
  for (const id of ids.filter((i) => i !== 'flightGap')) expect(q(`stair-help-${id}`), id).toBeTruthy();
  await click(radio('type-U'));
  expect(q('stair-help-flightGap')).toBeTruthy();
  await click(radio('rail-inner-BALUSTER'));
  expect(q('stair-help-rail-inner-spacing')).toBeTruthy();
  expect(q('stair-help-edgeHeight')).toBeTruthy();
  const btn = q('stair-help-width')!;
  expect(btn.getAttribute('aria-expanded')).toBe('false');
  expect(q('stair-help-text-width')).toBeNull();
  await click(btn);
  expect(btn.getAttribute('aria-expanded')).toBe('true');
  expect(q('stair-help-text-width')!.textContent).toBe('homes.stairs.editor.help.width');
  expect(btn.getAttribute('aria-controls')).toBe(q('stair-help-text-width')!.id);
  await key(btn, 'Escape');
  expect(q('stair-help-text-width')).toBeNull();
  expect(btn.getAttribute('aria-expanded')).toBe('false');
  expect(q('stair-editor')).toBeTruthy(); // the dialog stayed open
  expect(q('stair-confirm')).toBeNull();
  await click(btn);
  await click(btn);
  expect(q('stair-help-text-width')).toBeNull();
});

it('every help and card text exists in en and tr', () => {
  const ids = ['outerDiameter', 'poleDiameter', 'wellDiameter', 'totalAngle', 'startAngle', 'width', 'riserCount', 'treadDepth', 'innerRadius', 'flightGap', 'edgeHeight', 'railSpacing'];
  const cards = ['STRAIGHT', 'L', 'U', 'SPIRAL', 'HELICAL', 'CW', 'CCW', 'LANDING', 'WINDERS', 'OPEN', 'COLUMN', 'LOW_WALL', 'FULL', 'RAIL_NONE', 'BALUSTER', 'GLASS', 'BAR', 'NEWEL_NONE', 'NEWEL_START', 'NEWEL_TURNS', 'NEWEL_START_TURNS', 'FINIAL_BALL', 'FINIAL_FLAT'];
  const presets = ['straight-simple', 'l-landing-glass', 'u-landing-balusters', 'u-winders-lowwall', 'spiral-pole', 'ours-1-2', 'ours-2-3'];
  for (const lang of [en, tr] as const) {
    const e = lang.homes.stairs.editor;
    const sub = (o: unknown) => o as Record<string, Record<string, string> | string>;
    for (const id of ids) expect(sub(e.help)[id], id).toEqual(expect.any(String));
    for (const id of cards) { expect(sub(e.card)[id], id).toEqual({ name: expect.any(String), hint: expect.any(String) }); }
    for (const id of presets) { expect(sub(e.preset)[id], id).toEqual({ name: expect.any(String), hint: expect.any(String) }); }
    for (const k of ['soon', 'presets', 'undo', 'presetApplied', 'undone', 'previewLabel', 'viewPlan', 'view3d', 'helpLabel']) expect(sub(e)[k], k).toEqual(expect.any(String));
  }
  expect(tr.homes.stairs.editor.card.LOW_WALL.hint).toBe('arada basamaklarla yükselen alçak duvar');
  expect(tr.homes.stairs.editor.card.U.hint).toBe('geri döner, iki kol yan yana');
});

it('Hazır örnekler: a card per preset (spiral enabled), tap applies, Geri al undoes, both are announced', async () => {
  await mount(baseHome());
  const cardsEl = q('stair-presets')!;
  expect(cardsEl.querySelectorAll('button[data-testid^="stair-preset-"]')).toHaveLength(7);
  expect(cardsEl.querySelectorAll('svg[data-drawing]')).toHaveLength(7);
  expect((q('stair-preset-spiral-pole') as HTMLButtonElement).disabled).toBe(false);
  expect((q('stair-undo') as HTMLButtonElement).disabled).toBe(true);
  expect(radio('type-STRAIGHT').checked).toBe(true);
  await click(q('stair-preset-u-winders-lowwall'));
  expect(radio('type-U').checked).toBe(true);
  expect(radio('landing-WINDERS').checked).toBe(true);
  expect(radio('well-INFILL').checked).toBe(true);
  expect(radio('infill-LOW_WALL').checked).toBe(true);
  expect(q('stair-announce')!.textContent).toBe('homes.stairs.editor.presetApplied');
  expect((q('stair-undo') as HTMLButtonElement).disabled).toBe(false);
  await click(q('stair-undo'));
  expect(radio('type-STRAIGHT').checked).toBe(true);
  expect(q('stair-announce')!.textContent).toBe('homes.stairs.editor.undone');
  expect((q('stair-undo') as HTMLButtonElement).disabled).toBe(true);
  await click(q('stair-preset-l-landing-glass'));
  expect(radio('type-L').checked).toBe(true);
  await click(q('stair-save'));
  expect(saved().type).toBe('L');
});

it('3B: the Plan tab is the default; 3B lazy-loads the dollhouse with the draft home, a trailing 150 ms rev, a stable focus and fill', async () => {
  await mount(baseHome());
  expect(q('stair-3d')).toBeNull();
  expect(stub.props).toHaveLength(0);
  const tabs = [...el.querySelectorAll('[role="tab"]')];
  expect(tabs.map((t) => t.textContent)).toEqual(['homes.stairs.editor.viewPlan', 'homes.stairs.editor.view3d']);
  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
  await click(tabs[1]);
  await act(async () => { await Promise.resolve(); });
  expect(q('dollhouse-stub')).toBeTruthy();
  expect(q('stair-view-upper')).toBeNull(); // plan-only control
  const first = lastProps();
  expect(first.fill).toBe(true);
  expect(first.draft).toEqual({ rev: 0 });
  expect(first.levelId).toBe('l1'); // P3-6h: opens on the lower level alone
  expect(first.levelMode).toBe('only');
  expect(first.focus).toBeTruthy();
  expect(first.home.connections.some((c) => c.id === 'stair-draft')).toBe(true);
  // Several quick edits: nothing until 150 ms after the last one, then a single bump.
  vi.useFakeTimers();
  try {
    await click(stepper('width', 1));
    await act(async () => { vi.advanceTimersByTime(100); });
    await click(stepper('width', 1));
    await act(async () => { vi.advanceTimersByTime(149); });
    expect(lastProps().draft).toEqual({ rev: 0 });
    expect(lastProps().home.connections.find((c) => c.id === 'stair-draft')!.params).toMatchObject({ width: 1.0 });
    await act(async () => { vi.advanceTimersByTime(2); });
    expect(lastProps().draft).toEqual({ rev: 1 });
    expect(q('dollhouse-stub')!.dataset.rev).toBe('1');
  } finally {
    vi.useRealTimers();
  }
  // The focus is by value the same after a parameter edit.
  expect(lastProps().focus).toEqual(first.focus);
  // Back to Plan unmounts it.
  await click(tabs[0]);
  expect(q('dollhouse-stub')).toBeNull();
});

it('applying the same preset twice announces again (a fresh node in the live region)', async () => {
  await mount(baseHome());
  await click(q('stair-preset-l-landing-glass'));
  const first = q('stair-announce')!.firstElementChild;
  expect(first!.textContent).toBe('homes.stairs.editor.presetApplied');
  await click(q('stair-preset-l-landing-glass'));
  const second = q('stair-announce')!.firstElementChild;
  expect(second).not.toBe(first);
  expect(second!.textContent).toBe('homes.stairs.editor.presetApplied');
});
