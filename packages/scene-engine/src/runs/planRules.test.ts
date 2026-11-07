/** CV3-05a §9 — planner rules (roles, chain, corners, fridge, heights, aisle, panels, hinges), obstacles and drag. */
import { describe, expect, it } from 'vitest';
import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { deriveRuns, layoutRuns } from './layout';
import { gapExplained, runObstacles } from './obstacles';
import { runDragCheck } from './drag';
import { planCorner } from './corners';
import {
  ceilingCloseHeight, editLimits, kitchenRoles, planEndPanels, runAisle, tallHeightFor, wallUnitPlan,
} from './plan';
import { CATALOG, lineDims, lineMember, type lineCatalog } from './parts.testkit';
import { door, issuesOf, ok, onWall, plan, request, runOn, sceneFor, window } from './plan.testkit';
import { cornerRoom, rectRoom, run, sceneOf } from './runs.testkit';

const w = (id: string) => ({ wallId: id });
const blocks = (room: RoomDocument, p: Parameters<typeof issuesOf>[1], scene = sceneFor(room), dims?: ReadonlyMap<string, ProductDims>) =>
  issuesOf(room, p, scene, dims).filter((i) => i.severity === 'BLOCK').map((i) => i.code);

const noGoDims: ReadonlyMap<string, ProductDims> = new Map([
  ...lineDims,
  ['petek', { productId: 'petek', width: 1.0, depth: 0.1, height: 0.6, anchorType: 'WALL', categorySlug: 'petek' }],
  ['kombi', { productId: 'kombi', width: 0.45, depth: 0.35, height: 0.75, anchorType: 'WALL', categorySlug: 'kombi' }],
]);
const freeItem = (id: string, productId: string, x: number, y: number, z: number, wallIndex?: number): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x, y, z }, rotationY: 0, anchor: 'WALL', origin: 'MANUAL',
  ...(wallIndex !== undefined ? { wallIndex } : {}),
});

describe('§4.1 roles', () => {
  it('maps every role of the Renoda line by module type, slots and options (never by slug)', () => {
    const r = kitchenRoles(CATALOG, 'renoda');
    expect({
      baseFill: r.baseFill?.productId, sinkBase: r.sinkBase?.productId, drawerBase: r.drawerBase?.productId, baseFiller: r.baseFiller?.productId,
      cornerL: r.cornerL?.productId, cornerBlind: r.cornerBlind?.productId, wallFiller: r.wallFiller?.productId, wallCorner: r.wallCorner?.productId,
      fridgeTall: r.fridgeTall?.productId, ovenTall: r.ovenTall?.productId, tall: r.tall?.productId, endPanel: r.endPanel?.productId,
      wallFills: r.wallFills.map((x) => x.productId), tallFiller: r.tallFiller?.productId,
    }).toEqual({ tallFiller: 'tallFiller',
      baseFill: 'base', sinkBase: 'sink', drawerBase: 'drawer', baseFiller: 'filler', cornerL: 'cornerL', cornerBlind: 'blind',
      wallFiller: 'wallFiller', wallCorner: 'wallCorner', fridgeTall: 'fridge', ovenTall: 'tallOven', tall: 'tall', endPanel: 'endPanel',
      wallFills: ['wall', 'wallShort'],
    });
  });

  it('a missing marker role is omitted and listed; a missing base fill, filler or end panel disables the tool', () => {
    const noDrawer = new Map(CATALOG);
    noDrawer.delete('drawer');
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.6, openings: [window('win', 0, 1.5, 1.2, 0.9)] });
    const p = ok(planKitchenWith(noDrawer, room, request({ picks: [w('w0')] })));
    expect(p.summary.missingRoles).toEqual(['drawerBase']);
    expect(p.summary.cookingZone).toBe(false);
    expect(p.members.some((m) => m.role === 'drawerBase')).toBe(false);
    for (const id of ['base', 'filler', 'endPanel']) {
      const missing = new Map(CATALOG);
      missing.delete(id);
      expect(planKitchenWith(missing, room, request({ picks: [w('w0')] }))).toEqual({ refused: 'unavailable' });
    }
  });
});

import { planKitchen } from './plan';
function planKitchenWith(catalog: ReturnType<typeof lineCatalog>, room: RoomDocument, req: Parameters<typeof planKitchen>[3]) {
  return planKitchen(room, sceneFor(room), catalog, req, { dims: lineDims });
}

