import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type KitchenRun, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  alongInterval,
  applyRunPoses,
  customFurnitureBaselineOf,
  layoutRuns,
  runGeometryBaselineOf,
  runMemberRotation,
  validateScene,
} from '@keyif/scene-engine';
import { dimsOf, saveSkipped, selectRunParts, useEditorStore } from './editor.store';
import { runLayoutReuses, runPartsFor } from './runs';
import { blockIdentity, newBlocks, roundRuns, STEP_COALESCE_MS } from './kitchen';
import { RUN_LOCKED, RUN_USE_KITCHEN } from './runs';
import { LINE_ID, lineCatalog, lineProducts } from './three/cabinetTestKit';
import { product } from './recessTestKit';

/** CV3-05a §5 (05a1b): the kitchen run-action channel of the editor store. */
const templates = lineCatalog();
// Base modules carry items on their worktop (a vase on the corner module, review MJ2).
const products = [...lineProducts().map((p) => ({ ...p, carriesItems: true })), product('vase', { anchorType: 'SURFACE', width: 0.1, depth: 0.1, height: 0.2 })];
const dims = dimsOf(Object.fromEntries(products.map((p) => [p.id, p])));
const WALLS = [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }];
const room = (w: number, d: number, extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(w, d), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: WALLS, ...extra,
});
/** K2 of the spec: an L in a 3.0 × 2.4 room (Q = w0 starts at vertex 0, P = w3 ends there). */
const K2_ROOM = room(3, 2.4);
const s = () => useEditorStore.getState();

function load(r: RoomDocument, scene: SceneDocument = emptyScene('r'), extra: { readOnly?: boolean; customFurnitureEnabled?: boolean } = {}) {
  s().load({ designId: 'd', roomId: 'r', name: 'Mutfak', version: 1, room: r, scene, products, templates, customFurnitureEnabled: true, ...extra });
  useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
}
function k2(extra: Record<string, unknown> = {}) {
  load(K2_ROOM);
  const r = s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 }, ...extra });
  expect(r.ok).toBe(true);
  useEditorStore.setState({ past: [], future: [] });
}

const LABEL: Record<string, string> = {
  BASE: '', BASE_SINK: 'sink ', BASE_DRAWER: 'drawer ', FILLER: 'F', BASE_CORNER_L: 'L', BASE_CORNER_BLIND: 'B', WALL: '', WALL_CORNER: 'WC',
  TALL: 'tall ', TALL_APPLIANCE: 'fridge ',
};
const r3 = (m: number) => Math.round(m * 1000) / 1000;
/** The members on `wallId` of `kind`, in wall `u`, as `label [u0, u1]`. */
function onWall(wallId: string, kind: 'BASE' | 'WALL', r: RoomDocument = s().room!): string[] {
  const layout = layoutRuns(r, s().scene!, null, templates);
  const out: { u: number; text: string }[] = [];
  for (const l of layout.runs.values()) {
    if (l.run.kind !== kind || !('wallId' in l.run.wall) || l.run.wall.wallId !== wallId || !l.frame) continue;
    for (const m of l.members) {
      const [u0, u1] = alongInterval(l.frame, m.t0, m.t1);
      const filler = m.moduleType === 'FILLER' || m.item.config?.options.panelOnly === true;
      const label = m.moduleType === 'END_PANEL' ? 'panel' : `${filler ? 'F' : LABEL[m.moduleType!]}${Math.round(m.width * 100)}`;
      out.push({ u: u0, text: `${label} [${r3(u0)}, ${r3(u1)}]` });
    }
  }
  return out.sort((a, b) => a.u - b.u).map((x) => x.text);
}
const runOn = (wallId: string, kind: 'BASE' | 'WALL'): KitchenRun =>
  s().scene!.kitchenRuns!.find((r) => r.kind === kind && 'wallId' in r.wall && r.wall.wallId === wallId)!;
/** The member of the run on `wallId` whose interval starts at wall `u`. */
function at(wallId: string, kind: 'BASE' | 'WALL', u: number): string {
  const layout = layoutRuns(s().room!, s().scene!, null, templates);
  const l = layout.runs.get(runOn(wallId, kind).id)!;
  const m = l.members.find((x) => Math.abs(alongInterval(l.frame!, x.t0, x.t1)[0] - u) < 1e-6);
  if (!m) throw new Error(`no member at ${u}`);
  return m.item.id;
}
const issues = () => s().validation!.issues.map((i) => `${i.code}:${i.severity}`);
const blocks = () => s().validation!.issues.filter((i) => i.severity === 'BLOCK');
const item = (id: string) => s().scene!.items.find((i) => i.id === id)!;

const K2_Q_BASE = ['L90 [0, 0.9]', 'sink 80 [0.9, 1.7]', '50 [1.7, 2.2]', 'panel [2.2, 2.218]'];
const K2_P_BASE = ['F5 [0, 0.05]', '45 [0.05, 0.5]', 'drawer 60 [0.5, 1.1]', '40 [1.1, 1.5]'];
const K2_Q_WALL = ['WC60 [0, 0.6]', '80 [0.6, 1.4]', '80 [1.4, 2.2]'];
const K2_P_WALL = ['F10 [0, 0.1]', '80 [0.1, 0.9]', '90 [0.9, 1.8]'];

/** One undo step: the action wrote exactly one history entry, undo restores the scene before it, redo the one after. */
function expectOneStep(before: SceneDocument, pastBefore: number) {
  const after = s().scene!;
  expect(s().past.length).toBe(pastBefore + 1);
  expect(s().past[s().past.length - 1]).toBe(before);
  s().undo();
  expect(s().scene).toBe(before);
  s().redo();
  expect(s().scene).toBe(after);
}
/** A refusal changes nothing (scene, history, dirty) and names its reason. */
function expectRefused(action: () => { ok: boolean }, key: string) {
  const before = { scene: s().scene, past: s().past.length, future: s().future.length, dirty: s().dirty };
  const r = action() as { ok: boolean; refusal?: { key: string } };
  expect(r.ok).toBe(false);
  expect(r.refusal!.key).toBe(key);
  expect({ scene: s().scene, past: s().past.length, future: s().future.length, dirty: s().dirty }).toEqual(before);
  expect(s().runNotice?.refusal.key).toBe(key);
}

beforeEach(() => useEditorStore.setState({ placementNotice: null, runNotice: null, past: [], future: [] }));
afterEach(() => vi.useRealTimers());

describe('createKitchen (§5.2, K2)', () => {
  it('writes the planner’s runs and members in one undo step, with the run facing and derived poses; no issue', () => {
    load(K2_ROOM);
    const before = s().scene!;
    const r = s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } });
    expect(r).toMatchObject({ ok: true, changed: true, summary: { shape: 'L', runs: 4, modules: 14, placements: 4 } });
    expect(onWall('w0', 'BASE')).toEqual(K2_Q_BASE);
    expect(onWall('w3', 'BASE')).toEqual(K2_P_BASE);
    expect(onWall('w0', 'WALL')).toEqual(K2_Q_WALL);
    expect(onWall('w3', 'WALL')).toEqual(K2_P_WALL);
    // Corners are reciprocal (§7 example); plinth in the front colour, white quartz worktop (OD3).
    const q = runOn('w0', 'BASE'), p = runOn('w3', 'BASE');
    expect([q.fixedEnd, q.inset, q.corners, q.plinth, q.worktop]).toEqual(['START', 0, { start: p.id }, { height: 0.1, recess: 0.05, finish: 'white-matt' }, { finish: 'white-quartz' }]);
    expect([p.fixedEnd, p.corners]).toEqual(['END', { end: q.id }]);
    // buildRunMember: the module type's anchor, the run's facing (MJ3), the product's asset version, the derived pose.
    const derived = applyRunPoses(K2_ROOM, s().scene!, dims, templates);
    for (const m of s().scene!.items) {
      const run = s().scene!.kitchenRuns!.find((x) => x.id === m.runId)!;
      expect(m.anchor).toBe(run.kind === 'WALL' ? 'WALL' : 'FLOOR');
      expect(m.rotationY).toBeCloseTo(runMemberRotation(K2_ROOM, run), 12);
      expect(m.assetVersion).toBe(products.find((x) => x.id === m.productId)!.asset!.version);
      expect(m.position).toEqual(derived.items.find((x) => x.id === m.id)!.position);
      expect(m.config!.templateRev).toBe(templates.get(m.productId)!.currentRev);
    }
    expect(issues()).toEqual([]);
    expect(s().dirty).toBe(true);
    expectOneStep(before, 0);
  });

  it('refuses over the plan quota (D9) and over the run limit, and names the planner refusals', () => {
    load(K2_ROOM);
    const req = { picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO' as const, width: 0.7 as const } };
    expectRefused(() => s().createKitchen(req, 3), 'editor.placementLimit');
    expect(s().createKitchen(req, 4).ok).toBe(true);
    load(K2_ROOM);
    expectRefused(() => s().createKitchen({ ...req, picks: [{ wallId: 'w0' }, { wallId: 'w2' }] }), 'editor.kitchen.chain.notAdjacent');
    expectRefused(() => s().createKitchen({ ...req, picks: [{ wallId: 'w0' }, { wallId: 'w1' }, { wallId: 'w2' }, { wallId: 'w3' }] }), 'editor.kitchen.chain.tooMany');
    // K5: the U in a room 1.80 m wide leaves a 0.56 m aisle.
    load(room(1.8, 2.4));
    const u = s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }, { wallId: 'w1' }], fridge: { kind: 'NONE' } });
    expect(u).toMatchObject({ ok: false, refusal: { key: 'editor.kitchen.aisle.refuseU', params: { cm: 56 } } });
    // Eight runs already: the planner's limit.
    load(K2_ROOM, { ...emptyScene('r'), kitchenRuns: Array.from({ length: 8 }, (_, i) => ({ id: `x${i}`, kind: 'BASE' as const, wall: { wallId: 'w1' }, fixedEnd: 'START' as const, inset: 0 })) });
    expectRefused(() => s().createKitchen(req), 'editor.kitchen.limit.runs');
  });

  it('is refused with the flag off and answers a refusal in a read-only editor', () => {
    load(K2_ROOM, emptyScene('r'), { customFurnitureEnabled: false });
    const req = { picks: [{ wallId: 'w0' }], fridge: { kind: 'NONE' as const } };
    expectRefused(() => s().createKitchen(req), RUN_LOCKED);
    load(K2_ROOM, emptyScene('r'), { readOnly: true });
    const before = s().scene;
    expect(s().createKitchen(req)).toEqual({ ok: false, refusal: { key: RUN_LOCKED } });
    expect(s().runEditingEnabled()).toBe(false);
    expect(s().scene).toBe(before);
  });
});

