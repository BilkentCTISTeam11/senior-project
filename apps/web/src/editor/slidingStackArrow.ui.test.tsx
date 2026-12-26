// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { wallsOf } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { FloorPlanView } from './FloorPlanView';
import { slideStackArrow } from './slidingDoorUi';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }), initReactI18next: { type: '3rdParty', init: () => {} } }));
// P3-6i: the plan's home-stairs layer reads the API client, which these tests do not load.
vi.mock('./PlanHomeStairs', () => ({ PlanHomeStairs: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// CV2-16g1b-1b-UI (optional item): the plan shows a short arrow for the side a sliding door's leaf stacks to.
const polygon = rectangularRoomPolygon(6, 3);
const room = (swing: string): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: polygon, ceilingHeight: 2.7,
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 2, swing: swing as never }],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});
const product = (id: string, operation: 'SINGLE_LEAF' | 'SLIDING', slideMode: 'SURFACE' | 'POCKET' | 'IN_FRAME' | null, width = 1): EditorProduct =>
  ({
    id, slug: id, name: id, price: 0, currency: 'TRY', width, depth: 0.1, height: 2.2, anchorType: 'WALL', allowedAnchors: ['WALL'],
    categorySlug: 'kapi', fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
    asset: null, assetVersions: [],
    opening: { productId: id, openingType: 'DOOR', operation, slideMode, slideDepth: 0.1, stackHint: 'LEFT', clearWidth: 0.9, clearHeight: 2.1 },
  }) as unknown as EditorProduct;
const barn = product('barn', 'SLIDING', 'SURFACE');
const hinged = product('hinged', 'SINGLE_LEAF', null);
const nullMode = product('nullMode', 'SLIDING', null);
const frame = product('frame', 'SLIDING', 'IN_FRAME');
const pocket = product('pocket', 'SLIDING', 'POCKET', 0.9);
const barnRight = { ...product('barnRight', 'SLIDING', 'SURFACE'), opening: { ...product('x', 'SLIDING', 'SURFACE').opening!, productId: 'barnRight', stackHint: 'RIGHT' } } as EditorProduct;

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const render = (swing: string, productId: string | null) => {
  useEditorStore.getState().load({
    designId: 'd', roomId: 'room', name: 'D', version: 1, room: room(swing),
    scene: { ...emptyScene('room'), openings: productId ? [{ openingId: 'door', productId }] : [] },
    products: [barn, hinged, nullMode, frame, pocket, barnRight],
  });
  act(() => root.render(<FloorPlanView />));
  return container.querySelector<SVGPolylineElement>('[data-testid="slide-stack"]');
};
/** The along-wall coordinate of a plan point on wall 0. */
const along = (p: string) => {
  const w = wallsOf(polygon)[0]!;
  const [x, z] = p.split(',').map(Number) as [number, number];
  return (x - w.start[0]) * w.dir[0] + (z - w.start[1]) * w.dir[1];
};
const pointsOf = (el: SVGPolylineElement) => el.getAttribute('points')!.split(' ');

it('draws the stack arrow from the left edge of the hole toward the start of the wall for INWARD_LEFT', () => {
  const arrow = render('INWARD_LEFT', 'barn')!;
  expect(arrow.getAttribute('data-side')).toBe('LEFT');
  const [from, tip] = pointsOf(arrow);
  expect(along(from!)).toBeCloseTo(2, 6);
  expect(along(tip!)).toBeCloseTo(2 - 0.6, 6); // as long as the leaf (1.0 m), capped at 0.6 m
});

it('draws it from the right edge of the hole toward the end of the wall for INWARD_RIGHT', () => {
  const arrow = render('INWARD_RIGHT', 'barn')!;
  expect(arrow.getAttribute('data-side')).toBe('RIGHT');
  const [from, tip] = pointsOf(arrow);
  expect(along(from!)).toBeCloseTo(2.9, 6);
  expect(along(tip!)).toBeCloseTo(2.9 + 0.6, 6);
});

it('sits just inside the room, off the wall line', () => {
  const arrow = render('INWARD_LEFT', 'barn')!;
  const w = wallsOf(polygon)[0]!;
  const [x, z] = pointsOf(arrow)[0]!.split(',').map(Number) as [number, number];
  const inward = (x - w.start[0]) * w.inwardNormal[0] + (z - w.start[1]) * w.inwardNormal[1];
  expect(inward).toBeGreaterThan(0.05);
  expect(inward).toBeLessThan(0.3);
});

it('draws nothing for a hinged door, no product, a NULL-mode SLIDING product (it still swings) or an in-frame (sürme) door', () => {
  expect(render('INWARD_LEFT', 'hinged')).toBeNull();
  expect(render('INWARD_LEFT', null)).toBeNull();
  expect(render('INWARD_LEFT', 'nullMode')).toBeNull();
  expect(render('INWARD_LEFT', 'frame')).toBeNull();
  expect(render('NONE', 'frame')).toBeNull();
});

it('draws a pocket door too, and with swing NONE points to the effective side (stackHint, else LEFT)', () => {
  expect(render('INWARD_RIGHT', 'pocket')!.getAttribute('data-side')).toBe('RIGHT');
  expect(render('NONE', 'barn')!.getAttribute('data-side')).toBe('LEFT');
  expect(render('NONE', 'barnRight')!.getAttribute('data-side')).toBe('RIGHT');
});

it('slideStackArrow: the arrow is at least 0.2 and at most 0.6 m long', () => {
  expect(slideStackArrow(product('p', 'SLIDING', 'POCKET', 0.1), { swing: 'INWARD_LEFT', width: 0.9 })!.length).toBe(0.2);
  expect(slideStackArrow(product('p', 'SLIDING', 'POCKET', 0.45), { swing: 'INWARD_RIGHT', width: 0.9 })).toEqual({ side: 'RIGHT', length: 0.45 });
});
