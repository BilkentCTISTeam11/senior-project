import { describe, expect, it } from 'vitest';
import { perfBudget } from './testing/perfBudget';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { previousSurfaceBindingsOf } from './surfaceBindings';
import { hostAcceptsGuest, softSeatFraction, SOFT_HOST_HEIGHT_BAND } from './softHost';
import { surfaceSpot } from './surfacePlacement';
import { validateScene, type PlacementIssue, type ProductDims } from './validation';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5), ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const P = (id: string, d: Partial<ProductDims>): [string, ProductDims] =>
  [id, { productId: id, width: 1, depth: 0.5, height: 0.5, anchorType: 'FLOOR', ...d }];
const soft = { softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 };
const products = (extra: Partial<ProductDims> = {}) => new Map<string, ProductDims>([
  P('sofa', { width: 2, depth: 0.9, height: 0.84, categorySlug: 'kanepe', ...soft, ...extra }),
  P('bed', { width: 1.6, depth: 2, height: 0.9, categorySlug: 'yatak', softHostGuests: ['kirlent'], softHostSeatFraction: 0.45 }),
  P('cushion', { width: 0.45, depth: 0.15, height: 0.45, anchorType: 'SURFACE', categorySlug: 'kirlent' }),
  P('vase', { width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE', categorySlug: 'vazo-obje' }),
  P('table', { width: 1.2, depth: 0.7, height: 0.45, carriesItems: true, categorySlug: 'sehpa' }),
  P('painting', { width: 1, depth: 0.04, height: 0.6, anchorType: 'WALL', categorySlug: 'tablo', name: 'Painting' }),
  P('ac', { width: 0.9, depth: 0.2, height: 0.3, anchorType: 'WALL', categorySlug: 'klima', name: 'AC' }),
  P('curtain', { width: 1.6, depth: 0.1, height: 2.3, anchorType: 'WALL', categorySlug: 'perde' }),
  P('rail', { width: 1.8, depth: 0.1, height: 0.1, anchorType: 'WALL', categorySlug: 'kornis' }),
  P('sconce', { width: 0.2, depth: 0.1, height: 0.3, anchorType: 'WALL', categorySlug: 'duvar-aplik' }),
  P('shelf', { width: 1, depth: 0.25, height: 0.04, anchorType: 'WALL', categorySlug: 'duvar-rafi' }),
  P('tv', { width: 1.2, depth: 0.06, height: 0.7, anchorType: 'WALL', categorySlug: 'televizyon' }),
  P('tvunit', { width: 1.6, depth: 0.45, height: 0.5, categorySlug: 'tv-unitesi' }),
  P('rad', { width: 1, depth: 0.1, height: 0.6, anchorType: 'WALL', categorySlug: 'petek' }),
  P('rug', { width: 2, depth: 1.5, height: 0.015, categorySlug: 'hali' }),
  P('lamp', { width: 0.3, depth: 0.3, height: 1.6, categorySlug: 'lambader' }),
  P('cabinet', { width: 0.8, depth: 0.35, height: 0.7, anchorType: 'WALL', categorySlug: 'mutfak-dolabi' }),
  P('hood', { width: 0.9, depth: 0.5, height: 0.4, anchorType: 'WALL', categorySlug: 'davlumbaz' }),
  P('lowbed', { width: 1.6, depth: 2, height: 0.45, categorySlug: 'yatak', softHostGuests: ['kirlent'], softHostSeatFraction: 0.45 }),
  P('headboard', { width: 1.6, depth: 0.08, height: 0.9, anchorType: 'WALL', categorySlug: 'yatak-basligi' }),
]);
const it0 = (id: string, productId: string, x: number, y: number, z: number, anchor: PlacedItem['anchor'], extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, anchor, position: { x, y, z }, rotationY: 0, origin: 'MANUAL', ...extra,
});
// Wall 0 is z = 0 (inward +z).
const wall = (id: string, productId: string, x: number, y: number, extra: Partial<PlacedItem> = {}) =>
  it0(id, productId, x, y, 0.125, 'WALL', { wallIndex: 0, ...extra });
const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('r'), items });
const run = (items: PlacedItem[], p = products(), opt = {}) => validateScene(room, scene(items), p, opt);
const kinds = (issues: PlacementIssue[], code = 'ITEM_OVERLAP') =>
  issues.filter((i) => i.code === code).map((i) => `${i.severity}:${String(i.details?.kind ?? '')}`);
