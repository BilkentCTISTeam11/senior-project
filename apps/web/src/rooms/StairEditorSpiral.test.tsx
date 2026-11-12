// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { StairEditorPanel } from './StairEditorPanel';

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
const home = () => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-b', 'l1', 'Salon'), space('s-c', 'l2', 'Landing')],
  connections: [],
}) as unknown as HomeDetail;

let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
async function mount() {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><StairEditorPanel home={home()} connectionId={null} onClose={() => {}} /></QueryClientProvider>); });
}
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });
beforeEach(() => {
  api.add.mockReset().mockResolvedValue({});
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 520, right: 800, bottom: 520, x: 0, y: 0, toJSON: () => ({}) });
});

const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (t: Element | null | undefined) => { await act(async () => { t!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const stepper = (id: string, which: 0 | 1) => q(`stair-stepper-${id}`)!.querySelectorAll('button')[which]!;
const val = (id: string) => Number(q(`stair-stepper-${id}`)!.dataset.value);
const radio = (id: string) => q(`stair-${id}`) as HTMLInputElement;
const saved = () => api.add.mock.calls.at(-1)![2].params;

it('Spiral type shows the Spiral section and hides the linear-only controls', async () => {
  await mount();
  expect(q('stair-section-spiral')).toBeNull();
  await click(radio('type-SPIRAL'));
  expect(radio('type-SPIRAL').checked).toBe(true);
  expect(q('stair-section-spiral')).toBeTruthy();
  for (const id of ['width', 'treadDepth', 'flightSplit', 'landingDepth']) expect(q(`stair-stepper-${id}`), id).toBeNull();
  expect(q('stair-steps-toggle')).toBeNull();
  expect(q('stair-turn-LEFT')).toBeNull();
  expect(q('stair-section-merdiven')).toBeNull();
  expect(q('stair-section-goz')).toBeNull();
  expect(q('stair-stepper-poleDiameter')).toBeNull();
  expect(q('stair-stepper-innerDiameter')).toBeTruthy();
  expect(q('stair-radial-derived')!.textContent).toContain('homes.stairs.editor.derivedGoing');
  expect(q('stair-stepper-riserCount')).toBeTruthy();
  expect(q('stair-rotate')!.textContent).toContain('homes.stairs.editor.rotate15');
  expect(q('stair-flip')).toBeTruthy();
  // Helezon: same section, well label, 5 cm steps.
  await click(radio('type-HELICAL'));
  expect(q('stair-section-spiral')).toBeTruthy();
  expect(val('innerDiameter')).toBeCloseTo(0.6, 5);
  await click(stepper('innerDiameter', 1));
  expect(val('innerDiameter')).toBeCloseTo(0.65, 5);
});

it('steppers dispatch setRadial values with clamps; rotate and flip work; save carries v3 radial params', async () => {
  await mount();
  await click(radio('type-SPIRAL'));
  expect(val('outerDiameter')).toBeCloseTo(1.6, 5);
  await click(stepper('outerDiameter', 1));
  expect(val('outerDiameter')).toBeCloseTo(1.65, 5);
  await click(stepper('outerDiameter', 0));
  await click(stepper('outerDiameter', 0));
  expect(val('outerDiameter')).toBeCloseTo(1.55, 5);
  expect(val('innerDiameter')).toBeCloseTo(0.12, 5);
  await click(stepper('innerDiameter', 1));
  expect(val('innerDiameter')).toBeCloseTo(0.13, 5);
  expect(val('totalAngle')).toBe(360);
  await click(stepper('totalAngle', 0));
  expect(val('totalAngle')).toBe(270);
  await click(stepper('totalAngleFine', 1));
  expect(val('totalAngle')).toBe(285);
  for (let i = 0; i < 6; i++) await click(stepper('totalAngle', 1));
  expect(val('totalAngle')).toBe(450);
  expect((stepper('totalAngle', 1) as HTMLButtonElement).disabled).toBe(true);
  const a0 = val('startAngle');
  await click(stepper('startAngle', 1));
  expect(val('startAngle')).toBeCloseTo(a0 + 15, 1);
  await click(q('stair-rotate'));
  expect(val('startAngle')).toBeCloseTo(a0 + 30, 1);
  await click(stepper('startAngle', 0));
  expect(val('startAngle')).toBeCloseTo(a0 + 15, 1);
  expect(radio('rotation-CCW').checked).toBe(true);
  await click(q('stair-flip'));
  expect(radio('rotation-CW').checked).toBe(true);
  await click(radio('rotation-CCW'));
  expect(radio('rotation-CCW').checked).toBe(true);
  await click(q('stair-save'));
  expect(saved()).toMatchObject({ version: 3, type: 'SPIRAL', radial: { outerRadius: 0.775, innerRadius: 0.065, totalAngle: 450, rotation: 'CCW' } });
});

it('help sentences open for the spiral steppers; switching back to U works and the preset applies and undoes', async () => {
  await mount();
  await click(radio('type-SPIRAL'));
  await click(q('stair-help-outerDiameter'));
  expect(q('stair-help-text-outerDiameter')!.textContent).toBe('homes.stairs.editor.help.outerDiameter');
  expect(tr.homes.stairs.editor.help.outerDiameter).toBe('Merdivenin kapladığı dairenin çapı.');
  expect(tr.homes.stairs.editor.help.poleDiameter).toBe('Ortadaki taşıyıcı direğin kalınlığı.');
  expect(tr.homes.stairs.editor.help.totalAngle).toBe('Merdivenin alttan üste kaç derece döndüğü; tam tur 360°.');
  expect(tr.homes.stairs.editor.help.startAngle).toBe('İlk basamağın hangi yöne baktığı.');
  expect(en.homes.stairs.editor.help.totalAngle).toContain('360');
  await click(radio('type-U'));
  expect(q('stair-section-spiral')).toBeNull();
  expect(q('stair-stepper-width')).toBeTruthy();
  await click(q('stair-save'));
  expect(saved()).toMatchObject({ type: 'U' });
  expect(saved().radial).toBeUndefined();

  await click(q('stair-preset-spiral-pole'));
  expect(radio('type-SPIRAL').checked).toBe(true);
  expect(q('stair-section-spiral')).toBeTruthy();
  await click(q('stair-undo'));
  expect(radio('type-U').checked).toBe(true);
});

it('curved stairs hide the wall handrail and turn newels, keep edge height; leaving U for Spiral resets them', async () => {
  await mount();
  await click(q('stair-preset-u-landing-balusters'));
  expect(radio('newel-at-START_TURNS').checked).toBe(true);
  await click(radio('type-SPIRAL'));
  expect(q('stair-wall-handrail-NONE')).toBeNull();
  expect(q('stair-newel-at-TURNS')).toBeNull();
  expect(q('stair-newel-at-START_TURNS')).toBeNull();
  expect(radio('newel-at-START').checked).toBe(true);
  expect(q('stair-stepper-edgeHeight')).toBeTruthy();
  await click(q('stair-save'));
  expect(saved().railings).toMatchObject({ wallHandrail: 'NONE', newel: { at: 'START' } });
});
