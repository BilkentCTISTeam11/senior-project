// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import type { StairWarningCode } from '@keyif/scene-engine';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { StairEditorPanel, type StairEditorCloseReason } from './StairEditorPanel';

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

const hall = [[0, 0], [12, 0], [12, 8], [0, 8]];
const big = [[0, 0], [6, 0], [6, 4], [0, 4]];
const space = (id: string, levelId: string, name: string, poly: number[][], extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, floorPolygon: poly, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [], hasCapturedStairs: true },
  ...extra,
});
const baseHome = (connections: unknown[] = []) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1', 'Hall', hall, { kind: 'STAIR_HALL' }), space('s-b', 'l1', 'Salon', big), space('s-c', 'l2', 'Landing', big), space('s-d', 'l1', 'Kitchen', big, { elevation: 0 }), space('s-bad', 'l2', 'Unplaced', big, { placed: false })],
  connections,
}) as unknown as HomeDetail;
const stored = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
const row = (params: unknown = stored) => ({ id: 'c1', kind: 'STAIR', spaceAId: 's-b', spaceBId: 's-c', openingAId: null, openingBId: null, stale: false, params, source: 'USER' });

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
  api.add.mockReset().mockResolvedValue({});
  api.update.mockReset().mockResolvedValue({});
  api.del.mockReset().mockResolvedValue(undefined);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 520, right: 800, bottom: 520, x: 0, y: 0, toJSON: () => ({}) });
});