describe('§4.2 chain and corners', () => {
  it('a second run on the same wall is allowed when the stretches are disjoint (door split), else hasRun', () => {
    const room = rectRoom(4.4, 3, { ceilingHeight: 2.6, openings: [door('d', 0, 1.8)] });
    const existing = sceneOf([lineMember('e1', 'e', 0, 'base'), lineMember('e2', 'e', 0.6, 'base')], [run('e', 'w0')]);
    const p = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' } }), existing));
    expect(onWall(room, p, 'w0', 'BASE')[0]).toMatch(/\[2\.\d+, /);
    expect(plan(room, request({ picks: [w('w0'), w('w1')] }), existing)).toEqual({ refused: 'hasRun' });
    const full = sceneOf([lineMember('f', 'e', 0, 'base', { size: { width: 1.2 } }), lineMember('g', 'e', 2.7, 'base', { size: { width: 1.2 } })], [run('e', 'w0')]);
    expect(plan(room, request({ picks: [w('w0')] }), full)).toEqual({ refused: 'hasRun' });
  });

  it('planCorner pins the 90° table (owner minimum, joiner reserve)', () => {
    const room = rectRoom(4, 3);
    const pin = (kind: 'BASE' | 'WALL', type: 'L' | 'BLIND' | 'NONE', owner: 'P' | 'Q' = 'Q') => {
      const r = planCorner(room, 1, kind, { type, owner });
      return [Math.round(r.ownerOffsetMin * 1000) / 1000, Math.round(r.joinerReserve * 1000) / 1000];
    };
    expect(pin('BASE', 'L')).toEqual([0, 0.9]);
    expect(pin('BASE', 'BLIND')).toEqual([0.055, 0.6]);
    expect(pin('BASE', 'BLIND', 'P')).toEqual([0.055, 0.6]);
    expect(pin('BASE', 'NONE')).toEqual([0, 0.6]);
    expect(pin('WALL', 'L')).toEqual([0, 0.6]);
    expect(pin('WALL', 'NONE')).toEqual([0, 0.35]);
  });

  it('L is disabled with its reason within 0.90 m (door, wall end), then Kör if it fits, else Köşesiz; R9 tie-break', () => {
    // Door on Q (w0) 0.75–1.55 (planning 0.65–1.65): L blocked; blind needs 1.055 on its owner leg → owner P (w3).
    const room = rectRoom(4, 3, { openings: [door('d', 0, 0.75)] });
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0')], fridge: { kind: 'NONE' } })));
    const c = p.summary.corners[0]!;
    expect(c.allowL).toBe(false);
    expect(c.lBlocked).toEqual({ what: 'door', id: 'd' });
    expect(c.blindOwners).toEqual(['P']);
    expect(c.preselect).toEqual({ type: 'BLIND', owner: 'P' });
    expect(blocks(room, p)).toEqual([]);
    // A short leg: the wall end within 0.90 m.
    const short = rectRoom(4, 0.8);
    const s = ok(plan(short, request({ picks: [w('w0'), w('w1')], fridge: { kind: 'NONE' } })));
    expect(s.summary.corners[0]!.lBlocked).toEqual({ what: 'wallEnd' });
    // An explicit choice that is not allowed is refused.
    expect(plan(room, request({ picks: [w('w3'), w('w0')], corners: { 0: { type: 'L', owner: 'Q' } } }))).toEqual({ refused: 'corner', vertex: 0 });
    // R9: a door 1.10 m from the vertex on Q leaves 0.20 after an L (dead) → prefer Kör/Köşesiz.
    const dead = rectRoom(4, 3, { openings: [door('d', 0, 1.15)] });
    const t = ok(plan(dead, request({ picks: [w('w3'), w('w0')], fridge: { kind: 'NONE' } })));
    expect(t.summary.corners[0]!.allowL).toBe(true);
    expect(t.summary.corners[0]!.preselect.type).not.toBe('L');
  });

  it('only Köşesiz outside 90° ± 5°; WALL corner at 0.72/0.90 when its legs are free, else NONE with the BASE owner', () => {
    const angled = cornerRoom(100);
    const a = ok(plan(angled, request({ picks: [w('w0'), w('w1')], fridge: { kind: 'NONE' } })));
    expect(a.summary.corners[0]).toMatchObject({ allowL: false, lBlocked: { what: 'angle' }, blindOwners: [], preselect: { type: 'NONE' } });
    expect(a.members.some((m) => m.role === 'wallCorner')).toBe(false);
    expect(blocks(angled, a)).toEqual([]);
    // 0.54 wall units (ceiling 2.10): no WALL_CORNER; NONE with the BASE owner (P here), P's unit runs into the corner.
    const room = rectRoom(3, 2.4, { ceilingHeight: 2.1 });
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0')], fridge: { kind: 'NONE' }, corners: { 0: { type: 'NONE', owner: 'P' } } })));
    expect(p.members.some((m) => m.role === 'wallCorner')).toBe(false);
    const wq = runOn(p, 'w0', 'WALL')[0]!;
    const wp = runOn(p, 'w3', 'WALL')[0]!;
    expect([wp.corners, wq.corners]).toEqual([{ end: wq.id }, { start: wp.id }]);
    expect(p.members.filter((m) => m.runId === wp.id).some((m) => m.runOffset === 0)).toBe(true);
    expect(Math.min(...p.members.filter((m) => m.runId === wq.id).map((m) => m.runOffset))).toBeCloseTo(0.35, 6);
    // A high window 0.30–0.80 m from the vertex on Q: P's unit would overhang its frame, Q cannot reach the corner:
    // the wall units are left unlinked there.
    const win = rectRoom(3, 2.4, { ceilingHeight: 2.6, openings: [window('win', 0, 0.3, 0.5, 1.5, 0.6)] });
    const q = ok(plan(win, request({ picks: [w('w3'), w('w0')], fridge: { kind: 'NONE' }, corners: { 0: { type: 'NONE', owner: 'P' } } })));
    expect(runOn(q, 'w3', 'WALL')[0]!.corners).toBeUndefined();
    expect(blocks(win, q)).toEqual([]);
    expect(blocks(room, p)).toEqual([]);
  });
});

describe('§4.2 editLimits', () => {
  it('L and blind keep the engine limits; a plain corner follows the partner (owner min when it clears, else reserve)', () => {
    const room = cornerRoom(90);
    const L = sceneOf([lineMember('l', 'q', 0, 'cornerL'), lineMember('q1', 'q', 0.9), lineMember('p1', 'p', 0.9)],
      [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })]);
    const lay = layoutRuns(room, L, lineDims, CATALOG);
    expect(editLimits(lay, 'p')).toEqual({ fixed: expect.closeTo(0.9, 6) });
    expect(editLimits(lay, 'q')).toEqual({ fixed: expect.closeTo(0, 6) });
    // Plain: P's end at 0.60 clears Q's band → Q may go to 0; P at 0.30 does not → Q keeps the joiner reserve 0.60.
    const plain = (pOffset: number) => sceneOf([lineMember('q1', 'q', 0.3), lineMember('p1', 'p', pOffset)],
      [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })]);
    expect(editLimits(layoutRuns(room, plain(0.6), lineDims, CATALOG), 'q').fixed).toBeCloseTo(0, 6);
    expect(editLimits(layoutRuns(room, plain(0.3), lineDims, CATALOG), 'q').fixed).toBeCloseTo(0.6, 6);
    // An empty partner: no limit.
    const lone = sceneOf([lineMember('q1', 'q', 0.3)], [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })]);
    expect(editLimits(layoutRuns(room, lone, lineDims, CATALOG), 'q')).toEqual({});
  });

  it('preferMoving: a drag takes the corner limit of the dragged module, not of the member now nearest the corner', () => {
    const room = cornerRoom(87);
    const plain = sceneOf([lineMember('q1', 'q', 0.3), lineMember('p1', 'p', 0.9)],
      [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })]);
    const lay = layoutRuns(room, plain, lineDims, CATALOG);
    const own = editLimits(lay, 'q').fixed!;
    // The same module as the nearest member, or as the moving one: one limit.
    const q1 = lay.runs.get('q')!.members[0]!;
    expect(editLimits(lay, 'q', { width: q1.width, depth: q1.depth }, true).fixed).toBeCloseTo(own, 9);
    // A moving module that is deeper stands further out: its own limit differs from the nearest member's.
    const deeper = editLimits(lay, 'q', { width: q1.width, depth: q1.depth + 0.25 }, true).fixed!;
    expect(deeper).not.toBeCloseTo(own, 3);
    // Without the flag the nearest member decides (the other edit actions).
    expect(editLimits(lay, 'q', { width: q1.width, depth: q1.depth + 0.25 }).fixed).toBeCloseTo(own, 9);
  });
});

