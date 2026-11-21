// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { homePlan, homeViewAngle, rotatePlanPoint, viewBoundsOf } from '@keyif/scene-engine';
import { fit, HomePlanSvg, planPointFromClient, pointNearPolygon } from './HomePlanSvg';
import type { HomeDetail } from './homes.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: { count?: number }) => (o?.count === undefined ? key : `${key}:${o.count}`), i18n: { resolvedLanguage: 'en' } }),
}));

type P = [number, number];
const deg = (d: number) => (d * Math.PI) / 180;
const W = 800, H = 520;
// A 1:1 rect, so a client pixel is a viewBox unit and the integer rounding of events costs about half a centimetre.
const RECT = { left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON: () => ({}) };
const turned = (poly: P[], d: number): P[] => poly.map((p) => rotatePlanPoint(p, deg(d)));
// The home as a scan captured 16 degrees off axis: its rooms are turned by 16 degrees in the home frame.
const roomA = turned([[0, 0], [6, 0], [6, 4], [0, 4]], 16);
const space = (id: string, polygon: P[]) => ({
  id, levelId: 'l0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: polygon, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
});
// A stair turned with the home (direction is the angle of the flights in the home frame).
const stairParams = { version: 1, type: 'STRAIGHT', origin: rotatePlanPoint([2, 1], deg(16)), direction: deg(16), width: 1, riserCount: 14, treadDepth: 0.25 };
const home = (withStair = true) => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '',
  levels: [{ id: 'l0', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l1', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('a', roomA), { ...space('b', roomA), levelId: 'l1' }], connections: withStair ? [{ id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params: stairParams }] : [],
}) as unknown as HomeDetail;

let root: ReturnType<typeof createRoot> | undefined;
let el: HTMLElement | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; el?.remove(); el = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function renderWith(h: HomeDetail, props: Partial<Parameters<typeof HomePlanSvg>[0]>) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root!.render(<HomePlanSvg home={h} levelId="l0" {...props} />); });
}
const ptr = (type: string, c: P, buttons = 1) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(c[0]), clientY: Math.round(c[1]), button: 0, buttons });

it('fit turns the drawing and unproject undoes both the fit and the turn (round trip at 16 degrees)', () => {
  const angle = deg(-16);
  const bounds = viewBoundsOf(roomA, angle)!;
  const f = fit(bounds, angle);
  for (const p of [[0, 0], [3.3, 1.7], [-2, 5], ...roomA] as P[]) {
    const back = f.unproject(f.project(p));
    expect(back[0]).toBeCloseTo(p[0], 9);
    expect(back[1]).toBeCloseTo(p[1], 9);
  }
  // The turned room is a straight rectangle on screen and fits inside the padded box.
  const screen = roomA.map(f.project);
  for (let i = 0; i < 4; i++) {
    const a = screen[i]!, b = screen[(i + 1) % 4]!;
    expect(Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]))).toBeLessThan(1e-6);
  }
  for (const [x, y] of screen) {
    expect(x).toBeGreaterThanOrEqual(W * 0.1 - 1e-6);
    expect(x).toBeLessThanOrEqual(W * 0.9 + 1e-6);
    expect(y).toBeGreaterThanOrEqual(H * 0.1 - 1e-6);
    expect(y).toBeLessThanOrEqual(H * 0.9 + 1e-6);
  }
  // With no angle it is the unturned fit (default: no rotation).
  const plain = fit({ minX: 0, minZ: 0, maxX: 6, maxZ: 4 });
  expect(plain.project([0, 0])[0]).toBeCloseTo(plain.project([0, 4])[0], 9);
});

it('planPointFromClient maps a tap back to home metres through the turn', () => {
  const angle = deg(-16);
  const f = fit(viewBoundsOf(roomA, angle)!, angle);
  const target: P = [2.4, 1.1];
  const [vx, vy] = f.project(target);
  const got = planPointFromClient(RECT, [vx, vy], { scale: 1, x: 0, y: 0 }, f.unproject)!;
  expect(got[0]).toBeCloseTo(2.4, 9);
  expect(got[1]).toBeCloseTo(1.1, 9);
});