const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (target: Element | null | undefined) => { await act(async () => { target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const stepper = (id: string, which: 0 | 1) => q(`stair-stepper-${id}`)!.querySelectorAll('button')[which]!;
const value = (id: string) => q(`stair-stepper-${id}`)!.querySelector('output')!.textContent;
const radio = (id: string) => q(`stair-${id}`) as HTMLInputElement;
const toU = async () => { await click(el.querySelector('input[name="stair-type"][value="U"]')); for (let i = 0; i < 4; i++) await click(q('stair-down')); }; // the U sticks out of the hall's wall by 0.3 m after the switch: move it in
const saved = () => api.add.mock.calls.at(-1)![2].params;

it('Merdiven: L/U only; winders radio, count, core radius (L) and gap (U) dispatch', async () => {
  await mount(baseHome());
  expect(q('stair-section-merdiven')).toBeNull();
  await toU();
  expect(q('stair-section-merdiven')!.tagName).toBe('FIELDSET');
  expect(q('stair-section-merdiven')!.querySelector('legend')).toBeTruthy();
  expect(q('stair-stepper-winderCount')).toBeNull();
  await click(radio('landing-WINDERS'));
  expect(radio('landing-WINDERS').checked).toBe(true);
  expect(value('winderCount')).toBe('2');
  await click(stepper('winderCount', 1));
  expect(value('winderCount')).toBe('3');
  expect(q('stair-stepper-innerRadius')).toBeNull(); // U pivots on the well
  const gap0 = Number(q('stair-stepper-flightGap')!.dataset.value);
  await click(stepper('flightGap', 1));
  expect(Number(q('stair-stepper-flightGap')!.dataset.value)).toBeCloseTo(gap0 + 0.05, 5);
  await click(el.querySelector('input[name="stair-type"][value="L"]'));
  expect(q('stair-stepper-innerRadius')).toBeTruthy();
  expect(q('stair-stepper-flightGap')).toBeNull();
  await click(stepper('innerRadius', 1));
  expect(value('innerRadius')).toBe('homes.stairs.editor.cm|16');
  await click(q('stair-save'));
  expect(saved().landing).toMatchObject({ kind: 'WINDERS', winderCount: 3, innerRadius: 0.16 });
  expect(saved().version).toBe(2);
});

it('Göz: U with a gap only; open / column / infill controls dispatch', async () => {
  await mount(baseHome());
  expect(q('stair-section-goz')).toBeNull();
  await click(el.querySelector('input[name="stair-type"][value="L"]'));
  expect(q('stair-section-goz')).toBeNull();
  // The L re-seats the stair at the far wall; the U then stays inside the hall when moved a little back (not down as `toU` does from a straight stair).
  await click(el.querySelector('input[name="stair-type"][value="U"]'));
  for (let i = 0; i < 3; i++) await click(q('stair-up'));
  expect(q('stair-section-goz')).toBeTruthy();
  await click(stepper('flightGap', 1)); await click(stepper('flightGap', 1)); // room for a column
  await click(radio('well-COLUMN'));
  expect(q('stair-stepper-columnSize')).toBeTruthy();
  const s0 = Number(q('stair-stepper-columnSize')!.dataset.value);
  await click(stepper('columnSize', 0));
  expect(Number(q('stair-stepper-columnSize')!.dataset.value)).toBeLessThan(s0);
  await click(radio('column-shape-ROUND'));
  expect(q('stair-infill-hint')!.textContent).toBe('homes.stairs.editor.infillHint'); // the Dolgu row is labelled but empty until Göz = Dolu
  expect(q('stair-infill-LOW_WALL')).toBeNull();
  await click(radio('well-INFILL'));
  expect(q('stair-infill-hint')).toBeNull();
  expect(radio('infill-LOW_WALL').checked).toBe(true);
  const h0 = Number(q('stair-stepper-infillHeight')!.dataset.value);
  await click(stepper('infillHeight', 1));
  expect(Number(q('stair-stepper-infillHeight')!.dataset.value)).toBeCloseTo(h0 + 0.05, 5);
  // Retest: the top-rail checkbox sits in the Korkuluk section next to the wall handrail, with its hint (not in Göz), and only for a low wall.
  expect(q('stair-section-goz')!.contains(q('stair-infill-handrail'))).toBe(false);
  expect(q('stair-section-korkuluk')!.contains(q('stair-infill-handrail'))).toBe(true);
  expect(q('stair-infill-handrail-hint')!.textContent).toBe('homes.stairs.editor.handrailOnTopHint');
  await click(q('stair-infill-handrail'));
  await click(q('stair-save'));
  expect(saved().well).toMatchObject({ mode: 'INFILL', infill: { kind: 'LOW_WALL', handrailOnTop: false } });
  await click(radio('infill-FULL'));
  expect(q('stair-infill-handrail')).toBeNull();
  expect(q('stair-stepper-infillHeight')).toBeNull();
  await click(radio('well-OPEN'));
  expect(q('stair-stepper-infillHeight')).toBeNull();
});

it('Göz: the Kolon radio is disabled with a reason while the gap is 10 cm or less', async () => {
  await mount(baseHome());
  await toU(); // default U gap is 0.10 m
  expect(radio('well-COLUMN').disabled).toBe(true);
  expect(q('stair-column-hint')!.textContent).toBe('homes.stairs.editor.columnNeedsGap');
  expect(radio('well-INFILL').disabled).toBe(false);
  await click(stepper('flightGap', 1));
  expect(radio('well-COLUMN').disabled).toBe(false);
  expect(q('stair-column-hint')).toBeNull();
});

it('Korkuluk: per side, edge height, wall handrail, newels, finial and guard dispatch', async () => {
  await mount(baseHome());
  expect(q('stair-stepper-rail-inner-height')).toBeNull(); // type None
  await click(radio('rail-inner-BALUSTER'));
  await click(radio('rail-outer-GLASS'));
  const h0 = Number(q('stair-stepper-rail-inner-height')!.dataset.value);
  await click(stepper('rail-inner-height', 1));
  expect(Number(q('stair-stepper-rail-inner-height')!.dataset.value)).toBeCloseTo(h0 + 0.05, 5);
  await click(stepper('rail-inner-spacing', 1));
  await click(stepper('edgeHeight', 1));
  await click(radio('wall-handrail-BOTH'));
  expect(q('stair-newel-finial-BALL')).toBeNull();
  await click(radio('newel-at-START_TURNS'));
  await click(radio('newel-finial-BALL'));
  await click(q('stair-stairwell-guard'));
  await click(q('stair-save'));
  expect(saved().railings).toMatchObject({
    inner: { kind: 'BALUSTER', height: 0.95, spacing: 0.13 }, outer: { kind: 'GLASS' }, edgeHeight: 1.15,
    wallHandrail: 'BOTH', newel: { at: 'START_TURNS', finial: 'BALL' }, stairwellGuard: false,
  });
});

it('Yönetmelik: collapsed, lists 11 items, Asansör var changes RISER_MAX, nothing is stored', async () => {
  await mount(baseHome());
  expect(q('stair-compliance')).toBeNull();
  expect(q('stair-section-yonetmelik')!.textContent).toContain('homes.stairs.compliance.note');
  await click(q('stair-compliance-toggle'));
  expect(q('stair-compliance')!.querySelectorAll('li')).toHaveLength(11);
  expect(q('stair-compliance-RISER_MAX')!.dataset.status).toBe('FAIL'); // 17.5 cm > 16
  await click(q('stair-has-lift'));
  expect(q('stair-compliance-RISER_MAX')!.dataset.status).toBe('OK'); // <= 18 with a lift
  await click(q('stair-save'));
  expect(JSON.stringify(saved())).not.toContain('hasLift');
});

it('read-only NEWER_VERSION: banner, placeholder draft hidden, no save', async () => {
  await mount(baseHome([row({ ...stored, version: 4 })]), 'c1');
  expect(q('stair-readonly')!.dataset.reason).toBe('NEWER_VERSION');
  expect(q('stair-readonly')!.textContent).toBe('homes.stairs.editor.readOnlyNewer');
  expect(q('stair-replace-defaults')).toBeNull();
  for (const id of ['stair-section-merdiven', 'stair-section-goz', 'stair-section-korkuluk', 'stair-section-yonetmelik', 'stair-stepper-width', 'stair-space-lower', 'stair-fit', 'stair-warnings']) expect(q(id), id).toBeNull();
  expect(q('stair-view-upper')).toBeNull(); // no plan of the placeholder draft
  expect(el.querySelector('[data-testid^="home-plan"]')).toBeNull();
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true);
});

it('read-only INVALID: banner and Varsayılanla değiştir makes it editable on defaults', async () => {
  await mount(baseHome([row({ junk: true })]), 'c1');
  expect(q('stair-readonly')!.dataset.reason).toBe('INVALID');
  expect(q('stair-section-korkuluk')).toBeNull();
  expect(q('stair-stepper-width')).toBeNull();
  await click(q('stair-replace-defaults'));
  expect(q('stair-readonly')).toBeNull();
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(false);
});

it('409 STAIR_VERSION_DOWNGRADE shows the refresh message', async () => {
  api.update.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'STAIR_VERSION_DOWNGRADE', message: 'x' } as never));
  await mount(baseHome([row()]), 'c1');
  await click(stepper('width', 1));
  await click(q('stair-save'));
  expect(q('stair-error')!.textContent).toBe('homes.stairs.changedNewer');
  expect(tr.homes.stairs.changedNewer).toBe('Bu merdiven daha yeni bir sürümle kaydedilmiş; sayfayı yenileyin.');
});