describe('ADR-05a-3 runObstacles and the RUN_GAP rule', () => {
  const room = rectRoom(4, 3, {
    ceilingHeight: 2.6,
    openings: [door('d', 0, 0.2), window('low', 0, 1.2, 0.6, 0.6), window('high', 0, 2.0, 0.6, 1.0), window('top', 0, 3.0, 0.5, 2.4, 0.2)],
  });
  const scene = sceneOf(
    [
      lineMember('b', 'B', 1.0, 'base'), lineMember('u', 'W', 0.8, 'wall'), lineMember('t', 'T', 3.2, 'tall', { size: { height: 2.35, width: 0.6 } }),
      freeItem('rad', 'petek', 2.3, 0.1, 0.05, 0), freeItem('boiler', 'kombi', 3.0, 1.5, 0.18, 0),
    ],
    [run('B', 'w0'), run('W', 'w0', { kind: 'WALL' }), run('T', 'w1')],
  );
  const lay = () => deriveRuns(room, scene, noGoDims, CATALOG);
  const fmt = (os: ReturnType<typeof runObstacles>) => os.map((o) => `${o.kind}:${o.id}${o.blocks ? '' : '~'}${o.tallOnly ? '^' : ''} ${o.t0.toFixed(2)}-${o.t1.toFixed(2)}`);

  it('BASE: doors, low windows hard; high windows tall-only; frames and sill ledges by height (R1); planning widens doors and tall windows', () => {
    const { scene: s, layout } = lay();
    // The sill ledge overhangs its window by 0.04 each side (`OPENING_FRAME_COLLISION`): hard below the worktop,
    // tall-only above it.
    expect(fmt(runObstacles(layout, 'B', s, noGoDims, { room }))).toEqual([
      'door:d 0.15-1.05', 'door:d 0.20-1.00', 'tall:u^ 0.80-1.40', 'window:low 1.16-1.84', 'window:low 1.20-1.80', 'noGo:rad~ 1.75-2.85',
      'window:high^ 1.96-2.64', 'window:high^ 2.00-2.60', 'window:top^ 2.96-3.54', 'window:top^ 3.00-3.50',
    ]);
    expect(fmt(runObstacles(layout, 'B', s, noGoDims, { room, planning: true }))).toEqual([
      'door:d 0.10-1.10', 'door:d 0.20-1.00', 'tall:u^ 0.80-1.40', 'window:low 1.16-1.84', 'window:low 1.20-1.80', 'noGo:rad~ 1.75-2.85',
      'window:high^ 1.95-2.65', 'window:high^ 1.96-2.64', 'window:high^ 2.00-2.60', 'window:top^ 2.95-3.55', 'window:top^ 2.96-3.54',
    ]);
    // R1: the top window's sill on the adjacent wall reaches the tall run's band at its wall start.
    expect(fmt(runObstacles(layout, 'T', s, noGoDims, { room }))).toEqual(['window:top^ -0.02-0.12']);
  });

  it('R1/MJ2: door swings of other walls, adjacent frames and structures are hard spans; the drag check sees them', () => {
    // A door on w3 next to vertex 0 swings into w0's band; a column stands against w0.
    const r = rectRoom(4, 3, {
      openings: [door('d3', 3, 2.1)],
      structures: [{ id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2.5, z: 0.15, width: 0.3, depth: 0.3, rotationY: 0 }],
    });
    const s0 = sceneOf([lineMember('a', 'B', 1.0), lineMember('b', 'B', 1.6)], [run('B', 'w0')]);
    const { scene: s, layout } = deriveRuns(r, s0, lineDims, CATALOG);
    const obs = runObstacles(layout, 'B', s, lineDims, { room: r });
    expect(fmt(obs)).toEqual(['door:d3 0.00-0.06', 'door:d3 0.00-0.74', 'structure:col 2.35-2.65']);
    expect(runDragCheck(layout.runs.get('B')!, 'a', 0.3, obs)).toEqual({ ok: false, reason: 'obstacle', obstacleId: 'd3' });
    expect(runDragCheck(layout.runs.get('B')!, 'b', 2.2, obs)).toEqual({ ok: false, reason: 'obstacle', obstacleId: 'col' });
    expect(runDragCheck(layout.runs.get('B')!, 'b', 2.7, obs)).toMatchObject({ ok: true });
  });

  it('WALL: doors above the band, windows overlapping it, wall-mounted no-go items in the band; a high vent window is not', () => {
    const { scene: s, layout } = lay();
    expect(fmt(runObstacles(layout, 'W', s, noGoDims, { room }))).toEqual(['door:d 0.15-1.05', 'door:d 0.20-1.00', 'window:low 1.20-1.80', 'window:high 2.00-2.60', 'noGo:boiler~ 2.73-3.27']);
  });

  it('WALL: a tall member of a BASE run on the same wall is hard', () => {
    const r = rectRoom(4, 3, { ceilingHeight: 2.6 });
    const s0 = sceneOf([lineMember('t', 'B', 2.0, 'tall', { size: { height: 2.35, width: 0.6 } }), lineMember('u1', 'W', 0, 'wall'), lineMember('u2', 'W', 3.0, 'wall')],
      [run('B', 'w0'), run('W', 'w0', { kind: 'WALL' })]);
    const { scene: s, layout } = deriveRuns(r, s0, lineDims, CATALOG);
    expect(fmt(runObstacles(layout, 'W', s, lineDims))).toEqual(['tall:t 2.00-2.60']);
    expect(fmt(runObstacles(layout, 'B', s, lineDims))).toEqual(['tall:u1^ 0.00-0.60', 'tall:u2^ 3.00-3.60']);
  });

  it('RUN_GAP (note 19): explained when every obstacle-free part of the gap is under 0.30 m, exclusive', () => {
    expect(gapExplained(1.3, 1.9, [{ t0: 1.4, t1: 1.8, kind: 'window', blocks: true, id: 'w' }])).toBe(true);
    expect(gapExplained(1.15, 1.9, [{ t0: 1.4, t1: 1.8, kind: 'window', blocks: true, id: 'w' }])).toBe(true);
    expect(gapExplained(1.1, 1.9, [{ t0: 1.4, t1: 1.8, kind: 'window', blocks: true, id: 'w' }])).toBe(false);
    expect(gapExplained(1.0, 1.9, [{ t0: 1.4, t1: 1.8, kind: 'window', blocks: true, id: 'w' }])).toBe(false);
    // Between two obstacles a 0.50 free part can take a module.
    expect(gapExplained(1.1, 1.8, [{ t0: 1.0, t1: 1.2, kind: 'door', blocks: true, id: 'a' }, { t0: 1.7, t1: 1.9, kind: 'door', blocks: true, id: 'b' }])).toBe(false);
    // No obstacle near: never explained.
    expect(gapExplained(1.0, 1.05, [])).toBe(false);
    expect(gapExplained(1.3, 2.4, [{ t0: 1.4, t1: 1.8, kind: 'window', blocks: true, id: 'w' }, { t0: 2.0, t1: 2.3, kind: 'noGo', blocks: false, id: 'n' }])).toBe(true);
    expect(gapExplained(1.3, 1.9, [{ t0: 1.4, t1: 1.8, kind: 'window', blocks: true, id: 'w', tallOnly: true }])).toBe(false);
    // A wall run with a gap over a window: no RUN_GAP; the same gap without the window: RUN_GAP.
    const withWin = rectRoom(4, 3, { ceilingHeight: 2.6, openings: [window('win', 0, 1.2, 1.0, 1.0)] });
    const s = sceneOf([lineMember('u1', 'W', 0, 'wall', { size: { width: 1.0 } }), lineMember('u2', 'W', 2.3, 'wall')], [run('W', 'w0', { kind: 'WALL' })]);
    const codes = (r: RoomDocument) => validateCodes(r, s);
    expect(codes(withWin)).not.toContain('RUN_GAP');
    expect(codes(rectRoom(4, 3, { ceilingHeight: 2.6 }))).toContain('RUN_GAP');
  });

  it('golden pin: the straight-door wall run keeps its RUN_GAP (t0 1.2, width 0.8)', () => {
    const r = rectRoom(4, 3, { openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 2.0, swing: 'INWARD_LEFT' }] });
    const s = sceneOf([lineMember('u1', 'w', 0, 'wall'), lineMember('u2', 'w', 0.6, 'wall'), lineMember('u3', 'w', 2.0, 'wall')], [run('w', 'w0', { kind: 'WALL' })]);
    const gaps = validateIssues(r, s).filter((i) => i.code === 'RUN_GAP');
    expect(gaps.map((g) => g.details)).toEqual([{ runId: 'w', t0: 1.2, width: 0.8, suggestion: 'module' }]);
  });
});