describe('commitRun (§5.1)', () => {
  it('rounds to 0.1 mm, derives the poses and keeps the 8-run and 60-module limits', () => {
    k2();
    const id = at('w0', 'BASE', 2.2);
    const r = s().commitRun((scene) => ({ ...scene, items: scene.items.map((i) => (i.id === id ? { ...i, runOffset: 2.30004 } : i)) }));
    expect(r).toEqual({ ok: true, changed: true });
    expect(item(id).runOffset).toBe(2.3);
    expect(item(id).position).toEqual(applyRunPoses(K2_ROOM, s().scene!, dims, templates).items.find((i) => i.id === id)!.position);
    expect(roundRuns(s().scene!)).toBe(s().scene);
    const extraRuns = (scene: SceneDocument) => ({
      ...scene,
      kitchenRuns: [...scene.kitchenRuns!, ...Array.from({ length: 5 }, (_, i) => ({ id: `x${i}`, kind: 'BASE' as const, wall: { wallId: 'w1' }, fixedEnd: 'START' as const, inset: 0 }))],
    });
    expectRefused(() => s().commitRun(extraRuns), 'editor.kitchen.limit.runs');
    const copies = (scene: SceneDocument) => ({
      ...scene,
      items: [...scene.items, ...Array.from({ length: 47 }, (_, i) => ({ ...item(id), id: `c${i}`, runOffset: 2.3 }))],
    });
    expectRefused(() => s().commitRun(copies), 'editor.kitchen.limit.modules');
    // Nothing changed: no undo entry.
    const past = s().past.length;
    expect(s().commitRun((scene) => scene)).toEqual({ ok: true, changed: false });
    expect(s().past.length).toBe(past);
  });

  it('refuses an action that adds a BLOCK, with that issue as its reason (M6 identity)', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    const r = s().commitRun((scene) => ({ ...scene, items: scene.items.map((i) => (i.id === panel ? { ...i, runOffset: 2.0 } : i)) }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe('editor.kitchen.refuse.block');
    expect(r.refusal.issue).toMatchObject({ severity: 'BLOCK' });
    expect(s().scene!.items.find((i) => i.id === panel)!.runOffset).toBe(2.2);
  });

  it('a pre-existing BLOCK (a door added after the plan) never refuses an action, but still blocks the save', () => {
    k2();
    // A door on w0 through the sink: the room edit makes the stored members conflict with it.
    s().setRoom({ ...K2_ROOM, openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', offset: 1.0, width: 0.8, sillHeight: 0, height: 2.0, swing: 'NONE' }] });
    const pre = blocks().map(blockIdentity);
    expect(pre.length).toBeGreaterThan(0);
    const r = s().setRunParts('kitchen', { worktop: 'oak' });
    expect(r).toEqual({ ok: true, changed: true });
    expect(blocks().map(blockIdentity)).toEqual(pre);
    expect(s().validation!.ok).toBe(false);
  });

  it('the BLOCK identity is code + run + key (else the sorted item ids); only new identities count', () => {
    const issue = (code: string, itemIds: string[], details?: Record<string, string>) => ({ code, itemIds, message: '', severity: 'BLOCK' as const, details }) as never;
    expect(blockIdentity(issue('RUN_MODULE_OVERLAP', ['b', 'a'], { runId: 'r' }))).toBe('RUN_MODULE_OVERLAP|r|a,b');
    expect(blockIdentity(issue('CORNER_COLLISION', ['b', 'a'], { runId: 'r', key: 'joiner:end' }))).toBe('CORNER_COLLISION|r|joiner:end');
    const before = { issues: [issue('RUN_MODULE_OVERLAP', ['a', 'b'], { runId: 'r' })] };
    const after = { issues: [issue('RUN_MODULE_OVERLAP', ['b', 'a'], { runId: 'r' }), issue('RUN_MODULE_OVERLAP', ['a', 'c'], { runId: 'r' })] };
    expect(newBlocks(before, after).map((i) => i.itemIds)).toEqual([['a', 'c']]);
  });

  it('the editor validation after run actions equals the server’s (same engine, same baselines)', () => {
    k2();
    s().resizeModule(at('w0', 'BASE', 1.7), { width: 0.6 });
    s().setLook({ runId: runOn('w3', 'BASE').id }, { frontFinish: 'anthracite-matt' });
    s().swapModule(at('w0', 'BASE', 0.9), 1);
    const saved = emptyScene('r');
    const server = validateScene(K2_ROOM, s().scene!, dims, {
      templates,
      previousCustomFurniture: { ...customFurnitureBaselineOf(saved, templates), geometry: runGeometryBaselineOf(K2_ROOM, saved, dims, templates) },
    });
    const key = (list: { code: string; severity: string; itemIds: string[] }[]) => list.map((i) => `${i.code}:${i.severity}:${[...i.itemIds].sort().join(',')}`).sort();
    expect(key(s().validation!.issues)).toEqual(key(server.issues));
  });
});

describe('module actions (§5.2)', () => {
  it('insertModule: ripples toward the far end, takes the neighbour’s look; refuses overflow and the wrong run kind', () => {
    k2();
    const before = s().scene!;
    const r = s().insertModule(runOn('w0', 'BASE').id, 'tpl-alt-dolap', 0.9, 0.4);
    expect(r).toMatchObject({ ok: true, changed: true });
    // 0.9 + 0.4: the sink, the 50 and the panel move by 0.40.
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', '40 [0.9, 1.3]', 'sink 80 [1.3, 2.1]', '50 [2.1, 2.6]', 'panel [2.6, 2.618]']);
    const added = item(r.ok ? r.ids![0]! : '');
    expect(added.config).toMatchObject({ width: 0.4, height: 0.86, frontFinish: 'white-matt', handle: 'bar-steel', carcass: 'white' });
    expect(added.rotationY).toBeCloseTo(runMemberRotation(K2_ROOM, runOn('w0', 'BASE')), 12);
    expectOneStep(before, 0);
    // 2.618 + 0.9 > 3.00: the end of the wall.
    expectRefused(() => s().insertModule(runOn('w0', 'BASE').id, 'tpl-alt-dolap', 2.618, 0.9), 'editor.kitchen.refuse.overflow');
    expectRefused(() => s().insertModule(runOn('w0', 'BASE').id, 'tpl-ust-dolap', 1.0), 'editor.kitchen.refuse.kind');
  });

  it('moveModule: a free place is one step; an occupied one is refused', () => {
    k2();
    const before = s().scene!;
    const panel = at('w0', 'BASE', 2.2);
    expect(s().moveModule(panel, 2.3)).toEqual({ ok: true, changed: true });
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', 'sink 80 [0.9, 1.7]', '50 [1.7, 2.2]', 'panel [2.3, 2.318]']);
    expectOneStep(before, 0);
    expectRefused(() => s().moveModule(at('w0', 'BASE', 1.7), 1.85), 'editor.kitchen.refuse.occupied');
  });

  it('swapModule: swaps a contiguous pair; never a corner module; needs a neighbour', () => {
    k2();
    const before = s().scene!;
    expect(s().swapModule(at('w0', 'BASE', 0.9), 1)).toEqual({ ok: true, changed: true });
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', '50 [0.9, 1.4]', 'sink 80 [1.4, 2.2]', 'panel [2.2, 2.218]']);
    expectOneStep(before, 0);
    expectRefused(() => s().swapModule(at('w0', 'BASE', 0), 1), 'editor.kitchen.refuse.cornerSwap');
    expectRefused(() => s().swapModule(at('w0', 'BASE', 0.9), -1), 'editor.kitchen.refuse.cornerSwap');
    expectRefused(() => s().swapModule(at('w0', 'BASE', 2.2), 1), 'editor.kitchen.refuse.noNeighbour');
  });

  it('resizeModule: wider ripples, narrower pulls the contiguous chain back; the revision is the current one', () => {
    k2();
    const before = s().scene!;
    expect(s().resizeModule(at('w0', 'BASE', 1.7), { width: 0.6 })).toEqual({ ok: true, changed: true });
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', 'sink 80 [0.9, 1.7]', '60 [1.7, 2.3]', 'panel [2.3, 2.318]']);
    expectOneStep(before, 0);
    expect(s().resizeModule(at('w0', 'BASE', 0.9), { width: 0.6 }).ok).toBe(true);
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', 'sink 60 [0.9, 1.5]', '60 [1.5, 2.1]', 'panel [2.1, 2.118]']);
    expect(item(at('w0', 'BASE', 0.9)).config!.templateRev).toBe(1);
    expectRefused(() => s().resizeModule(at('w0', 'BASE', 0.9), { width: 2 }), 'editor.kitchen.refuse.config');
  });

  it('m6: stepper presses within 600 ms are one transient chain and one checked undo step', () => {
    vi.useFakeTimers();
    k2();
    const before = s().scene!;
    const id = at('w0', 'BASE', 1.7);
    for (const width of [0.55, 0.6, 0.65]) {
      expect(s().resizeModule(id, { width }, { coalesce: true }).ok).toBe(true);
      vi.advanceTimersByTime(STEP_COALESCE_MS - 100);
    }
    // Applied at once, not yet in the history.
    expect(item(id).config!.width).toBe(0.65);
    expect(s().past.length).toBe(0);
    expect(s().runSteps).not.toBeNull();
    vi.advanceTimersByTime(200);
    expect(s().runSteps).toBeNull();
    expect(s().past).toEqual([before]);
    s().undo();
    expect(item(id).config!.width).toBe(0.5);
    // A press then an undo at once: the pending chain is committed first, then undone.
    s().redo();
    s().setModuleConfig(id, { options: { hinge: 'L' } }, { coalesce: true });
    s().undo();
    expect(item(id).config!.options.hinge).toBe('R');
    expect(item(id).config!.width).toBe(0.65);
  });

  it('a stored member at an older revision moves to the current one with any edit (setLook, resize, Konum stepper)', () => {
    vi.useFakeTimers();
    k2();
    const stored = s().scene!;
    const e = templates.get('tpl-alt-dolap')!;
    const bumped = new Map(templates);
    bumped.set('tpl-alt-dolap', { ...e, currentRev: 2, revisions: new Map([[1, e.revisions.get(1)!], [2, e.revisions.get(1)!]]) });
    s().load({ designId: 'd', roomId: 'r', name: 'Mutfak', version: 1, room: K2_ROOM, scene: stored, products, templates: bumped, customFurnitureEnabled: true });
    const base = (wallId: string, u: number) => item(at(wallId, 'BASE', u));
    expect(base('w0', 1.7).config!.templateRev).toBe(1);
    expect(s().setLook({ runId: runOn('w3', 'BASE').id }, { frontFinish: 'grey-light' }).ok).toBe(true);
    expect([base('w3', 0.05), base('w3', 1.1)].map((i) => [i.productId, i.config!.templateRev])).toEqual([['tpl-alt-dolap', 2], ['tpl-alt-dolap', 2]]);
    expect(base('w0', 1.7).config!.templateRev).toBe(1);
    expect(s().resizeModule(at('w0', 'BASE', 1.7), { width: 0.6 }).ok).toBe(true);
    expect(base('w0', 1.7).config!.templateRev).toBe(2);
    // Konum −/+ (m10): two presses, one step.
    const panel = at('w0', 'BASE', 2.3);
    const past = s().past.length;
    s().moveModule(panel, 2.31, { coalesce: true });
    s().moveModule(panel, 2.36, { coalesce: true });
    vi.advanceTimersByTime(STEP_COALESCE_MS);
    expect(item(panel).runOffset).toBe(2.36);
    expect(s().past.length).toBe(past + 1);
    expect(blocks()).toEqual([]);
  });

  it('setModuleConfig: an option or a finish at the current revision; undeclared values and blindSide are refused', () => {
    k2();
    const before = s().scene!;
    const id = at('w0', 'BASE', 1.7);
    expect(s().setModuleConfig(id, { options: { hinge: 'L' }, frontFinish: 'anthracite-matt' })).toEqual({ ok: true, changed: true });
    expect(item(id).config).toMatchObject({ templateRev: 1, frontFinish: 'anthracite-matt', options: { hinge: 'L', shelves: 1 } });
    expectOneStep(before, 0);
    expectRefused(() => s().setModuleConfig(id, { options: { hinge: 'X' } }), 'editor.kitchen.refuse.config');
    expectRefused(() => s().setModuleConfig(id, { frontFinish: 'no-such-finish' }), 'editor.kitchen.refuse.config');
  });

  it('changeModuleTemplate: the same run kind; the width kept or the nearest standard; the chain ripples', () => {
    k2();
    const before = s().scene!;
    const id = at('w0', 'BASE', 1.7);
    // firin-alti is 0.60 only: the 50 becomes a 60 and the panel moves by 0.10.
    expect(s().changeModuleTemplate(id, 'tpl-firin-alti')).toEqual({ ok: true, changed: true });
    expect(item(id).productId).toBe('tpl-firin-alti');
    expect(item(id).config).toMatchObject({ width: 0.6, templateRev: 1, frontFinish: 'white-matt', options: { drawers: expect.any(Number) } });
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', 'sink 80 [0.9, 1.7]', '60 [1.7, 2.3]', 'panel [2.3, 2.318]']);
    expectOneStep(before, 0);
    // A drawer unit keeps 0.60.
    expect(s().changeModuleTemplate(id, 'tpl-cekmeceli-alt').ok).toBe(true);
    expect(item(id).config!.width).toBe(0.6);
    expectRefused(() => s().changeModuleTemplate(id, 'tpl-ust-dolap'), 'editor.kitchen.refuse.kind');
  });

  it('changeModuleTemplate {preview}: reports the same result, writes nothing; a refusal is reported without a notice change', () => {
    k2();
    const id = at('w0', 'BASE', 1.7);
    const before = { scene: s().scene, past: s().past.length, future: s().future.length, dirty: s().dirty };
    expect(s().changeModuleTemplate(id, 'tpl-firin-alti', { preview: true })).toEqual({ ok: true, changed: false });
    const refused = s().changeModuleTemplate(id, 'tpl-ust-dolap', { preview: true }) as { ok: boolean; refusal?: { key: string } };
    expect(refused.ok).toBe(false);
    expect(refused.refusal!.key).toBe('editor.kitchen.refuse.kind');
    expect({ scene: s().scene, past: s().past.length, future: s().future.length, dirty: s().dirty }).toEqual(before);
    expect(item(id).productId).not.toBe('tpl-firin-alti');
  });

  it('changeModuleTemplate: a template of another line is refused (no mixed-line kitchen)', () => {
    k2();
    const id = at('w0', 'BASE', 1.7);
    const other = new Map(templates);
    other.set('tpl-firin-alti', { ...templates.get('tpl-firin-alti')!, lineId: 'line-other' });
    useEditorStore.setState({ templates: other });
    const before = s().scene;
    const r = s().changeModuleTemplate(id, 'tpl-firin-alti') as { ok: boolean; refusal?: { key: string } };
    expect(r.ok).toBe(false);
    expect(r.refusal!.key).toBe('editor.kitchen.refuse.otherLine');
    expect(s().scene).toBe(before);
    expect((s().changeModuleTemplate(id, 'tpl-firin-alti', { preview: true }) as { ok: boolean }).ok).toBe(false);
  });

  it('removeModule: closes the gap behind it (only that chain); the last member takes its run', () => {
    k2();
    const before = s().scene!;
    expect(s().removeModule(at('w0', 'BASE', 0.9))).toEqual({ ok: true, changed: true, removed: [] });
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', '50 [0.9, 1.4]', 'panel [1.4, 1.418]']);
    expectOneStep(before, 0);
    // A 4.20 m wall with a low window (sill 0.60): closing would move the panel after the window under it.
    load(room(4.2, 3, { openings: [{ id: 'win', wallIndex: 0, type: 'WINDOW', offset: 1.5, width: 1.2, sillHeight: 0.6, height: 1.2, swing: 'NONE' }] }));
    s().createKitchen({ picks: [{ wallId: 'w0' }], fridge: { kind: 'NONE' }, wallUnits: false });
    const plan = onWall('w0', 'BASE');
    expect(plan).toEqual([
      'F10 [0, 0.1]', '50 [0.1, 0.6]', 'sink 80 [0.6, 1.4]', 'panel [1.4, 1.418]',
      'panel [2.742, 2.76]', '40 [2.76, 3.16]', 'drawer 60 [3.16, 3.76]', '40 [3.76, 4.16]', 'F4 [4.16, 4.2]',
    ]);
    expect(s().removeModule(at('w0', 'BASE', 0.6)).ok).toBe(true);
    // mn1: only the chain right behind it (the panel) closes up; the group beyond the window stays.
    expect(onWall('w0', 'BASE')).toEqual(['F10 [0, 0.1]', '50 [0.1, 0.6]', 'panel [0.6, 0.618]', ...plan.slice(4)]);
    // R-mn1: on P the members beyond the drawer reach the far wall (its scribe): they stay, and the gap is filled.
    k2();
    expect(s().removeModule(at('w3', 'BASE', 0.5)).ok).toBe(true);
    expect(onWall('w3', 'BASE')).toEqual(['F5 [0, 0.05]', '45 [0.05, 0.5]', '40 [1.1, 1.5]']);
    expect(s().fillRun(runOn('w3', 'BASE').id).ok).toBe(true);
    expect(onWall('w3', 'BASE')).toEqual(['F5 [0, 0.05]', '45 [0.05, 0.5]', '60 [0.5, 1.1]', '40 [1.1, 1.5]']);
    // The last member of a WALL run takes the run and the partner's corner entry (m10).
    k2();
    const q = runOn('w0', 'WALL'), p = runOn('w3', 'WALL');
    for (const u of [1.4, 0.6, 0]) expect(s().removeModule(at('w0', 'WALL', u)).ok).toBe(true);
    expect(s().scene!.kitchenRuns!.map((r) => r.id)).not.toContain(q.id);
    expect(runOn('w3', 'WALL').corners).toBeUndefined();
    expect(p.corners).toEqual({ end: q.id });
  });
});

describe('run settings (§5.2)', () => {
  it('setLook: every member that offers the finish, at the current revision; the plinth in the old front colour follows', () => {
    k2();
    const before = s().scene!;
    const r = s().setLook('kitchen', { frontFinish: 'anthracite-matt' });
    expect(r).toEqual({ ok: true, changed: true, lookSkipped: 0 });
    const fronts = s().scene!.items.filter((i) => templates.get(i.productId)!.revisions.get(1)!.finishKinds.includes('frontFinish')).map((i) => i.config!.frontFinish);
    expect(new Set(fronts)).toEqual(new Set(['anthracite-matt']));
    // D13: the end panel takes the front finish too.
    expect(item(at('w0', 'BASE', 2.2)).config!.frontFinish).toBe('anthracite-matt');
    expect(s().scene!.kitchenRuns!.filter((x) => x.kind === 'BASE').map((x) => x.plinth!.finish)).toEqual(['anthracite-matt', 'anthracite-matt']);
    expectOneStep(before, 0);
    // One run only; a plinth in another colour stays.
    k2();
    s().setRunParts({ runId: runOn('w3', 'BASE').id }, { plinth: { finish: 'oak-light' } });
    s().setLook({ runId: runOn('w3', 'BASE').id }, { handle: 'bar-black', frontFinish: 'anthracite-matt' });
    expect(runOn('w3', 'BASE').plinth!.finish).toBe('oak-light');
    expect(runOn('w0', 'BASE').plinth!.finish).toBe('white-matt');
    expect(item(at('w0', 'BASE', 0.9)).config!.frontFinish).toBe('white-matt');
    expect(item(at('w3', 'BASE', 0.5)).config).toMatchObject({ frontFinish: 'anthracite-matt', handle: 'bar-black' });
    // A finish the line does not have: every member skipped, nothing changes.
    const all = s().scene!;
    const skipped = s().setLook('kitchen', { carcass: 'no-such-carcass' });
    expect(skipped).toMatchObject({ ok: true, changed: false });
    expect(skipped.ok && skipped.lookSkipped).toBe(s().scene!.items.filter((i) => templates.get(i.productId)!.revisions.get(1)!.finishKinds.includes('carcass')).length);
    expect(s().scene).toBe(all);
  });

  it('setRunParts: worktop and plinth on BASE runs (height = plinthH), cornice on WALL runs; null removes it', () => {
    k2();
    const before = s().scene!;
    expect(s().setRunParts('kitchen', { worktop: 'oak', plinth: { recess: 0.08 }, cornice: { height: 0.05, finish: 'white-matt' } })).toEqual({ ok: true, changed: true });
    expect(runOn('w0', 'BASE')).toMatchObject({ worktop: { finish: 'oak' }, plinth: { height: 0.1, recess: 0.08, finish: 'white-matt' } });
    expect(runOn('w0', 'BASE').cornice).toBeUndefined();
    expect(runOn('w3', 'WALL')).toMatchObject({ cornice: { height: 0.05, finish: 'white-matt' } });
    expect(runOn('w3', 'WALL').worktop).toBeUndefined();
    expectOneStep(before, 0);
    expect(s().setRunParts({ runId: runOn('w3', 'WALL').id }, { cornice: null }).ok).toBe(true);
    expect(runOn('w3', 'WALL').cornice).toBeUndefined();
    expect(runOn('w0', 'WALL').cornice).toBeDefined();
  });

  it('fillRun: fills a gap between members with the planner’s fill; nothing to fill is refused', () => {
    k2();
    const q = runOn('w0', 'BASE').id;
    s().moveModule(at('w0', 'BASE', 2.2), 2.6);
    s().moveModule(at('w0', 'BASE', 1.7), 2.1);
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', 'sink 80 [0.9, 1.7]', '50 [2.1, 2.6]', 'panel [2.6, 2.618]']);
    expect(issues()).toContain('RUN_GAP:WARNING');
    const before = s().scene!;
    const past = s().past.length;
    const r = s().fillRun(q);
    expect(r).toMatchObject({ ok: true, changed: true, free: [] });
    // The 0.40 between the sink and the 50: one 40.
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', 'sink 80 [0.9, 1.7]', '40 [1.7, 2.1]', '50 [2.1, 2.6]', 'panel [2.6, 2.618]']);
    expect(issues()).toEqual([]);
    expectOneStep(before, past);
    expectRefused(() => s().fillRun(q), 'editor.kitchen.refuse.nothing');
  });

  it('addEndPanels: an open end gets its panel in the front finish; none left is refused', () => {
    k2();
    s().removeModule(at('w0', 'BASE', 2.2));
    expect(onWall('w0', 'BASE')).toEqual(['L90 [0, 0.9]', 'sink 80 [0.9, 1.7]', '50 [1.7, 2.2]']);
    const before = s().scene!;
    const past = s().past.length;
    const r = s().addEndPanels('kitchen');
    expect(r).toMatchObject({ ok: true, changed: true, warnings: [] });
    expect(onWall('w0', 'BASE')).toEqual(K2_Q_BASE);
    expect(item(at('w0', 'BASE', 2.2)).config).toMatchObject({ width: 0.018, height: 0.86, frontFinish: 'white-matt' });
    expectOneStep(before, past);
    expectRefused(() => s().addEndPanels('kitchen'), 'editor.kitchen.refuse.nothing');
  });

  it('addWallRun: the planner’s wall units over the base chain (K2 again); wall units already there is hasRun', () => {
    k2();
    expectRefused(() => s().addWallRun(runOn('w0', 'BASE').id), 'editor.kitchen.chain.hasRun');
    // Remove both WALL runs (the owner of the wall corner first), then add them back from the base run.
    expect(s().removeRun(runOn('w0', 'WALL').id).ok).toBe(true);
    expect(s().removeRun(runOn('w3', 'WALL').id).ok).toBe(true);
    const before = s().scene!;
    const past = s().past.length;
    const r = s().addWallRun(runOn('w0', 'BASE').id);
    expect(r).toMatchObject({ ok: true, changed: true, warnings: [] });
    expect(onWall('w0', 'WALL')).toEqual(K2_Q_WALL);
    expect(onWall('w3', 'WALL')).toEqual(K2_P_WALL);
    expect(runOn('w0', 'WALL').corners).toEqual({ start: runOn('w3', 'WALL').id });
    expect(issues()).toEqual([]);
    expectOneStep(before, past);
    // The quota: two more placements.
    k2();
    s().removeRun(runOn('w0', 'WALL').id);
    s().removeRun(runOn('w3', 'WALL').id);
    expectRefused(() => s().addWallRun(runOn('w0', 'BASE').id, {}, 3), 'editor.placementLimit');
  });

  it('removeRun: the run, its members and the partner’s corner entry in one step; MJ3: a partner’s corner module goes with it', () => {
    k2();
    const q = runOn('w0', 'WALL');
    let before = s().scene!;
    expect(s().removeRun(q.id)).toMatchObject({ ok: true, changed: true, cornersCleared: [] });
    expect(s().scene!.items.some((i) => i.runId === q.id)).toBe(false);
    expect(runOn('w3', 'WALL').corners).toBeUndefined();
    expectOneStep(before, 0);
    // The P wall run: Q's wall corner unit goes too (as setCorner NONE, Q the owner); Q's chain closes up to the vertex.
    k2();
    const wc = at('w0', 'WALL', 0);
    const p = runOn('w3', 'WALL');
    before = s().scene!;
    const preview = s().removeRun(p.id, { preview: true });
    expect(s().scene).toBe(before);
    const r = s().removeRun(p.id);
    expect(r).toEqual(preview.ok ? { ...preview, changed: true } : preview);
    expect(r).toMatchObject({ ok: true, changed: true, cornersCleared: [{ vertex: 0, runId: runOn('w0', 'WALL').id, removed: [wc] }] });
    expect(r.ok && r.removed).toEqual(expect.arrayContaining([wc]));
    expect(onWall('w0', 'WALL')).toEqual(['80 [0, 0.8]', '80 [0.8, 1.6]']);
    expect(runOn('w0', 'WALL').corners).toBeUndefined();
    expect(blocks()).toEqual([]);
    expectOneStep(before, 0);
    // Its last member alone does the same (mn8: the toolbar delete routes here with the flag on).
    k2();
    const pw = runOn('w3', 'WALL').id;
    for (const u of [0.9, 0.1]) s().removeModule(at('w3', 'WALL', u));
    s().removeItem(at('w3', 'WALL', 0));
    expect(s().scene!.kitchenRuns!.map((x) => x.id)).not.toContain(pw);
    expect(onWall('w0', 'WALL')).toEqual(['80 [0, 0.8]', '80 [0.8, 1.6]']);
  });

  it('reattachRun: the suggested wall, with the inset that keeps the members where they are (m9)', () => {
    const r = room(3, 2.4);
    load(r);
    s().createKitchen({ picks: [{ wallId: 'w0' }], fridge: { kind: 'NONE' }, wallUnits: false });
    // The walls get new ids (a re-scan): the run is detached and its members keep their poses.
    const renamed = { ...r, walls: [{ id: 'x0' }, { id: 'x1' }, { id: 'x2' }, { id: 'x3' }] };
    s().setRoom(renamed);
    expect(issues().every((i) => i === 'RUN_DETACHED:BLOCK')).toBe(true);
    const poses = s().scene!.items.map((i) => i.position);
    const before = s().scene!;
    const past = s().past.length;
    const run = s().scene!.kitchenRuns![0]!;
    expect(s().reattachRun(run.id)).toEqual({ ok: true, changed: true });
    expect(s().scene!.kitchenRuns![0]).toMatchObject({ wall: { wallId: 'x0' }, inset: 0 });
    s().scene!.items.forEach((i, k) => {
      expect(i.position.x).toBeCloseTo(poses[k]!.x, 9);
      expect(i.position.z).toBeCloseTo(poses[k]!.z, 9);
    });
    expect(issues()).toEqual([]);
    expectOneStep(before, past);
    // No wall fits (the room is now too short for the run).
    s().setRoom({ ...renamed, walls: [{ id: 'y0' }, { id: 'y1' }, { id: 'y2' }, { id: 'y3' }], floorPolygon: rectangularRoomPolygon(2, 1.5) });
    expectRefused(() => s().reattachRun(run.id), 'editor.kitchen.refuse.noWall');
  });
});

describe('setCorner (§5.2, M7, R-mn1)', () => {
  /** What the layout says about vertex 0's BASE corner (ADR-05a-2: no stored field). */
  const corner0 = (kind: 'BASE' | 'WALL' = 'BASE') => {
    const layout = layoutRuns(s().room!, s().scene!, null, templates);
    const c = layout.corners.find((x) => x.vertex === 0 && layout.runs.get(x.runs[0])!.run.kind === kind)!;
    return { type: c.type, owner: c.owner === c.runs[1] ? 'Q' : 'P', linked: c.linked };
  };
  /** Save → reload → the server's `normalise` (pose derivation): the same corner choice and offsets. */
  const roundTrip = () => {
    const before = { corner: corner0(), base: onWall('w0', 'BASE'), p: onWall('w3', 'BASE') };
    load(K2_ROOM, applyRunPoses(K2_ROOM, s().scene!, dims, templates));
    expect({ corner: corner0(), base: onWall('w0', 'BASE'), p: onWall('w3', 'BASE') }).toEqual(before);
  };

  it('L → NONE (Q): the owner closes up; the joiner’s freed corner span is filled (R-mn1); round-trips', () => {
    k2();
    const before = s().scene!;
    expect(s().setCorner(0, 'BASE', { type: 'NONE', owner: 'Q' })).toEqual({ ok: true, changed: true, removed: [] });
    expect(corner0()).toEqual({ type: 'NONE', owner: 'Q', linked: true });
    expect(onWall('w0', 'BASE')).toEqual(['sink 80 [0, 0.8]', '50 [0.8, 1.3]', 'panel [1.3, 1.318]']);
    // P keeps its scribe at the far wall; the 0.30 its reserve frees (0.90 → 0.60) gets a 30.
    expect(onWall('w3', 'BASE')).toEqual([...K2_P_BASE, '30 [1.5, 1.8]']);
    expect(issues()).toEqual(['CORNER_DEAD:WARNING']);
    expectOneStep(before, 0);
    roundTrip();
  });

  it('L → BLIND (Q): the blind module at the owner minimum (blindSide from the owner); BLIND (P) overflows', () => {
    k2();
    const r = s().setCorner(0, 'BASE', { type: 'BLIND', owner: 'Q' });
    expect(r).toMatchObject({ ok: true, changed: true });
    expect(onWall('w0', 'BASE')).toEqual(['B100 [0.055, 1.055]', 'sink 80 [1.055, 1.855]', '50 [1.855, 2.355]', 'panel [2.355, 2.373]']);
    expect(item(at('w0', 'BASE', 0.055)).config).toMatchObject({ options: { blindSide: 'L' }, frontFinish: 'white-matt', templateRev: 1 });
    // blindSide is read-only in the module sheet: it follows the corner owner.
    expectRefused(() => s().setModuleConfig(at('w0', 'BASE', 0.055), { options: { blindSide: 'R' } }), 'editor.kitchen.refuse.config');
    expect(onWall('w3', 'BASE')).toEqual([...K2_P_BASE, '30 [1.5, 1.8]']);
    expect(corner0()).toEqual({ type: 'BLIND', owner: 'Q', linked: true });
    expect(issues()).toEqual([]);
    roundTrip();
    k2();
    expectRefused(() => s().setCorner(0, 'BASE', { type: 'BLIND', owner: 'P' }), 'editor.kitchen.refuse.overflow');
    expectRefused(() => s().setCorner(0, 'BASE', { type: 'L', owner: 'P' }), 'editor.kitchen.refuse.notAllowed');
    expectRefused(() => s().setCorner(2, 'BASE', { type: 'NONE', owner: 'Q' }), 'editor.kitchen.refuse.notACorner');
  });

  it('NONE (Q) → NONE (P) → L: each a shift of the corner chains; back to the plan', () => {
    k2();
    s().setCorner(0, 'BASE', { type: 'NONE', owner: 'Q' });
    expect(s().setCorner(0, 'BASE', { type: 'NONE', owner: 'P' }).ok).toBe(true);
    expect(corner0()).toEqual({ type: 'NONE', owner: 'P', linked: true });
    expect(onWall('w0', 'BASE')).toEqual(['sink 80 [0.6, 1.4]', '50 [1.4, 1.9]', 'panel [1.9, 1.918]']);
    expect(issues()).toEqual(['CORNER_DEAD:WARNING']);
    // P owns the corner now: its freed 0.60 at the vertex is filled, its scribe stays at the far wall.
    expect(onWall('w3', 'BASE')).toEqual([...K2_P_BASE, '30 [1.5, 1.8]', '60 [1.8, 2.4]']);
    roundTrip();
    // Back to an L: P would have to move 0.90 off the vertex, but its chain reaches its far wall (the scribe narrowed
    // to 3 cm and dropped is still too long).
    expectRefused(() => s().setCorner(0, 'BASE', { type: 'L', owner: 'Q' }), 'editor.kitchen.refuse.overflow');
  });

  it('WALL corner ↔ NONE: the wall corner unit goes and comes back at the wall-unit height', () => {
    k2();
    expect(s().setCorner(0, 'WALL', { type: 'NONE', owner: 'Q' }).ok).toBe(true);
    expect(corner0('WALL')).toEqual({ type: 'NONE', owner: 'Q', linked: true });
    expect(onWall('w0', 'WALL')).toEqual(['80 [0, 0.8]', '80 [0.8, 1.6]']);
    expect(issues()).toEqual(['CORNER_GAP:WARNING']);
    expect(s().setCorner(0, 'WALL', { type: 'L', owner: 'Q' }).ok).toBe(true);
    expect(onWall('w0', 'WALL')).toEqual(K2_Q_WALL);
    expect(item(at('w0', 'WALL', 0)).config).toMatchObject({ height: 0.9, width: 0.6 });
    expect(corner0('WALL')).toEqual({ type: 'L', owner: 'Q', linked: true });
    expect(issues()).toEqual([]);
  });

  it('an implicit corner gets its reciprocal links (re-check condition 2)', () => {
    load(K2_ROOM);
    s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 }, wallUnits: false, corners: { 0: { type: 'NONE', owner: 'Q' } } });
    const unlinked = { ...s().scene!, kitchenRuns: s().scene!.kitchenRuns!.map(({ corners: _c, ...r }) => r) };
    load(K2_ROOM, unlinked);
    expect(corner0()).toEqual({ type: 'NONE', owner: 'Q', linked: false });
    expect(s().setCorner(0, 'BASE', { type: 'NONE', owner: 'P' }).ok).toBe(true);
    const q = runOn('w0', 'BASE'), p = runOn('w3', 'BASE');
    expect([q.corners, p.corners]).toEqual([{ start: p.id }, { end: q.id }]);
    expect(corner0()).toEqual({ type: 'NONE', owner: 'P', linked: true });
    // P is the owner now: its freed corner span takes a 60; Q moves out by the 0.60 reserve.
    expect(onWall('w3', 'BASE')).toEqual(['F5 [0, 0.05]', '40 [0.05, 0.45]', 'drawer 60 [0.45, 1.05]', '75 [1.05, 1.8]', '60 [1.8, 2.4]']);
    expect(onWall('w0', 'BASE')).toEqual(['80 [0.6, 1.4]', 'sink 80 [1.4, 2.2]', '60 [2.2, 2.8]', 'panel [2.8, 2.818]']);
    expect(blocks()).toEqual([]);
  });
});