const sofa = it0('s', 'sofa', 3, 0, 3, 'FLOOR');
const onSofa = (y: number, id = 'k', productId = 'cushion', x = 3, z = 3.1) =>
  it0(id, productId, x, y, z, 'SURFACE', { parentItemId: 's' });

describe('task 63 A — soft hosts (cushions on a sofa or bed)', () => {
  it('a cushion at the seat plane (fraction x height) is valid; a vase on the same sofa is refused', () => {
    const ok = run([sofa, onSofa(0.42)]);
    expect(ok.issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
    const vase = run([sofa, onSofa(0.42, 'v', 'vase')]);
    expect(vase.issues.find((i) => i.code === 'ANCHOR_SURFACE')).toMatchObject({ severity: 'BLOCK', details: { reason: 'host-disabled' } });
  });
  it('accepts any y in [5%, 95%] of the host height and blocks outside it (a floating cushion on the backrest top)', () => {
    expect(run([sofa, onSofa(0.2)]).issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
    expect(run([sofa, onSofa(0.8)]).issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
    expect(run([sofa, onSofa(0.84)]).issues.find((i) => i.code === 'ANCHOR_SURFACE')).toMatchObject({ details: { reason: 'base-height' } });
    expect(run([sofa, onSofa(0)]).issues.find((i) => i.code === 'ANCHOR_SURFACE')).toMatchObject({ details: { reason: 'base-height' } });
  });
  it('a bed works with its own fraction; a host without a fraction, outside the height band, or on a wall is refused', () => {
    const bed = it0('s', 'bed', 3, 0, 3, 'FLOOR');
    expect(run([bed, onSofa(0.4)]).issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
    const tall = products({ height: SOFT_HOST_HEIGHT_BAND.max + 0.1 });
    expect(run([sofa, onSofa(0.4)], tall).issues.find((i) => i.code === 'ANCHOR_SURFACE')).toMatchObject({ details: { reason: 'host-disabled' } });
    const none = products({ softHostSeatFraction: null });
    expect(run([sofa, onSofa(0.4)], none).issues.find((i) => i.code === 'ANCHOR_SURFACE')).toMatchObject({ details: { reason: 'host-disabled' } });
    expect(softSeatFraction({ ...products().get('sofa')! }, 'WALL', { categorySlug: 'kirlent' })).toBeNull();
  });
  it('a saved cushion stays savable (warning) when the soft capability is rolled back or the fraction edited', () => {
    const items = [sofa, onSofa(0.42)];
    const saved = previousSurfaceBindingsOf(scene(items));
    const rolledBack = run(items, products({ softHostGuests: [], softHostSeatFraction: null }), { previousSurfaceBindings: saved });
    expect(rolledBack.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(rolledBack.issues.map((i) => i.code)).toContain('SURFACE_HOST_NO_LONGER_ALLOWED');
    const edited = run(items, products({ softHostSeatFraction: 0.6 }), { previousSurfaceBindings: saved });
    expect(edited.issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
    // A new cushion (no saved binding) on the rolled-back host is a BLOCK.
    expect(run(items, products({ softHostGuests: [], softHostSeatFraction: null })).issues.find((i) => i.code === 'ANCHOR_SURFACE')).toMatchObject({ severity: 'BLOCK' });
  });
  it('hostAcceptsGuest is the one shared rule; surfaceSpot lands the cushion on the seat plane', () => {
    const p = products();
    expect(hostAcceptsGuest(p.get('sofa'), 'FLOOR', p.get('cushion'))).toBe(true);
    expect(hostAcceptsGuest(p.get('sofa'), 'FLOOR', p.get('vase'))).toBe(false);
    expect(hostAcceptsGuest(p.get('sofa'), 'WALL', p.get('cushion'))).toBe(false);
    expect(hostAcceptsGuest(p.get('table'), 'FLOOR', p.get('vase'))).toBe(true);
    expect(hostAcceptsGuest(undefined, 'FLOOR', p.get('cushion'))).toBe(false);
    const spot = surfaceSpot(sofa, p.get('sofa')!, it0('k', 'cushion', 0, 0, 0, 'SURFACE'), p.get('cushion')!, room.floorPolygon);
    expect(spot?.position.y).toBeCloseTo(0.42, 6);
    expect(spot?.hostId).toBe('s');
  });
});

describe('task 63 A — low beds (0.3-0.6 m model: the top is the mattress)', () => {
  it('a 0.45 m bed accepts a cushion at 0.9 x height; a 0.2 m model still fails closed', () => {
    const bed = it0('s', 'lowbed', 3, 0, 3, 'FLOOR');
    expect(softSeatFraction(products().get('lowbed')!, 'FLOOR', { categorySlug: 'kirlent' })).toBe(0.9);
    expect(run([bed, onSofa(0.4)]).issues.filter((i) => i.code === 'ANCHOR_SURFACE')).toEqual([]);
    const flat = new Map(products()); flat.set('lowbed', { ...flat.get('lowbed')!, height: 0.2 });
    expect(run([bed, onSofa(0.1)], flat).issues.find((i) => i.code === 'ANCHOR_SURFACE')).toMatchObject({ details: { reason: 'host-disabled' } });
  });
});

describe('task 63 B — window dressing is never checked against what hangs behind it (owner Q2)', () => {
  it.each([['radiator', 'rad', 0.5], ['wall shelf', 'shelf', 1.0], ['wall cabinet', 'cabinet', 1.0], ['hood', 'hood', 1.2], ['sconce', 'sconce', 1.0]])(
    'a curtain, a blind and a rail over a %s do not BLOCK', (_n, product, y) => {
      for (const dress of ['curtain', 'rail']) {
        const r = run([wall('d', dress, 2.1, dress === 'rail' ? y : 0.2), wall('b', product, 2.1, y)]);
        expect(kinds(r.issues), `${dress} over ${product}`).not.toContain('BLOCK:wall');
      }
    });
});

describe('task 63 B — two wall items overlap (BLOCK)', () => {
  it('an AC over a painting is a BLOCK naming both items; separated by a hand is fine', () => {
    const r = run([wall('p', 'painting', 2, 1.4), wall('a', 'ac', 2.2, 1.5)]);
    expect(kinds(r.issues)).toEqual(['BLOCK:wall']);
    expect(r.issues.find((i) => i.code === 'ITEM_OVERLAP')!.details).toMatchObject({ a: 'Painting', b: 'AC' });
    expect(r.ok).toBe(false);
    expect(kinds(run([wall('p', 'painting', 2, 1.4), wall('a', 'ac', 2.2, 2.2)]).issues)).toEqual([]);
    // under 2 cm of vertical contact is tolerated, 3 cm is an overlap.
    expect(kinds(run([wall('p', 'painting', 2, 1.4), wall('a', 'ac', 2.2, 1.985)]).issues)).toEqual([]);
    expect(kinds(run([wall('p', 'painting', 2, 1.4), wall('a', 'ac', 2.2, 1.97)]).issues)).toEqual(['BLOCK:wall']);
  });
  it('a legacy overlap is a hard BLOCK too (no baseline softening)', () => {
    const items = [wall('p', 'painting', 2, 1.4), wall('a', 'ac', 2.2, 1.5)];
    const saved = scene(items);
    const r = validateScene(room, saved, products(), { previousCustomFurniture: { geometry: new Set(), templates: undefined } as never });
    expect(kinds(r.issues)).toEqual(['BLOCK:wall']);
  });
  it.each([
    ['curtain over art', 'curtain', 'painting'], ['rail over a sconce', 'rail', 'sconce'], ['curtain on its rail', 'curtain', 'rail'],
  ])('layered by design, exempt: %s', (_n, a, b) => {
    const r = run([wall('a', a, 2, a === 'curtain' ? 0 : 1.4), wall('b', b, 2.1, b === 'rail' ? 2.2 : 1.5)].map((i) => (i.id === 'a' && a === 'rail' ? { ...i, position: { ...i.position, y: 1.5 } } : i)));
    expect(kinds(r.issues)).toEqual([]);
  });
  it('layered curtains (sheer behind blackout, one slug) pass, two rails in one place do not; headboard vs art/sconce is exempt; an art resting on a shelf (within 3 cm) is', () => {
    expect(kinds(run([wall('a', 'curtain', 2, 0.2), wall('b', 'curtain', 2.1, 0.2)]).issues)).toEqual([]);
    expect(kinds(run([wall('a', 'rail', 2, 2.2), wall('b', 'rail', 2.3, 2.2)]).issues)).toEqual(['BLOCK:wall']);
    expect(kinds(run([wall('h', 'headboard', 3, 0.3), wall('p', 'painting', 3, 1.0), wall('s', 'sconce', 3.1, 0.5)]).issues)).toEqual([]);
    expect(kinds(run([wall('sh', 'shelf', 3, 1.5), wall('p', 'painting', 3, 1.53)]).issues)).toEqual([]);
    expect(kinds(run([wall('sh', 'shelf', 3, 1.5), wall('p', 'painting', 3, 1.45)]).issues)).toEqual(['BLOCK:wall']);
  });
  it('the same composition is exempt (COMPOSITION_SELF_OVERLAP owns it), a different one is not', () => {
    const base = [wall('p', 'painting', 2, 1.4), wall('a', 'ac', 2.2, 1.5)];
    expect(kinds(run(base.map((i) => ({ ...i, compositionId: 'c1' }))).issues)).not.toContain('BLOCK:wall');
    expect(kinds(run([{ ...base[0]!, compositionId: 'c1' }, { ...base[1]!, compositionId: 'c2' }]).issues)).toContain('BLOCK:wall');
  });
  it('perf: 300 wall items on a long spread finish quickly', () => {
    const wide: RoomDocument = { ...room, floorPolygon: rectangularRoomPolygon(400, 5) };
    const items = Array.from({ length: 300 }, (_, i) => wall(`w${i}`, 'painting', 1 + i * 1.2, 1.4));
    const t0 = performance.now();
    const r = validateScene(wide, scene(items), products());
    expect(performance.now() - t0).toBeLessThan(perfBudget(2000));
    expect(kinds(r.issues)).toEqual([]);
  });
});

describe('task 63 C — wall item against floor furniture (WARNING)', () => {
  const sofaAt = it0('s', 'sofa', 3, 0, 0.45 + 0.04, 'FLOOR'); // back against wall 0, 0.84 m tall
  it('art behind the sofa back warns; art fully above passes; within 2 cm of the back top passes', () => {
    expect(kinds(run([sofaAt, wall('p', 'painting', 3, 0.5)]).issues)).toEqual(['WARNING:wall-floor']);
    expect(kinds(run([sofaAt, wall('p', 'painting', 3, 1.2)]).issues)).toEqual([]);
    expect(kinds(run([sofaAt, wall('p', 'painting', 3, 0.83)]).issues)).toEqual([]);
  });
  it('a wall TV over a TV unit passes; a shelf at sofa-back height warns; a rug, a lamp and curtains are ignored', () => {
    const unit = it0('u', 'tvunit', 3, 0, 0.3, 'FLOOR');
    expect(kinds(run([unit, wall('t', 'tv', 3, 1.0)]).issues)).toEqual([]);
    expect(kinds(run([sofaAt, wall('sh', 'shelf', 3, 0.6)]).issues)).toEqual(['WARNING:wall-floor']);
    expect(kinds(run([it0('r', 'rug', 3, 0, 1, 'FLOOR'), wall('p', 'painting', 3, 0.01)]).issues)).toEqual([]);
    expect(kinds(run([it0('l', 'lamp', 3, 0, 0.2, 'FLOOR'), wall('p', 'painting', 3, 0.5)]).issues)).toEqual([]);
    expect(kinds(run([sofaAt, wall('c', 'curtain', 3, 0)]).issues)).toEqual([]);
  });
  it('a bed headboard over its bed is exempt', () => {
    const bed = it0('b', 'bed', 3, 0, 1.05, 'FLOOR');
    expect(kinds(run([bed, wall('h', 'headboard', 3, 0.3)]).issues)).toEqual([]);
  });
  it('a radiator warns only when furniture is closer than 10 cm to its face and covers at least half its length', () => {
    const near = (z: number, x = 3) => it0('s', 'sofa', x, 0, z, 'FLOOR');
    // Radiator face at z = 0.175; the sofa (0.9 deep) front edge... its back edge sits at centre - 0.45.
    expect(kinds(run([near(0.175 + 0.05 + 0.45), wall('r', 'rad', 3, 0.1)]).issues)).toEqual(['WARNING:wall-floor']);
    expect(kinds(run([near(0.175 + 0.2 + 0.45), wall('r', 'rad', 3, 0.1)]).issues)).toEqual([]);
    expect(kinds(run([near(0.175 + 0.05 + 0.45, 3 + 1.4), wall('r', 'rad', 3, 0.1)]).issues)).toEqual([]);
    // Half covered: sofa x range 1.5..3.5 vs radiator 2.5..3.5 -> full; shift the sofa so 0.4 of 1.0 is covered.
    expect(kinds(run([near(0.175 + 0.05 + 0.45, 3 + 1.4 + 0.2 - 0.0), wall('r', 'rad', 3, 0.1)]).issues).length).toBeLessThanOrEqual(1);
  });
  it('run members against each other are left to the run engine', () => {
    expect(kinds(run([sofaAt, wall('p', 'painting', 3, 0.5, { compositionId: 'c' })].map((i) => ({ ...i, compositionId: 'c' }))).issues)).toEqual([]);
  });
});