it('every StairWarningCode has en and tr text (and compliance codes too)', () => {
  const codes: Record<StairWarningCode, true> = {
    RISER_HIGH: true, RISER_LOW: true, TREAD_SHORT: true, BLONDEL: true, WIDTH_NARROW: true, RISER_UNEVEN: true, RISER_COUNT: true, RISE_INVALID: true,
    WINDER_NARROW: true, WINDER_GOING: true, WINDERS_UNFIT: true, WELL_COLUMN_CLAMPED: true, STRUCTURAL_NOTE: true, STAIRWELL_UNDER_WALL: true,
    SPIRAL_WIDTH: true, SPIRAL_GOING: true, SPIRAL_NARROW: true, SPIRAL_DIAMETER: true, SPIRAL_HEADROOM: true, STAIR_OVERLAP: true, STAIR_ROOM_NOT_ELIGIBLE: true, STAIR_FLOOR_MISMATCH: true, RAILING_IN_WALL: true,
  };
  for (const loc of [en, tr]) {
    const w = loc.homes.stairs.warnings as Record<string, string>;
    // STAIR_ROOM_NOT_ELIGIBLE is an error with its own texts (editor.notEligibleNote, editor.issueRoomNotEligible), never a comfort warning line.
    for (const c of Object.keys(codes).filter((code) => code !== 'STAIR_ROOM_NOT_ELIGIBLE')) expect(w[c], c).toBeTruthy();
    expect(Object.keys(loc.homes.stairs.compliance.codes)).toHaveLength(12);
  }
  expect(tr.homes.stairs.warnings.WELL_COLUMN_CLAMPED).toContain('{{cm}}');
  expect(tr.homes.stairs.warnings.STRUCTURAL_NOTE).toBe('Kolon ya da tam dolgu üst kat döşemesine dayanıyor; statik mühendis görüşü gerekir.');
});