import { validateScene } from '../validation';
const validateIssues = (room: RoomDocument, scene: ReturnType<typeof sceneOf>) => validateScene(room, scene, lineDims, { skipWalkway: true, templates: CATALOG }).issues;
const validateCodes = (room: RoomDocument, scene: ReturnType<typeof sceneOf>) => validateIssues(room, scene).map((i) => i.code);

describe('§4.3 fridge, heights and ceiling close', () => {
  it('Ankastre (D13): a full-height Boy dolgu scribes the fridge to the wall; no base filler beside it; hinge away from the worktop', () => {
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.6, openings: [window('win', 0, 1.5, 1.2, 0.9)] });
    const p = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'BUILT_IN' } })));
    const base = onWall(room, p, 'w0', 'BASE');
    expect(base.slice(0, 2)).toEqual(['F5 [0, 0.05]', 'fridge 60 [0.05, 0.65]']);
    const filler = p.members.find((m) => m.config.width === 0.05 && m.runOffset === 0)!;
    expect([filler.role, filler.productId, filler.config.height]).toEqual(['tallFiller', 'tallFiller', 2.35]);
    expect(p.summary.warnings.some((x) => x.code === 'tallScribe')).toBe(false);
    const fridge = p.members.find((m) => m.role === 'fridgeTall')!;
    expect([fridge.config.height, fridge.config.options.hinge]).toEqual([2.35, 'L']);
    expect(onWall(room, p, 'w0', 'WALL')[0]).toMatch(/\[0\.65, /);
    expect(blocks(room, p)).toEqual([]);
    // A line without the tall filler keeps the R3 interim: the tall at the wall, the scribe noted.
    const noTallFiller = new Map(CATALOG);
    noTallFiller.delete('tallFiller');
    const q = ok(planKitchenWith(noTallFiller, room, request({ picks: [w('w0')], fridge: { kind: 'BUILT_IN' } })));
    expect(onWall(room, q, 'w0', 'BASE')[0]).toBe('fridge 60 [0, 0.6]');
    expect(q.summary.warnings).toContainEqual({ code: 'tallScribe', wallKey: 'w:w0' });
  });

  it('D13/R12: a planned end panel carries the front finish', () => {
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.6 });
    const p = ok(plan(room, request({ picks: [w('w0')], look: { frontFinish: 'anthracite-matt' } })));
    const panel = p.members.find((m) => m.role === 'endPanel')!;
    expect([panel.config.frontFinish, panel.config.carcass]).toEqual(['anthracite-matt', 'white']);
  });

  it('mn1: no tall unit or built-in fridge under a ceiling below its template minimum', () => {
    const room = rectRoom(4.2, 3, { ceilingHeight: 1.95 });
    const p = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'BUILT_IN' }, extras: { pantry: true } })));
    expect(p.members.some((m) => m.role === 'fridgeTall' || m.role === 'tall')).toBe(false);
    expect(p.summary.warnings).toEqual(expect.arrayContaining([{ code: 'tallTooHigh', role: 'fridgeTall' }, { code: 'tallTooHigh', role: 'tall' }]));
    expect(p.summary.fridge.placed).toBe(false);
    expect(blocks(room, p)).toEqual([]);
  });

  it('Mutfakta değil reserves nothing; extras sit next to the fridge on the worktop side', () => {
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.6 });
    const none = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' } })));
    expect(none.summary.fridge).toEqual({ placed: false });
    expect(onWall(room, none, 'w0', 'BASE')[0]).toMatch(/^F\d+ \[0, /);
    const extras = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'SOLO', width: 0.7 }, extras: { ovenTall: true, pantry: true } })));
    // mn4: the 2 mm the whole-cm fill leaves goes into the fridge gap behind the tall stack.
    expect(onWall(room, extras, 'w0', 'BASE').slice(0, 3)).toEqual(['panel [0.752, 0.77]', 'oven 60 [0.77, 1.37]', 'tall 60(L) [1.37, 1.97]']);
    expect(blocks(room, extras)).toEqual([]);
  });

  it('fridgeNoWall: no wall-closed end → the far end, listed', () => {
    // Doors at both ends of a straight wall.
    const room = rectRoom(4.4, 3, { ceilingHeight: 2.6, openings: [door('a', 0, 0.1), door('b', 0, 3.5)] });
    const p = ok(plan(room, request({ picks: [w('w0')] })));
    expect(p.summary.warnings).toContainEqual({ code: 'fridgeNoWall' });
    expect(p.summary.fridge).toMatchObject({ placed: true, side: 'end' });
    expect(blocks(room, p)).toEqual([]);
  });

  it('wall-unit height (OD5, P8: top ≥ 2 cm under the ceiling): 2.60 → 0.90, 2.40 → 0.72, 2.10 → 0.54, 1.95 → 0.36, 1.75 → none', () => {
    expect(wallUnitPlan(2.6, 1.45)).toEqual({ height: 0.9, bottom: 1.45, top: 2.35 });
    expect(wallUnitPlan(2.45, 1.45)).toEqual({ height: 0.9, bottom: 1.45, top: 2.35 });
    expect(wallUnitPlan(2.4, 1.45)).toMatchObject({ height: 0.72, bottom: 1.45 });
    expect(wallUnitPlan(2.1, 1.45)).toMatchObject({ height: 0.54, bottom: 1.45 });
    expect(wallUnitPlan(1.95, 1.45)).toEqual({ height: 0.36, bottom: 1.45, top: 1.81 });
    expect(wallUnitPlan(1.82, 1.45)).toBeNull();
    expect(wallUnitPlan(1.75, 1.45)).toBeNull();
    expect(wallUnitPlan(2.4, 1.45, 0.9)).toMatchObject({ height: 0.9, bottom: 1.45 });
    expect([tallHeightFor(1.45, 0.9), tallHeightFor(1.45, 0.72), tallHeightFor(1.45, 0.54)]).toEqual([2.35, 2.17, 2.17]);
    const low = rectRoom(4.2, 3, { ceilingHeight: 1.95 });
    const p = ok(plan(low, request({ picks: [w('w0')] })));
    expect(p.members.filter((m) => m.anchor === 'WALL').every((m) => m.config.height === 0.36)).toBe(true);
    expect(p.summary.warnings).toContainEqual({ code: 'ceilingCheck', wallKey: 'w:w0', ceiling: 1.95 });
    expect(blocks(low, p)).toEqual([]);
    const lower = rectRoom(4.2, 3, { ceilingHeight: 1.8 });
    const q = ok(plan(lower, request({ picks: [w('w0')] })));
    expect(q.runs.some((r) => r.kind === 'WALL')).toBe(false);
    expect(q.summary.warnings).toContainEqual({ code: 'wallTooLow', wallKey: 'w:w0', ceiling: 1.8 });
  });

  it('"Tavana kadar kapat": offered for a 2–20 cm gap, written as the cornice in the front finish only when asked', () => {
    expect(ceilingCloseHeight(2.45, 2.35)).toBe(0.1);
    expect(ceilingCloseHeight(2.6, 2.35)).toBeNull();
    expect(ceilingCloseHeight(2.36, 2.35)).toBeNull();
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.45 });
    const off = ok(plan(room, request({ picks: [w('w0')] })));
    expect(off.summary.walls[0]!.ceilingClose).toBe(0.1);
    expect(off.runs.find((r) => r.kind === 'WALL')!.cornice).toBeUndefined();
    const on = ok(plan(room, request({ picks: [w('w0')], ceilingClose: true })));
    expect(on.runs.find((r) => r.kind === 'WALL')!.cornice).toEqual({ height: 0.1, finish: 'white-matt' });
    expect(on.runs.find((r) => r.kind === 'BASE')).toMatchObject({ plinth: { height: 0.1, recess: 0.05, finish: 'white-matt' }, worktop: { finish: 'white-quartz' } });
    expect(blocks(room, on)).toEqual([]);
  });
});

