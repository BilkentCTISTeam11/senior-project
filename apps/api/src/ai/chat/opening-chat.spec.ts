import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { curtainAdvice, fitReport, listOpenings, openingFitContextOf, openingSpecView, resolveOpening, verdictRank, type AnyOpening, type OpeningSpecRow } from './opening-chat';

/** 4 m x 3 m room, walls 1 (0,0)-(4,0), 2 (4,0)-(4,3), 3 (4,3)-(0,3), 4 (0,3)-(0,0); ceiling 2.7 m. Fixtures only: no database. */
const door = { id: 'door-1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.05, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' };
const win1 = { id: 'win-1', wallIndex: 1, type: 'WINDOW', width: 1.4, height: 1.2, sillHeight: 0.9, offset: 0.8, swing: 'NONE' };
const win2 = { id: 'win-2', wallIndex: 2, type: 'WINDOW', width: 2, height: 1.3, sillHeight: 0.8, offset: 1, swing: 'NONE' };
const gap = { id: 'gap-1', wallIndex: 3, type: 'OPENING', width: 1, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' };
const room = (extra: Record<string, unknown> = {}): RoomDocument => RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7, openings: [door, win1, win2, gap], ...extra });
const tvItem = { id: 'tv', productId: 'p-tv', anchor: 'WALL', wallIndex: 2, position: { x: 2, y: 1, z: 3 }, rotationY: 0 } as unknown as PlacedItem;
const ctx = (r = room(), items: PlacedItem[] = [tvItem]) => ({ room: r, items, categoryOf: (item: PlacedItem) => (item.productId === 'p-tv' ? 'televizyon' : undefined), scene: emptyScene('room-1') });
const byId = (r: RoomDocument, id: string) => [...r.openings, ...(r.structureOpenings ?? [])].find((o) => o.id === id)! as AnyOpening;
const doorSpec: OpeningSpecRow = { openingType: 'DOOR', operation: 'SINGLE_LEAF' };
const windowSpec: OpeningSpecRow = { openingType: 'WINDOW', operation: 'TILT_TURN', sillHeight: 1.0 };

describe('listOpenings', () => {
  it('lists every opening compactly with the 1-based wall number the editor shows, swing and the fitted product name', () => {
    const scene = { ...emptyScene('room-1'), openings: [{ openingId: 'door-1', productId: 'p-door' }] };
    const rows = listOpenings(room(), scene, (id) => (id === 'p-door' ? 'Oak door' : undefined));
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({ id: 'door-1', type: 'DOOR', wallNumber: 1, widthM: 0.9, heightM: 2.05, sillM: 0, swing: 'INWARD_LEFT', product: { id: 'p-door', name: 'Oak door' } });
    expect(rows[1]).toEqual({ id: 'win-1', type: 'WINDOW', wallNumber: 2, widthM: 1.4, heightM: 1.2, sillM: 0.9 });
    expect(rows[3]).toMatchObject({ type: 'OPENING', wallNumber: 4 });
  });
  it('labels an interior-wall opening instead of inventing a wall number, and ignores a finish whose opening is gone', () => {
    const r = room({ structures: [{ id: 's1', kind: 'WALL', x: 2, z: 1, width: 2, depth: 0.12, height: 2.7, rotationY: 0 }], structureOpenings: [{ id: 'sd-1', structureId: 's1', type: 'DOOR', width: 0.8, height: 2, offset: 0.4 }] });
    const rows = listOpenings(r, { ...emptyScene('room-1'), openings: [{ openingId: 'removed', productId: 'p-x' }] }, () => 'x');
    expect(rows.find((row) => row.id === 'sd-1')).toEqual({ id: 'sd-1', type: 'DOOR', interiorWall: true, widthM: 0.8, heightM: 2, sillM: 0 });
    expect(rows.some((row) => row.product)).toBe(false);
  });
});