it('WINDERS_UNFIT shows the riser count, not a cm conversion', async () => {
  const l = { version: 2, type: 'L', turn: 'LEFT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 5, flightSplit: 2, treadDepth: 0.27, landing: { kind: 'WINDERS', winderCount: 4 } };
  await mount(baseHome([row(l)]), 'c1');
  const text = q('stair-warning-WINDERS_UNFIT')!.textContent!;
  expect(text).toMatch(/^homes\.stairs\.warnings\.WINDERS_UNFIT\|\d{1,2}$/); // a riser count (e.g. 10), never e.g. 1000
  expect(Number(text.split('|')[1])).toBeLessThan(40);
});

it('Göz shows for U with no gap as a disabled group with the reason', async () => {
  await mount(baseHome());
  await toU();
  await click(stepper('flightGap', 0)); // 0.10 -> 0.05
  await click(stepper('flightGap', 0)); // -> 0
  expect(q('stair-section-goz')).toBeTruthy();
  expect(q('stair-no-gap')!.textContent).toBe('homes.stairs.editor.noGap');
  expect([...q('stair-section-goz')!.querySelectorAll('input')].every((i) => i.disabled)).toBe(true);
});

it('steppers disable at their bounds, expose spinbutton values, and the column hint is linked', async () => {
  await mount(baseHome());
  await toU();
  expect(radio('well-COLUMN').getAttribute('aria-describedby')).toBe('stair-column-hint');
  await click(radio('landing-WINDERS'));
  expect(stepper('winderCount', 0).disabled).toBe(true); // 2 is the minimum
  await click(stepper('winderCount', 1)); await click(stepper('winderCount', 1));
  expect(stepper('winderCount', 1).disabled).toBe(true); // 4 is the maximum
  const out = q('stair-stepper-winderCount')!.querySelector('output')!;
  expect(out.getAttribute('role')).toBe('spinbutton');
  expect(out.getAttribute('aria-valuenow')).toBe('4');
  expect(out.getAttribute('aria-valuetext')).toBe('4');
  expect(stepper('flightGap', 0).disabled).toBe(false); // winders raised the gap to 0.30
  await click(stepper('flightGap', 0)); await click(stepper('flightGap', 0)); // 0.20 floor under winders
  expect(stepper('flightGap', 0).disabled).toBe(true);
});

it('compliance values show one decimal in cm', async () => {
  await mount(baseHome());
  await click(q('stair-compliance-toggle'));
  expect(q('stair-compliance-RISER_MAX')!.textContent).toContain('homes.stairs.editor.cm|17.5');
});