describe('§4.3 aisle, minimum lengths, door segments', () => {
  it('aisle: K4 OK (1.76), a narrow room warns', () => {
    const room = rectRoom(3, 2.4, { ceilingHeight: 2.6 });
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0'), w('w1')], fridge: { kind: 'NONE' } })));
    const lay = layoutRuns(room, { ...sceneFor(room), items: p.members.map((m) => ({ ...lineMember(m.id, m.runId, m.runOffset), productId: m.productId, anchor: m.anchor, config: m.config })), kitchenRuns: p.runs }, lineDims, CATALOG);
    const legs = runAisle(room, lay).filter((a) => a.to === 'run');
    expect(legs.map((a) => a.distance)).toEqual([1.76, 1.76]);
    const narrow = rectRoom(4, 1.5, { ceilingHeight: 2.6 });
    const n = ok(plan(narrow, request({ picks: [w('w0')], fridge: { kind: 'NONE' } })));
    expect(n.summary.warnings.filter((x) => x.code === 'aisle.narrow')).toEqual([{ code: 'aisle.narrow', runId: n.runs[0]!.id, cm: 88, to: 'wall' }]);
  });

  it('no BASE run under 0.60 m; the other side of a door is offered and created on request; short worktop', () => {
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.6, openings: [door('d', 0, 1.6)] });
    const p = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' } })));
    expect(runOn(p, 'w0', 'BASE')).toHaveLength(1);
    expect(p.summary.doorSegments).toEqual([{ key: 'w:w0@0', wallKey: 'w:w0', u0: 0, u1: 1.5 }]);
    const two = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' }, doorSegments: ['w:w0@0'] })));
    expect(runOn(two, 'w0', 'BASE')).toHaveLength(2);
    expect(blocks(room, two)).toEqual([]);
    const tiny = rectRoom(1.5, 3, { ceilingHeight: 2.6 });
    expect(ok(plan(tiny, request({ picks: [w('w0')], fridge: { kind: 'NONE' } }))).summary.warnings).toContainEqual({ code: 'shortWorktop', cm: 150 });
  });

  it('no-go items: soft spans, named in the summary; nothing built over a combi', () => {
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.6 });
    const scene = sceneFor(room, [freeItem('boiler', 'kombi', 3.0, 1.5, 0.18, 0)]);
    const p = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' } }), scene, { dims: noGoDims }));
    expect(p.summary.warnings).toContainEqual({ code: 'noGo', category: 'kombi', itemId: 'boiler', kind: 'WALL' });
    const wall = onWall(room, p, 'w0', 'WALL');
    for (const text of wall) {
      const [, a, b] = /\[([\d.]+), ([\d.]+)\]/.exec(text)!;
      expect(Number(b) <= 2.725 + 1e-9 || Number(a) >= 3.275 - 1e-9, text).toBe(true);
    }
  });
});