describe('resolveOpening', () => {
  const pick = (input: Parameters<typeof resolveOpening>[1], c = ctx()) => resolveOpening(c, input);
  it('takes an explicit id, and says when it is not in the design', () => {
    expect(pick({ openingId: 'win-2' })).toMatchObject({ ok: true, opening: { id: 'win-2' } });
    expect(pick({ openingId: 'nope' })).toMatchObject({ ok: false, error: 'OPENING_NOT_FOUND' });
  });
  it('resolves the single entrance door and the only door, never a plain wall opening', () => {
    expect(pick({ which: 'entrance' })).toMatchObject({ ok: true, opening: { id: 'door-1' } });
    expect(pick({ kind: 'DOOR' })).toMatchObject({ ok: true, opening: { id: 'door-1' } });
    expect(pick({ which: 'only' })).toMatchObject({ ok: false, error: 'OPENING_AMBIGUOUS' });
  });
  it('asks (with candidates) when several windows match, resolves largest and smallest by area, asks on a size tie', () => {
    const ambiguous = pick({ kind: 'WINDOW' });
    expect(ambiguous).toMatchObject({ ok: false, error: 'OPENING_AMBIGUOUS', candidates: [expect.objectContaining({ id: 'win-1', wallNumber: 2 }), expect.objectContaining({ id: 'win-2', wallNumber: 3 })] });
    expect(pick({ kind: 'WINDOW', which: 'largest' })).toMatchObject({ ok: true, opening: { id: 'win-2' } });
    expect(pick({ kind: 'WINDOW', which: 'smallest' })).toMatchObject({ ok: true, opening: { id: 'win-1' } });
    const twins = room({ openings: [win1, { ...win1, id: 'win-1b', wallIndex: 3 }] });
    expect(pick({ kind: 'WINDOW', which: 'largest' }, ctx(twins))).toMatchObject({ ok: false, error: 'OPENING_AMBIGUOUS' });
  });
  it('finds "the window on the TV wall" by measuring the wall the TV stands against, and by wall number', () => {
    expect(pick({ kind: 'WINDOW', which: 'tv_wall' })).toMatchObject({ ok: true, opening: { id: 'win-2' } });
    expect(pick({ kind: 'WINDOW', wallNumber: 2 })).toMatchObject({ ok: true, opening: { id: 'win-1' } });
    expect(pick({ kind: 'DOOR', wallNumber: 2 })).toMatchObject({ ok: false, error: 'OPENING_NOT_FOUND' });
    expect(pick({ kind: 'WINDOW', which: 'bed_wall' })).toMatchObject({ ok: false, error: 'OPENING_NOT_FOUND' });
  });
});