describe('drag protocol (§5.3)', () => {
  it('moves transiently (no history, no validation), drops at the last valid position as one step; saves wait', () => {
    k2();
    const before = s().scene!;
    const validation = s().validation;
    const panel = at('w0', 'BASE', 2.2);
    expect(s().startRunDrag(panel, 7)).toEqual({ ok: true, changed: false });
    expect(s().dragging).toBe(true);
    expect(saveSkipped(s())).toBe(true);
    // Within 5 cm of the 50's edge (t 2.20) it snaps there; 2.434 is quantised to 2.43.
    expect(s().moveRunDrag(2.234)).toMatchObject({ ok: true });
    expect(item(panel).runOffset).toBe(2.2);
    expect(s().moveRunDrag(2.434)).toMatchObject({ ok: true });
    expect(item(panel).runOffset).toBe(2.43);
    expect(s().past.length).toBe(0);
    expect(s().validation).toBe(validation);
    // Past the wall end: refused, the member stays at its last valid place.
    expect(s().moveRunDrag(3.5)).toMatchObject({ ok: false, reason: 'overflow' });
    expect(s().runDrag!.invalid).toBe(true);
    expect(item(panel).runOffset).toBe(2.43);
    // Another pointer's lift is not this drop; setDragging(false) for the drag's own pointer is the checked drop.
    s().setDragging(false, 9);
    expect(s().dragging).toBe(true);
    s().setDragging(false, 7);
    expect(s().dragging).toBe(false);
    expect(s().runDrag).toBeNull();
    expect(item(panel).runOffset).toBe(2.43);
    expect(s().past).toEqual([before]);
    expect(saveSkipped(s())).toBe(false);
    expect(s().validation).not.toBe(validation);
  });

  it('snaps to a neighbour within 5 cm; a drag over a window keeps the last valid position', () => {
    load(room(4.2, 3, { openings: [{ id: 'win', wallIndex: 0, type: 'WINDOW', offset: 1.5, width: 1.2, sillHeight: 0.9, height: 1.2, swing: 'NONE' }] }));
    s().createKitchen({ picks: [{ wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } });
    // K1: the wall unit left of the window (60 at u 0.782); the WALL run is END-fixed, so t = 4.20 − u.
    expect(onWall('w0', 'WALL')).toEqual(['60 [0.782, 1.382]', '60 [2.75, 3.35]', '80 [3.35, 4.15]', 'F5 [4.15, 4.2]']);
    const unit = at('w0', 'WALL', 0.782);
    s().startRunDrag(unit, 1);
    expect(s().moveRunDrag(3.1)).toMatchObject({ ok: true });
    expect(onWall('w0', 'WALL')[0]).toBe('60 [0.5, 1.1]');
    // Over the window: refused, it stays at t 3.10.
    expect(s().moveRunDrag(2.4)).toMatchObject({ ok: false, reason: 'obstacle', obstacleId: 'win' });
    expect(item(unit).runOffset).toBe(3.1);
    // 1.47 is quantised and snapped to the 60's edge (t 1.45, 2 cm away), which meets the window too.
    expect(s().moveRunDrag(1.468)).toMatchObject({ ok: false, reason: 'obstacle' });
    expect(s().moveRunDrag(3.051)).toMatchObject({ ok: true });
    expect(s().endRunDrag(1)).toEqual({ ok: true, changed: true });
    expect(item(unit).runOffset).toBe(3.05);
    // The stretch left beside the window is a gap warning only.
    expect(issues()).toEqual(['RUN_GAP:WARNING']);
  });

  it('a drop that would add a BLOCK reverts to the start scene with its reason; cancel reverts without a step', () => {
    k2();
    const before = s().scene!;
    const panel = at('w0', 'BASE', 2.2);
    s().startRunDrag(panel, 3);
    // A transient position the mid-drag check never offers (onto the 50): the drop's full check refuses it.
    s().commitRun((scene) => ({ ...scene, items: scene.items.map((i) => (i.id === panel ? { ...i, runOffset: 2.0 } : i)) }), { transient: true });
    const r = s().endRunDrag(3);
    expect(r).toMatchObject({ ok: false, refusal: { key: 'editor.kitchen.refuse.block' } });
    expect(s().scene).toBe(before);
    expect(s().past.length).toBe(0);
    expect(s().dragging).toBe(false);
    // Cancel (second finger, Esc): back to the start, no step; cancelDrag routes to it.
    s().startRunDrag(panel, 4);
    s().moveRunDrag(2.5);
    expect(item(panel).runOffset).toBe(2.5);
    s().cancelDrag();
    expect(s().scene).toBe(before);
    expect(s().past.length).toBe(0);
    expect(s().runDrag).toBeNull();
  });

  it('a corner module must stay its run’s corner-side end member; no second drag while one runs', () => {
    k2();
    const l = at('w0', 'BASE', 0);
    s().startRunDrag(l, 1);
    expect(s().moveRunDrag(0.9)).toMatchObject({ ok: false });
    expect(item(l).runOffset).toBe(0);
    expect(s().startRunDrag(at('w0', 'BASE', 0.9), 2)).toMatchObject({ ok: false, refusal: { key: 'editor.kitchen.refuse.dragging' } });
    s().cancelRunDrag();
  });
});

describe('magnetic flush snap on a run drag (CV3-05a3 phone test)', () => {
  /** The gaps of the Q base run (wall 0) by the engine, and its issues. */
  const gaps = () => layoutRuns(s().room!, s().scene!, null, templates).runs.get(runOn('w0', 'BASE').id)!.gaps;
  const gapIssues = () => issues().filter((i) => i.startsWith('RUN_GAP') || i.startsWith('CORNER_GAP'));
  const edges = (id: string) => {
    const l = layoutRuns(s().room!, s().scene!, null, templates).runs.get(runOn('w0', 'BASE').id)!;
    const m = l.members.find((x) => x.item.id === id)!;
    return [m.t0, m.t1] as const;
  };

  it('a module dragged away and back within the range lands exactly flush: no gap, no RUN_GAP, parts rebuilt', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    const fifty = at('w0', 'BASE', 1.7);
    s().startRunDrag(panel, 1);
    expect(s().moveRunDrag(2.43)).toMatchObject({ ok: true });
    expect(item(panel).runOffset).toBe(2.43);
    expect(gaps()).toHaveLength(1);
    // The worktop piece follows the move; the layer's parts are those of this very scene (derived once).
    const farParts = runPartsFor(s().room, s().scene, s().customFurnitureBaseline.templates!, dimsOf(Object.fromEntries(products.map((p) => [p.id, p]))), s().customFurnitureBaseline.runPoses);
    expect(farParts.scene).toBe(s().scene);
    // Back to 2.223: 2.3 cm from the 50's edge (2.20), inside the range: exactly the edge.
    expect(s().moveRunDrag(2.223)).toMatchObject({ ok: true });
    expect(item(panel).runOffset).toBe(2.2);
    // It ends where it started: no undo step (m3), and the scene is the one before the drag.
    expect(s().endRunDrag(1)).toEqual({ ok: true, changed: false });
    expect(edges(panel)[0] - edges(fifty)[1]).toBeCloseTo(0, 12);
    expect(gaps()).toEqual([]);
    expect(gapIssues()).toEqual([]);
    const nearParts = runPartsFor(s().room, s().scene, s().customFurnitureBaseline.templates!, dimsOf(Object.fromEntries(products.map((p) => [p.id, p]))), s().customFurnitureBaseline.runPoses);
    expect(nearParts.result.runs.get(runOn('w0', 'BASE').id)!.parts).not.toEqual(farParts.result.runs.get(runOn('w0', 'BASE').id)!.parts);
  });

  it('a drag that returns to its start offset records no undo step and leaves the design clean (m3)', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    const before = s().scene!;
    const dirty = s().dirty;
    s().startRunDrag(panel, 1);
    expect(s().moveRunDrag(2.43)).toMatchObject({ ok: true });
    expect(s().moveRunDrag(2.223)).toMatchObject({ ok: true }); // snaps back onto the start edge, 2.2
    expect(item(panel).runOffset).toBe(2.2);
    expect(s().endRunDrag(1)).toEqual({ ok: true, changed: false });
    expect(s().scene).toBe(before);
    expect(s().past.length).toBe(0);
    expect(s().dirty).toBe(dirty);
    expect(s().runDrag).toBeNull();
  });

  it('a refused transient write keeps the real offset and marks the outline invalid (m4)', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    s().startRunDrag(panel, 1);
    expect(s().moveRunDrag(2.43)).toMatchObject({ ok: true });
    const realOffset = s().runDrag!.offset;
    // The geometric refusal keeps the real offset (a limit refusal in `commitRun` takes the same branch).
    expect(s().moveRunDrag(3.5)).toMatchObject({ ok: false });
    expect(s().runDrag!.offset).toBe(realOffset);
    expect(s().runDrag!.invalid).toBe(true);
    s().cancelRunDrag();
  });

  it('S1-01 D2: a camera saved during a run drag survives its cancel and a refused drop (review 2)', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    const camera = { id: 'cam', name: 'H1', mode: 'ORBIT' as const, position: [1, 1.2, 3] as [number, number, number], target: [2, 1, 1] as [number, number, number], fov: 50 };
    s().startRunDrag(panel, 1);
    s().moveRunDrag(2.43);
    useEditorStore.setState({ scene: { ...s().scene!, cameras: [camera] } });
    s().cancelRunDrag();
    expect(s().scene!.cameras).toEqual([camera]);
    expect(item(panel).runOffset).toBe(2.2);
    // And a camera deleted during a drag stays deleted.
    s().startRunDrag(panel, 2);
    s().moveRunDrag(2.43);
    const { cameras: _gone, ...without } = s().scene!;
    useEditorStore.setState({ scene: without });
    s().cancelRunDrag();
    expect(s().scene!.cameras).toBeUndefined();
  });

  it('the hinted layout gives the same parts as a fresh derivation (m10)', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    s().startRunDrag(panel, 1);
    s().moveRunDrag(2.43);
    const dims = dimsOf(Object.fromEntries(products.map((p) => [p.id, p])));
    const base = s().customFurnitureBaseline;
    const hinted = runPartsFor(s().room, s().scene, base.templates!, dims, base.runPoses);
    const fresh = runPartsFor(s().room, { ...s().scene! }, base.templates!, dims, base.runPoses); // a copy: no hint
    expect(fresh.result.runs).toEqual(hinted.result.runs);
    s().cancelRunDrag();
  });

  it('outside the range the gap is kept (a deliberate filler-sized gap); the drop validates once', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    s().startRunDrag(panel, 1);
    // 4 cm from the edge: beyond 3 cm, so the 1 cm grid position stays.
    expect(s().moveRunDrag(2.24)).toMatchObject({ ok: true });
    expect(item(panel).runOffset).toBe(2.24);
    s().endRunDrag(1);
    expect(gaps().map((g) => Math.round(g.width * 1000) / 1000)).toEqual([0.04]);
    expect(gapIssues()).toEqual(['RUN_GAP:WARNING']);
  });

  it('a corner gap closes: the module snaps exactly to the corner limit within the range, and keeps a larger gap', () => {
    k2();
    expect(s().setCorner(0, 'BASE', { type: 'NONE', owner: 'Q' }).ok).toBe(true);
    for (const id of [at('w0', 'BASE', 1.3), at('w0', 'BASE', 0.8)]) expect(s().removeModule(id).ok).toBe(true);
    const sink = at('w0', 'BASE', 0);
    s().startRunDrag(sink, 1);
    expect(s().moveRunDrag(0.4)).toMatchObject({ ok: true });
    expect(s().moveRunDrag(0.021)).toMatchObject({ ok: true });
    expect(item(sink).runOffset).toBe(0);
    s().endRunDrag(1);
    expect(issues().filter((i) => i.startsWith('CORNER_GAP'))).toEqual([]);
    expect(edges(sink)[0]).toBe(0);
    // 4 cm out of the corner: kept (a 4 cm gap at a corner is above the 3 mm tolerance).
    s().startRunDrag(sink, 2);
    s().moveRunDrag(0.04);
    s().endRunDrag(2);
    expect(item(sink).runOffset).toBe(0.04);
    expect(issues().filter((i) => i.startsWith('CORNER_GAP'))).toEqual(['CORNER_GAP:WARNING']);
  });

  it('the free wall end is a magnet too', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    s().startRunDrag(panel, 1);
    // The Q wall is 3.0 m: the panel (0.018) stands flush to the wall end at t 2.982.
    expect(s().moveRunDrag(2.96)).toMatchObject({ ok: true });
    expect(item(panel).runOffset).toBe(2.982);
    s().cancelRunDrag();
  });

  it('a drag move is one store write, an unchanged move none; the cost lines wait for the first read', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    s().startRunDrag(panel, 1);
    let writes = 0;
    const off = useEditorStore.subscribe(() => writes++);
    s().moveRunDrag(2.43);
    expect(writes).toBe(1);
    s().moveRunDrag(2.43);
    s().moveRunDrag(2.432);
    expect(writes).toBe(1);
    off();
    const reuses = runLayoutReuses.count;
    const sel = selectRunParts(s());
    expect(runLayoutReuses.count).toBe(reuses + 1);
    const lines = Object.getOwnPropertyDescriptor(sel, 'runLines')!;
    expect(typeof lines.get).toBe('function');
    s().cancelRunDrag();
  });
});