describe('§4.4 end panels (M4)', () => {
  const room = rectRoom(4, 3, { ceilingHeight: 2.6 });
  const T = CATALOG;
  it('far end appended; fixed end by inset −= panelT with offsets += panelT; a short gap skipped; a corner fixed end skipped', () => {
    const s = sceneOf([lineMember('a', 'r', 0), lineMember('b', 'r', 0.6), lineMember('c', 'r', 1.6)], [run('r', 'w0', { inset: 0.5 })]);
    const p = planEndPanels(room, s, ['r'], T, lineDims);
    expect(p.insets.get('r')).toBeCloseTo(0.482, 6);
    expect([...p.offsets.values()]).toEqual([0.018, 0.618, 1.618]);
    expect(p.panels.map((x) => [x.at, x.runOffset])).toEqual([['fixed', 0], ['gap', 1.218], ['gap', 1.6], ['far', 2.218]]);
    const tight = sceneOf([lineMember('a', 'r', 0), lineMember('b', 'r', 0.634)], [run('r', 'w0', { inset: 0.5 })]);
    expect(planEndPanels(room, tight, ['r'], T, lineDims).skipped.map((x) => x.reason)).toEqual(['gap', 'gap']);
    const noInset = sceneOf([lineMember('a', 'r', 0)], [run('r', 'w0', { inset: 0.01 })]);
    expect(planEndPanels(room, noInset, ['r'], T, lineDims).skipped.map((x) => x.reason)).toEqual(['inset']);
  });

  it('door side: a far panel that would meet the door is skipped; leg B goes into the partner run', () => {
    const withDoor = rectRoom(4, 3, { openings: [door('d', 0, 1.25)] });
    const s = sceneOf([lineMember('a', 'r', 0), lineMember('b', 'r', 0.6)], [run('r', 'w0', { fixedEnd: 'START' })]);
    expect(planEndPanels(withDoor, s, ['r'], T, lineDims).skipped.map((x) => x.reason)).toEqual(['obstacle']);
    const corner = cornerRoom(90);
    const l = sceneOf([lineMember('l', 'q', 0, 'cornerL'), lineMember('q1', 'q', 0.9), lineMember('p1', 'p', 1.5)],
      [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })]);
    const p = planEndPanels(corner, l, ['q', 'p'], T, lineDims);
    expect(p.panels.filter((x) => x.at === 'legB')).toEqual([{ runId: 'p', runOffset: 0.9, height: 0.86, at: 'legB' }]);
  });
});