describe('fitReport (the engine rule, never a second one)', () => {
  const r = room();
  it('EXACT and within the tolerance fit; a bigger product needs the opening resized and says to what size', () => {
    expect(fitReport(doorSpec, { width: 0.9, height: 2.05 }, byId(r, 'door-1'), r)).toMatchObject({ verdict: 'fits', state: 'EXACT' });
    expect(fitReport(doorSpec, { width: 0.93, height: 2.05 }, byId(r, 'door-1'), r)).toMatchObject({ verdict: 'fits', state: 'FIT', resizeToCm: { widthCm: 93, heightCm: 205 } });
    const resize = fitReport(doorSpec, { width: 1.2, height: 2.1 }, byId(r, 'door-1'), r);
    expect(resize).toMatchObject({ verdict: 'needs_opening_resize', state: 'RESIZE', resizeToCm: { widthCm: 120, heightCm: 210 } });
    expect(verdictRank(fitReport(doorSpec, { width: 0.9, height: 2.05 }, byId(r, 'door-1'), r))).toBeLessThan(verdictRank(resize));
  });
  it('a window keeps the opening sill whatever the spec recommends (2026-11-09 owner decision)', () => {
    const report = fitReport(windowSpec, { width: 1.4, height: 1.2 }, byId(r, 'win-1'), r);
    expect(report).toMatchObject({ verdict: 'fits', sillKeptCm: 90 });
    expect(report.sillSetCm).toBeUndefined();
    expect(fitReport(windowSpec, { width: 1.8, height: 1.2 }, byId(r, 'win-1'), r)).toMatchObject({ verdict: 'needs_opening_resize', sillKeptCm: 90, resizeToCm: { widthCm: 180, heightCm: 120 } });
  });
  it('reports a door that sets its own sill, the wrong type, and a resize the wall refuses', () => {
    expect(fitReport({ ...doorSpec, sillHeight: 0.05 }, { width: 0.9, height: 2.05 }, byId(r, 'door-1'), r)).toMatchObject({ sillSetCm: 5 });
    expect(fitReport(windowSpec, { width: 1, height: 1 }, byId(r, 'door-1'), r)).toMatchObject({ verdict: 'wrong_type' });
    expect(fitReport(doorSpec, { width: 1, height: 2 }, byId(r, 'gap-1'), r)).toMatchObject({ verdict: 'wrong_type' });
    expect(fitReport(windowSpec, { width: 1.4, height: 2.0 }, byId(r, 'win-1'), r)).toMatchObject({ verdict: 'blocked', blocked: 'TOO_TALL' });
    expect(fitReport(doorSpec, { width: 4.5, height: 2.05 }, byId(r, 'door-1'), r)).toMatchObject({ verdict: 'blocked' });
  });
  it('works for a bare size without a room (no wall context, nothing blocked)', () => {
    const bare = { id: 'size', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.05, sillHeight: 0, offset: 0, swing: 'NONE' } as AnyOpening;
    expect(fitReport(doorSpec, { width: 0.92, height: 2.05 }, bare)).toMatchObject({ verdict: 'fits', needsSwing: true });
  });
  it('builds the fit context from the wall: length, neighbours on the same wall and interior wall depth', () => {
    const two = room({ openings: [door, { ...win1, id: 'win-3', wallIndex: 0, offset: 2 }] });
    expect(openingFitContextOf(two, byId(two, 'door-1'))).toMatchObject({ wallLength: 4, ceilingHeight: 2.7, siblings: [expect.objectContaining({ id: 'win-3' })], wallDepth: 0.1 });
    const interior = room({ structures: [{ id: 's1', kind: 'WALL', x: 2, z: 1, width: 2, depth: 0.15, height: 2.7, rotationY: 0 }], structureOpenings: [{ id: 'sd-1', structureId: 's1', type: 'DOOR', width: 0.8, height: 2, offset: 0.4 }] });
    expect(openingFitContextOf(interior, byId(interior, 'sd-1'))).toMatchObject({ wallLength: 2, wallDepth: 0.15, interiorWall: true, siblings: [] });
  });
});

describe('openingSpecView', () => {
  it('shows the spec in centimetres and drops null columns', () => {
    expect(openingSpecView({ openingType: 'DOOR', operation: 'SLIDING', slideMode: 'POCKET', clearWidth: 0.9, clearHeight: 2.1, sillHeight: null })).toEqual({ openingType: 'DOOR', operation: 'SLIDING', slideMode: 'POCKET', clearWidthCm: 90, clearHeightCm: 210 });
  });
});

describe('curtainAdvice (curtain width against the window rail span)', () => {
  const r = room();
  const scene = emptyScene('room-1');
  const verdictOf = (width: number, windowId = 'win-1', curtained = new Set<string>()) => curtainAdvice(r, scene, width, curtained).find((row) => row.openingId === windowId)!;
  it('orders windows largest first, and rates the width against the window plus the rail overhang', () => {
    expect(curtainAdvice(r, scene, 1.4, new Set()).map((row) => row.openingId)).toEqual(['win-2', 'win-1']);
    expect(verdictOf(1.4)).toMatchObject({ verdict: 'FITS', windowWidthCm: 140, railSpanCm: 170, wallNumber: 2, hasCurtain: false });
    expect(verdictOf(2.0).verdict).toBe('WIDER_THAN_RAIL');
    expect(verdictOf(1.0).verdict).toBe('NARROW');
  });
  it('refuses a curtain that would run past the wall ends, and marks a window that already has one', () => {
    expect(verdictOf(3.4).verdict).toBe('WALL_TOO_SHORT');
    expect(verdictOf(1.4, 'win-1', new Set(['win-1'])).hasCurtain).toBe(true);
  });
});