describe('locks and saves (m16, M6)', () => {
  it('generic actions on a member refer to the Mutfak tool while run editing is on, and keep the delete-only text with the flag off', () => {
    k2();
    const id = at('w0', 'BASE', 0.9);
    const it0 = item(id);
    s().moveItem(id, { ...it0.position, x: it0.position.x + 0.1 });
    expect(s().placementNotice).toBe(RUN_USE_KITCHEN);
    useEditorStore.setState({ customFurnitureEnabled: false });
    s().moveItem(id, { ...it0.position, x: it0.position.x + 0.1 });
    expect(s().placementNotice).toBe(RUN_LOCKED);
    expectRefused(() => s().removeModule(id), RUN_LOCKED);
  });

  it('saveSkipped: read-only, no scene, or a drag in progress', () => {
    const base = { readOnly: false, scene: emptyScene('r'), designId: 'd', dragging: false };
    expect(saveSkipped(base)).toBe(false);
    expect(saveSkipped({ ...base, dragging: true })).toBe(true);
    expect(saveSkipped({ ...base, readOnly: true })).toBe(true);
    expect(saveSkipped({ ...base, scene: null })).toBe(true);
  });
});

describe('05a1b review fixes', () => {
  it('MJ1: a narrower module never pulls a wall-anchored chain off its wall; mn1: only the chain right behind it closes', () => {
    k2();
    // P (fixed at the corner): F5 | 45 | drawer 60 | 40. The drawer 60 → 50: the 45 and the scribe stay at the wall.
    expect(s().resizeModule(at('w3', 'BASE', 0.5), { width: 0.5 }).ok).toBe(true);
    expect(onWall('w3', 'BASE')).toEqual(['F5 [0, 0.05]', '45 [0.05, 0.5]', 'drawer 50 [0.6, 1.1]', '40 [1.1, 1.5]']);
    // The 40 goes: the drawer behind it closes up; the group at the wall (beyond the gap) stays.
    expect(s().removeModule(at('w3', 'BASE', 1.1)).ok).toBe(true);
    expect(onWall('w3', 'BASE')).toEqual(['F5 [0, 0.05]', '45 [0.05, 0.5]', 'drawer 50 [1, 1.5]']);
    // changeModuleTemplate to a narrower template follows the same rule.
    k2();
    expect(s().changeModuleTemplate(at('w3', 'BASE', 0.05), 'tpl-cekmeceli-alt').ok).toBe(true);
    expect(onWall('w3', 'BASE')[0]).toBe('F5 [0, 0.05]');
  });

  it('MJ2/B1: the same choice changes nothing; L → BLIND (same owner) keeps the module id and the vase on it', () => {
    k2();
    const l = at('w0', 'BASE', 0);
    const li = item(l);
    const vase = { id: 'vase1', productId: 'vase', variantId: null, assetVersion: 1, position: { x: li.position.x, y: 0.9, z: li.position.z }, rotationY: 0, anchor: 'SURFACE' as const, origin: 'MANUAL' as const, parentItemId: l };
    load(K2_ROOM, { ...s().scene!, items: [...s().scene!.items, vase], lighting: { ...s().scene!.lighting, fixtures: [{ itemId: 'vase1', on: true, intensity: 1 }] } });
    const before = s().scene;
    expect(s().setCorner(0, 'BASE', { type: 'L', owner: 'Q' })).toEqual({ ok: true, changed: false });
    expect(s().scene).toBe(before);
    expect(s().past.length).toBe(0);
    const r = s().setCorner(0, 'BASE', { type: 'BLIND', owner: 'Q' });
    expect(r).toMatchObject({ ok: true, changed: true, ids: [l], removed: [] });
    expect(item(l)).toMatchObject({ productId: 'tpl-kor-kose-alt', runOffset: 0.055, config: { width: 1, options: { blindSide: 'L' } } });
    expect(item('vase1').parentItemId).toBe(l);
    // NONE: the module goes; the preview names the vase first, and its light entry goes with it.
    const preview = s().setCorner(0, 'BASE', { type: 'NONE', owner: 'Q' }, { preview: true });
    expect(preview).toMatchObject({ ok: true, changed: false, removed: ['vase1'] });
    expect(item(l)).toBeDefined();
    expect(s().setCorner(0, 'BASE', { type: 'NONE', owner: 'Q' })).toMatchObject({ ok: true, changed: true, removed: ['vase1'] });
    expect(s().scene!.items.some((i) => i.id === 'vase1' || i.id === l)).toBe(false);
    expect(s().scene!.lighting.fixtures ?? []).toEqual([]);
  });

  it('removeModule takes the light entries of its guests (shared clean-up)', () => {
    k2();
    const sink = at('w0', 'BASE', 0.9);
    const si = item(sink);
    const vase = { id: 'vase2', productId: 'vase', variantId: null, assetVersion: 1, position: { x: si.position.x, y: 0.9, z: si.position.z }, rotationY: 0, anchor: 'SURFACE' as const, origin: 'MANUAL' as const, parentItemId: sink };
    load(K2_ROOM, { ...s().scene!, items: [...s().scene!.items, vase], lighting: { ...s().scene!.lighting, fixtureItemId: 'vase2', fixtures: [{ itemId: 'vase2', on: true, intensity: 1 }] } });
    useEditorStore.setState({ hoveredItemId: 'vase2' });
    expect(s().removeModule(sink)).toMatchObject({ ok: true, changed: true, removed: ['vase2'] });
    expect(s().scene!.lighting).toMatchObject({ fixtureItemId: null, fixtures: [] });
    expect(s().hoveredItemId).toBeNull();
  });

  it('mn5/n5: a corner change that ripples a module into an obstacle is refused with `obstacle`; per-member door/window identities', () => {
    k2();
    // A low window (sill 0.50) just past Q's panel: the blind corner would push the panel into it.
    s().setRoom({ ...K2_ROOM, openings: [{ id: 'low', wallIndex: 0, type: 'WINDOW', offset: 2.25, width: 0.5, sillHeight: 0.5, height: 1.0, swing: 'NONE' }] });
    expectRefused(() => s().setCorner(0, 'BASE', { type: 'BLIND', owner: 'Q' }), 'editor.kitchen.refuse.obstacle');
    const issue = (ids: string[]) => ({ code: 'RUN_OPENING_CONFLICT', itemIds: ids, message: '', severity: 'BLOCK', details: { runId: 'r', key: 'd:door' } }) as never;
    expect(blockIdentity(issue(['a']))).not.toBe(blockIdentity(issue(['b'])));
    expect(newBlocks({ issues: [issue(['a'])] }, { issues: [issue(['a']), issue(['b'])] }).map((i) => i.itemIds)).toEqual([['b']]);
  });

  it('mn6/n1: a transient write only inside a run drag; mn3: undo and redo wait for the drag', () => {
    k2();
    const panel = at('w0', 'BASE', 2.2);
    expectRefused(() => s().commitRun((scene) => ({ ...scene, items: scene.items.map((i) => (i.id === panel ? { ...i, runOffset: 2.5 } : i)) }), { transient: true }), 'editor.kitchen.refuse.notDragging');
    expectRefused(() => s().moveModule(panel, 2.5, { transient: true }), 'editor.kitchen.refuse.notDragging');
    s().setRunParts('kitchen', { worktop: 'oak' });
    s().startRunDrag(panel, 1);
    s().moveRunDrag(2.5);
    s().undo();
    s().redo();
    expect(runOn('w0', 'BASE').worktop).toEqual({ finish: 'oak' });
    expect(item(panel).runOffset).toBe(2.5);
    s().endRunDrag(1);
    expect(s().past.length).toBe(2);
  });

  it('n4/mn4: each press is checked (a refused press keeps the chain); a drag start commits the chain first', () => {
    vi.useFakeTimers();
    k2();
    const before = s().scene!;
    const id = at('w0', 'BASE', 1.7);
    expect(s().resizeModule(id, { width: 0.55 }, { coalesce: true }).ok).toBe(true);
    expectRefused(() => s().resizeModule(id, { width: 2 }, { coalesce: true }), 'editor.kitchen.refuse.config');
    expect(item(id).config!.width).toBe(0.55);
    expect(s().runSteps).toEqual({ start: before });
    // A free drag starts within 600 ms: the chain becomes its step first.
    s().setDragging(true, 5);
    expect(s().runSteps).toBeNull();
    expect(s().past).toEqual([before]);
    s().setDragging(false, 5);
    vi.advanceTimersByTime(STEP_COALESCE_MS);
    expect(s().past).toEqual([before]);
  });

  it('mn9: reattach keeps a corner link to an adjacent wall and drops one that no longer meets it (both sides)', () => {
    const r = room(3, 2.4);
    load(r);
    s().createKitchen({ picks: [{ wallId: 'w0' }], fridge: { kind: 'NONE' }, wallUnits: false });
    const a = runOn('w0', 'BASE').id;
    const far = { id: 'far', kind: 'BASE' as const, wall: { wallId: 'w2' }, fixedEnd: 'START' as const, inset: 0, corners: { end: a } };
    const linked = { ...s().scene!, kitchenRuns: [...s().scene!.kitchenRuns!.map((x) => ({ ...x, corners: { start: 'far' } })), far] };
    const renamed = { ...r, walls: [{ id: 'x0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] };
    load(renamed, linked);
    expect(s().reattachRun(a).ok).toBe(true);
    expect(s().scene!.kitchenRuns!.find((x) => x.id === a)).toMatchObject({ wall: { wallId: 'x0' } });
    expect(s().scene!.kitchenRuns!.find((x) => x.id === a)!.corners).toBeUndefined();
    expect(s().scene!.kitchenRuns!.find((x) => x.id === 'far')!.corners).toBeUndefined();
  });

  it('mn10: every open end skipped → nothing changes, with the reasons', () => {
    k2();
    s().removeModule(at('w0', 'BASE', 2.2));
    s().setRoom({ ...K2_ROOM, openings: [{ id: 'low', wallIndex: 0, type: 'WINDOW', offset: 2.2, width: 0.4, sillHeight: 0.5, height: 1.0, swing: 'NONE' }] });
    const before = s().scene;
    const r = s().addEndPanels('kitchen');
    expect(r).toMatchObject({ ok: true, changed: false, warnings: [{ code: 'panelSkipped', reason: 'obstacle' }] });
    expect(s().scene).toBe(before);
  });
});