describe('§5.3 drag check', () => {
  it('refuses a door, a low window and a corner module leaving its corner; keeps a valid offset', () => {
    const room = rectRoom(4, 3, { openings: [door('d', 0, 3.0), window('low', 0, 1.8, 0.6, 0.6)] });
    const scene = sceneOf([lineMember('l', 'q', 0, 'cornerL'), lineMember('a', 'q', 0.9), lineMember('p1', 'p', 0.9)],
      [run('p', 'w3', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w0', { corners: { start: 'p' } })]);
    const { scene: s, layout } = deriveRuns(room, scene, lineDims, CATALOG);
    const q = layout.runs.get('q')!;
    const obstacles = runObstacles(layout, 'q', s, lineDims);
    expect(runDragCheck(q, 'a', 1.0, obstacles)).toMatchObject({ ok: true });
    expect(runDragCheck(q, 'a', 1.5, obstacles)).toEqual({ ok: false, reason: 'obstacle', obstacleId: 'low' });
    expect(runDragCheck(q, 'a', 2.8, obstacles)).toEqual({ ok: false, reason: 'opening' });
    const plainRoom = rectRoom(4, 3);
    const { layout: plainLayout } = deriveRuns(plainRoom, scene, lineDims, CATALOG);
    expect(runDragCheck(plainLayout.runs.get('q')!, 'l', 1.5, [])).toEqual({ ok: false, reason: 'cornerModule' });
  });
});