it('draws the rooms and walls straight with a view angle, keeps text upright, and does not turn without one', async () => {
  const h = home(false);
  const angle = homeViewAngle(h);
  expect(angle).toBeCloseTo(deg(-16), 6);
  await renderWith(h, { viewAngle: angle });
  const pts = el!.querySelector('[data-testid="home-plan-room-a"] polygon')!.getAttribute('points')!.split(' ').map((s) => s.split(',').map(Number) as P);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    expect(Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]))).toBeLessThan(1e-3);
  }
  // Text is placed at a projected anchor and is never itself turned.
  const label = el!.querySelector('[data-testid="home-plan-label-a"]')!;
  expect(label.getAttribute('transform')).toBeNull();
  act(() => root?.unmount()); el!.remove();
  await renderWith(h, {});
  const slanted = el!.querySelector('[data-testid="home-plan-room-a"] polygon')!.getAttribute('points')!.split(' ').map((s) => s.split(',').map(Number) as P);
  expect(Math.min(Math.abs(slanted[0]![0] - slanted[1]![0]), Math.abs(slanted[0]![1] - slanted[1]![1]))).toBeGreaterThan(1);
});

it('a click maps to the home point at an angle, and the plan fit includes the turned extent', async () => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  const h = home(false);
  const angle = homeViewAngle(h);
  const onPlanPoint = vi.fn();
  await renderWith(h, { viewAngle: angle, onPlanPoint });
  const target: P = rotatePlanPoint([3, 2], deg(16)); // the room's centre
  const f = fit(viewBoundsOf(homePlan(h, 'l0').rooms.flatMap((r) => r.polygon), angle)!, angle);
  await act(async () => { el!.querySelector('svg')!.dispatchEvent(ptr('click', f.project(target))); });
  const [x, z] = onPlanPoint.mock.calls[0]![0] as P;
  expect(x).toBeCloseTo(target[0], 1);
  expect(z).toBeCloseTo(target[1], 1);
  // The room fills the padded box: the turned drawing was fitted, not the slanted home extent.
  const pts = el!.querySelector('[data-testid="home-plan-room-a"] polygon')!.getAttribute('points')!.split(' ').map((s) => s.split(',').map(Number) as P);
  const xs = pts.map((p) => p[0]!);
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(6 * Math.min((W * 0.8) / 6, (H * 0.8) / 4), 1);
});

it('the stair drag hit test uses the turned footprint', async () => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const h = home(true);
  const angle = homeViewAngle(h);
  const plan = homePlan(h, 'l0');
  const footprint = plan.stairs[0]!.footprint;
  const fitExtent = viewBoundsOf(plan.rooms.flatMap((r) => r.polygon).concat(footprint), angle)!;
  const f = fit(fitExtent, angle);
  const onStairDrag = vi.fn();
  await renderWith(h, { viewAngle: angle, fitExtent, dragStairId: 'c1', onStairDrag });
  const svg = el!.querySelector('svg')!;
  const cx = footprint.reduce((a, p) => a + p[0], 0) / footprint.length, cz = footprint.reduce((a, p) => a + p[1], 0) / footprint.length;
  // A point on screen that is inside the slanted rectangle's screen box but outside the rectangle itself: no hit.
  const screenPts = footprint.map(f.project);
  const box = { minX: Math.min(...screenPts.map((p) => p[0])), maxX: Math.max(...screenPts.map((p) => p[0])), minY: Math.min(...screenPts.map((p) => p[1])), maxY: Math.max(...screenPts.map((p) => p[1])) };
  const corner: P = [box.minX + 1, box.minY + 1];
  expect(pointNearPolygon(f.unproject(corner), footprint, 0.05)).toBe(false);
  await act(async () => { svg.dispatchEvent(ptr('pointerdown', corner)); svg.dispatchEvent(ptr('pointerup', corner, 0)); });
  expect(onStairDrag).not.toHaveBeenCalled();
  // The centre of the footprint hits, and the reported point is in home metres.
  await act(async () => { svg.dispatchEvent(ptr('pointerdown', f.project([cx, cz]))); });
  expect(onStairDrag).toHaveBeenCalledTimes(1);
  const [p0, phase] = onStairDrag.mock.calls[0]!;
  expect(phase).toBe('start');
  expect(p0[0]).toBeCloseTo(cx, 1);
  expect(p0[1]).toBeCloseTo(cz, 1);
  // A move of 0.5 m along the wall direction (screen right) comes back as a move along the wall in the home frame.
  const to = f.project([cx, cz]);
  await act(async () => { svg.dispatchEvent(ptr('pointermove', [to[0] + 0.5 * (f.ppm), to[1]])); });
  const move = onStairDrag.mock.calls.find((c) => c[1] === 'move')![0] as P;
  expect(move[0] - cx).toBeCloseTo(0.5 * Math.cos(deg(16)), 1);
  expect(move[1] - cz).toBeCloseTo(0.5 * Math.sin(deg(16)), 1);
});
