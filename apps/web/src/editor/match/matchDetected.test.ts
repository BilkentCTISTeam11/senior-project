import { describe, expect, it } from 'vitest';
import { SceneDocumentSchema } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { reasonText } from './matchCopy';
import { buildMatchedItem } from './matchPlacement';
import { buildRows, entryAxisMask, planMatchApply, planMatchRevert, rowPicks, type MatchApplyContext } from './matchPlan';
import { entry, obj, product, productMap, proposalOf, scanRoom, scene } from './matchTestKit';
import { parseProposal } from './matchTypes';

/** M9-7b S1a-3: the web applies what the worker decided: `entry.level`, `entry.place` (single curtains too), `entry.absorbs`, and the LOW-quality wording. */
let n = 0;
const ctx = (room: ReturnType<typeof scanRoom>, over: Partial<MatchApplyContext> = {}): MatchApplyContext => ({
  room, scene: scene(), products: productMap(product('p1')), newId: () => `d${++n}`, blocksNew: () => false, ...over,
});
const withoutItems = (s: ReturnType<typeof scene>, ids: ReadonlySet<string>) => ({
  ...s, items: s.items.filter((i) => !ids.has(i.id)), capturedEdits: s.capturedEdits?.filter((e) => !(e.replacedByItemId && ids.has(e.replacedByItemId))),
});
const podium = { id: 'P', x: 3, z: 0, width: 3, depth: 4, elevation: 0.15 };
const LEVEL = { levelId: 'P', y: 0.15 };

describe('entry fields are parsed leniently', () => {
  const parse = (patch: Record<string, unknown>) => parseProposal(proposalOf([{ ...entry('a'), ...patch } as never]));
  it('level, absorbs and lowReason are kept when well formed', () => {
    const e = parse({ level: { levelId: 'P', y: 0.35 }, absorbs: ['b', 'c'], reasonCode: 'LOW_QUALITY', lowReason: 'FRAGMENT' })!.entries[0]!;
    expect(e).toMatchObject({ level: { levelId: 'P', y: 0.35 }, absorbs: ['b', 'c'], lowReason: 'FRAGMENT' });
    expect(parse({ level: { levelId: null, y: 0 } })!.entries[0]!.level).toEqual({ levelId: null, y: 0 });
  });
  it('a malformed value drops that field only, never the entry or the proposal', () => {
    for (const bad of [{ levelId: 5, y: 1 }, { levelId: 'P' }, { levelId: 'P', y: 'x' }, { levelId: 'P', y: -1 }, { levelId: 'P', y: 99 }, 'x', null, []]) {
      const p = parse({ level: bad });
      expect(p, JSON.stringify(bad)).not.toBeNull();
      expect(p!.entries[0]).not.toHaveProperty('level');
    }
    for (const bad of ['b', [1], [''], Array(17).fill('x'), [], null]) {
      const p = parse({ absorbs: bad });
      expect(p, JSON.stringify(bad)).not.toBeNull();
      expect(p!.entries[0]).not.toHaveProperty('absorbs');
    }
    for (const bad of ['fragment', 7, 'A'.repeat(40), '']) expect(parse({ lowReason: bad })!.entries[0]).not.toHaveProperty('lowReason');
  });
});

describe('entry.level at both comparison sites (review of S1a-3, rule 1)', () => {
  const room = scanRoom([], { raisedAreas: [podium] });
  const p = product('p1');
  const plant = obj('pl', 'decor.plant', 4.5, 2); // a DETECTOR box: the normaliser saved y = 0 although it stands on the podium

  it('without the level a plant on the podium is refused (its saved y = 0 is no observation); with it, it stands on the podium', () => {
    expect(buildMatchedItem(room, scene(), p, plant)).toEqual({ ok: false, reason: 'LEVEL_MISMATCH' });
    expect(buildMatchedItem(room, scene(), p, plant, { level: LEVEL })).toMatchObject({ ok: true, item: { position: { x: 4.5, y: 0.15, z: 2 }, origin: 'MATCH' } });
  });
  it('the level names the observation at the LEVEL_MISMATCH test too: a level that the footprint does not end on is still refused', () => {
    // The footprint is wholly on the floor (x = 1), the worker's level says podium: the placement ends at y 0, 0.15 away from the named level.
    expect(buildMatchedItem(room, scene(), p, obj('f', 'decor.plant', 1, 2), { level: LEVEL })).toEqual({ ok: false, reason: 'LEVEL_MISMATCH' });
  });
  it('only an uncorrected DETECTOR box takes the level: a RoomPlan box and a corrected box keep their own y', () => {
    expect(buildMatchedItem(room, scene(), p, obj('r', 'decor.plant', 4.5, 2, { source: 'ROOMPLAN' }), { level: LEVEL })).toEqual({ ok: false, reason: 'LEVEL_MISMATCH' });
    expect(buildMatchedItem(room, scene(), p, obj('u', 'decor.plant', 4.5, 2, { userCorrected: true }), { level: LEVEL })).toEqual({ ok: false, reason: 'LEVEL_MISMATCH' });
  });
  it('the footprint that is really placed is re-checked: a product read sideways by the box but placed direct that crosses the riser is not lifted (blocked); turned it stands', () => {
    // Detector box 0.8 square at x = 3.6 (on the podium, edge x = 3). The product is 1.6 x 0.4: direct (along x) it crosses the riser, turned 90 it does not.
    const long = product('long', { width: 1.6, depth: 0.4, height: 0.45 });
    const seen = obj('a', 'tables.coffee', 3.6, 2);
    expect(buildMatchedItem(room, scene(), long, seen, { level: LEVEL })).toMatchObject({ ok: false });
    expect(buildMatchedItem(room, scene(), long, seen, { level: LEVEL, rotationY: Math.PI / 2 })).toMatchObject({ ok: true, item: { position: { y: 0.15 }, rotationY: Math.PI / 2 } });
  });
});

describe('planMatchApply with entry.level', () => {
  const room = scanRoom([obj('pl', 'decor.plant', 4.5, 2)], { raisedAreas: [podium] });
  const pick = (patch = {}) => [{ entry: entry('pl', { level: LEVEL, ...patch }), productId: 'p1' }];

  it('places the detector plant on the podium; without the level the apply skips it with LEVEL_MISMATCH', () => {
    const plan = planMatchApply(ctx(room), pick());
    expect(plan.placed).toHaveLength(1);
    expect(plan.scene.items[0]!.position.y).toBe(0.15);
    expect(planMatchApply(ctx(room), pick({ level: undefined })).skipped).toEqual([{ capturedId: 'pl', reason: 'LEVEL_MISMATCH' }]);
  });
  // Orchestrator decision M1 (owner Q3 (a): a floor item on a raised area stands on it): a detector box the user MOVED is placeable on the level under its moved
  // footprint (the hints' share rule); the matcher's `entry.level` was for where the scan saw it.
  const movedBy = (dx: number) => scene({ capturedEdits: [{ capturedId: 'pl', move: { dx, dz: 0, dRotationY: 0 } }] });
  it('M1: a moved detector floor box takes the level under its MOVED footprint: onto the podium it stands on it, off it it stands on the floor, with or without entry.level', () => {
    for (const patch of [{}, { level: undefined }]) {
      const onto = planMatchApply(ctx(room, { scene: movedBy(0.1), allowEdited: true }), pick(patch)); // still on the podium (x 4.6)
      expect(onto.placed, 'on the podium').toHaveLength(1);
      expect(onto.scene.items[0]!.position.y).toBe(0.15);
      const off = planMatchApply(ctx(room, { scene: movedBy(-2.6), allowEdited: true }), pick(patch)); // x 1.9: on the floor, away from the stale entry.level
      expect(off.placed, 'off the podium').toHaveLength(1);
      expect(off.scene.items[0]!.position.y).toBe(0);
    }
  });
  it('M1: a moved box that is not a detector floor box (RoomPlan, corrected) keeps the stale-y test', () => {
    for (const patch of [{ source: 'ROOMPLAN' as const }, { userCorrected: true }]) {
      const r = scanRoom([obj('pl', 'decor.plant', 4.5, 2, patch)], { raisedAreas: [podium] });
      const plan = planMatchApply(ctx(r, { scene: movedBy(0.1), allowEdited: true }), pick());
      expect(plan.placed).toHaveLength(0);
      expect(plan.skipped).toEqual([{ capturedId: 'pl', reason: 'LEVEL_MISMATCH' }]);
    }
  });
});

describe('entry.place for a single bound curtain', () => {
  const curtain = obj('k', 'textiles.curtain', 2.8, 0.075, { anchor: 'WALL', width: 0.9, depth: 0.15, height: 2.4, position: { x: 2.2, y: 0, z: 0.075 } });
  const wall = product('p1', { anchorType: 'WALL', allowedAnchors: ['WALL'], depth: 0.1, height: 2.4, width: 1.9, categorySlug: 'perde' });
  it('is placed at the opening centre of the run (the place), not at the box, and hides nothing else', () => {
    const room = scanRoom([curtain]);
    const e = entry('k', { place: { x: 3.4, z: 0.075, width: 1.9, members: ['k'] } });
    const plan = planMatchApply(ctx(room, { products: productMap(wall) }), [{ entry: e, productId: 'p1' }]);
    expect(plan.placed).toHaveLength(1);
    expect(plan.scene.items[0]!.position.x).toBeCloseTo(3.4, 6);
    expect(plan.scene.items[0]!.wallIndex).toBe(0);
    expect(plan.scene.capturedEdits).toEqual([{ capturedId: 'k', replacedByItemId: plan.placed[0]!.itemId }]);
  });
  it('a bound run: the leader at the place, the fragment hidden; reverting brings it back', () => {
    const fragment = obj('f', 'textiles.curtain', 2.3, 0.075, { anchor: 'WALL', width: 0.4, depth: 0.15, height: 0.8, position: { x: 2.3, y: 0.9, z: 0.075 } });
    const room = scanRoom([curtain, fragment]);
    const leader = entry('k', { groupId: 'g', place: { x: 3.4, z: 0.075, width: 1.9, members: ['k', 'f'] } });
    const follower = entry('f', { groupId: 'g', mergedInto: 'k' });
    const rows = buildRows(proposalOf([leader, follower]), room, scene());
    const plan = planMatchApply(ctx(room, { products: productMap(wall) }), rowPicks(rows[0]!, 'p1'));
    expect(plan.scene.capturedEdits!.find((x) => x.capturedId === 'f')).toEqual({ capturedId: 'f', hidden: true, hiddenByItemId: plan.placed[0]!.itemId });
    const back = planMatchRevert({ scene: plan.scene, proposal: proposalOf([leader, follower]), decisions: undefined, remove: withoutItems }, undefined);
    expect(back.scene.capturedEdits ?? []).toEqual([]);
  });
});

describe('entry.absorbs (R5, owner Q8 (a))', () => {
  const kept = obj('a', 'decor.plant', 2, 2, { width: 0.8, depth: 0.8 });
  const twin = obj('b', 'decor.plant', 2.1, 2.1, { width: 0.5, depth: 0.5 });
  const room = scanRoom([kept, twin]);
  const keptEntry = entry('a', { absorbs: ['b'] });
  const twinEntry = entry('b', { tier: 'KEEP', candidates: [], reasonCode: 'R5', reasonTr: 'Aynı eşyanın ikinci kutusu: kutu kalsın' });
  const proposal = proposalOf([keptEntry, twinEntry]);
  const apply = (s = scene(), allowEdited = false) => planMatchApply(ctx(room, { scene: s, allowEdited }), [{ entry: keptEntry, productId: 'p1' }]);

  it('hides the twin box with the placed product, in the same scene (one commit, so one undo step); the scene validates', () => {
    const plan = apply();
    expect(plan.placed).toHaveLength(1);
    expect(plan.scene.capturedEdits!.find((e) => e.capturedId === 'b')).toEqual({ capturedId: 'b', hidden: true, hiddenByItemId: plan.placed[0]!.itemId });
    expect(SceneDocumentSchema.safeParse(plan.scene).success).toBe(true);
    // The twin's row (a KEEP row) turns hidden with it.
    expect(buildRows(proposal, room, plan.scene).find((r) => r.entry.capturedId === 'b')!.state).toBe('hidden');
  });
  it('leaves a twin the user touched alone: moved, recoloured, hidden or replaced by their own item', () => {
    for (const edit of [{ capturedId: 'b', move: { dx: 0.2, dz: 0, dRotationY: 0 } }, { capturedId: 'b', colorHex: '#aa0000' }, { capturedId: 'b', hidden: true }, { capturedId: 'b', replacedByItemId: 'mine' }]) {
      const s = scene({ items: edit.replacedByItemId ? [{ id: 'mine', productId: 'p1', variantId: null, assetVersion: 1, position: { x: 2.1, y: 0, z: 2.1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }] : [], capturedEdits: [edit] });
      const plan = apply(s);
      expect(plan.scene.capturedEdits!.find((e) => e.capturedId === 'b'), JSON.stringify(edit)).toEqual(edit);
    }
  });
  it('a twin that left the room or is already hidden in the room document is not touched', () => {
    const gone = planMatchApply(ctx(scanRoom([kept])), [{ entry: keptEntry, productId: 'p1' }]);
    expect(gone.placed).toHaveLength(1);
    expect(gone.scene.capturedEdits!.map((e) => e.capturedId)).toEqual(['a']);
    const hiddenInRoom = planMatchApply(ctx(scanRoom([kept, { ...twin, visible: false }])), [{ entry: keptEntry, productId: 'p1' }]);
    expect(hiddenInRoom.scene.capturedEdits!.map((e) => e.capturedId)).toEqual(['a']);
  });
  it('"Tümünü geri al" and a row\'s "Kutuya dön" bring the twin back with the kept box', () => {
    const plan = apply();
    for (const only of [undefined, plan.placed.map((p) => p.itemId)]) {
      const back = planMatchRevert({ scene: plan.scene, proposal, decisions: undefined, remove: withoutItems }, only);
      expect(back.removed).toHaveLength(1);
      expect(back.scene.capturedEdits ?? []).toEqual([]);
    }
  });
  it('the editor store: the placement and the hiding are one commit (one undo restores the boxes)', async () => {
    const { useEditorStore } = await import('../editor.store');
    useEditorStore.getState().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene: scene(), products: [product('p1')] });
    const before = useEditorStore.getState().past.length;
    const plan = useEditorStore.getState().applyMatchPicks([{ entry: keptEntry, productId: 'p1' }]);
    expect(plan!.placed).toHaveLength(1);
    expect(useEditorStore.getState().past.length).toBe(before + 1);
    expect(useEditorStore.getState().scene!.capturedEdits!.some((e) => e.capturedId === 'b' && e.hidden)).toBe(true);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().scene!.capturedEdits ?? []).toEqual([]);
  });
});

describe('LOW-quality rows speak the user\'s language', () => {
  const low = (lowReason?: string) => ({ reasonCode: 'LOW_QUALITY', reasonTr: 'Yaklaşık: kutu eksik görüldü · parça', ...(lowReason ? { lowReason } : {}) });
  it('Turkish and English words for every reason the matcher can give; an unknown reason or an older run keeps the worker\'s Turkish line', async () => {
    const tr = (await testI18n('tr')).t.bind(await testI18n('tr'));
    const en = (await testI18n('en')).t.bind(await testI18n('en'));
    const reasons = ['FRAGMENT', 'CLAMPED_W', 'CLAMPED_H', 'CLAMPED_D', 'NO_OPENING', 'INSIDE_ROOMPLAN', 'STRADDLES_LEVEL', 'LIFTED_TO_LEVEL', 'PAST_WALL_END', 'LOW_SCORE', 'FEW_OBS', 'DUPLICATE'];
    for (const r of reasons) {
      expect(reasonText(tr, low(r)), r).toMatch(/^Yaklaşık: kutu eksik görüldü · .+/);
      expect(reasonText(en, low(r)), r).toMatch(/^Approximate: the box was seen incompletely · .+/);
    }
    expect(reasonText(tr, low('FRAGMENT'))).toBe('Yaklaşık: kutu eksik görüldü · parça');
    expect(reasonText(en, low('FRAGMENT'))).toBe('Approximate: the box was seen incompletely · a fragment');
    expect(reasonText(en, low('SOMETHING_NEW'))).toBe('Yaklaşık: kutu eksik görüldü · parça');
    expect(reasonText(en, low())).toBe('Yaklaşık: kutu eksik görüldü · parça');
  });
});

// Review H1: a revert brings back exactly the boxes THIS apply hid.
describe('revert un-hides only what the apply hid (review H1)', () => {
  const kept = obj('a', 'decor.plant', 2, 2, { width: 0.8, depth: 0.8 });
  const twin = obj('b', 'decor.plant', 2.1, 2.1, { width: 0.5, depth: 0.5 });
  const keptEntry = entry('a', { absorbs: ['b'] });
  const revert = (scn: ReturnType<typeof scene>, proposal: ReturnType<typeof proposalOf> | null, only?: string[]) => planMatchRevert({ scene: scn, proposal, decisions: undefined, remove: withoutItems }, only);

  it('a twin the user hid before the apply stays hidden through "Tümünü geri al" and "Kutuya dön"; the apply left it unmarked', () => {
    const userHid = scene({ capturedEdits: [{ capturedId: 'b', hidden: true }] });
    const plan = planMatchApply(ctx(scanRoom([kept, twin]), { scene: userHid }), [{ entry: keptEntry, productId: 'p1' }]);
    expect(plan.scene.capturedEdits!.find((e) => e.capturedId === 'b')).toEqual({ capturedId: 'b', hidden: true });
    for (const only of [undefined, plan.placed.map((p) => p.itemId)]) {
      const back = revert(plan.scene, proposalOf([keptEntry]), only);
      expect(back.scene.capturedEdits ?? []).toEqual([{ capturedId: 'b', hidden: true }]);
    }
  });
  it('a run member the user hid before the apply stays hidden; the one the apply hid comes back', () => {
    const k = obj('k', 'textiles.curtain', 2.8, 0.075, { anchor: 'WALL', width: 0.9, depth: 0.15, height: 2.4 });
    const m1 = obj('m1', 'textiles.curtain', 2.3, 0.075, { anchor: 'WALL', width: 0.4, depth: 0.15, height: 0.8 });
    const m2 = obj('m2', 'textiles.curtain', 3.5, 0.075, { anchor: 'WALL', width: 0.4, depth: 0.15, height: 0.8 });
    const wall = product('p1', { anchorType: 'WALL', allowedAnchors: ['WALL'], depth: 0.1, height: 2.4, width: 1.9 });
    const leader = entry('k', { place: { x: 3, z: 0.075, width: 1.9, members: ['k', 'm1', 'm2'] } });
    const plan = planMatchApply(ctx(scanRoom([k, m1, m2]), { scene: scene({ capturedEdits: [{ capturedId: 'm1', hidden: true }] }), products: productMap(wall) }), [{ entry: leader, productId: 'p1' }]);
    const back = revert(plan.scene, proposalOf([leader]));
    expect(back.scene.capturedEdits ?? []).toEqual([{ capturedId: 'm1', hidden: true }]);
  });
  it('a twin hidden by an earlier apply comes back although the current proposal (a rerun) no longer lists absorbs, and survives a save and reload of the scene', () => {
    const plan = planMatchApply(ctx(scanRoom([kept, twin])), [{ entry: keptEntry, productId: 'p1' }]);
    const reloaded = SceneDocumentSchema.parse(JSON.parse(JSON.stringify(plan.scene)));
    expect(reloaded.capturedEdits!.find((e) => e.capturedId === 'b')).toMatchObject({ hidden: true, hiddenByItemId: plan.placed[0]!.itemId });
    for (const proposal of [proposalOf([entry('a')]), null, proposalOf([])]) {
      expect(revert(reloaded, proposal).scene.capturedEdits ?? []).toEqual([]);
    }
  });
  it('reverting a different item leaves the twin hidden; the marker never outlives the hiding', () => {
    const plan = planMatchApply(ctx(scanRoom([kept, twin])), [{ entry: keptEntry, productId: 'p1' }]);
    expect(revert(plan.scene, null, ['unrelated']).scene.capturedEdits!.find((e) => e.capturedId === 'b')!.hidden).toBe(true);
  });
});

describe('entryAxisMask (review L4): a stale p1b.3 detector entry has no mask on the proposal', () => {
  const room = scanRoom([obj('d', 'decor.plant', 1, 1), obj('r', 'decor.plant', 2, 2, { source: 'ROOMPLAN' }), obj('c', 'decor.plant', 3, 3, { userCorrected: true })]);
  it('is inferred from a detector box, absent for RoomPlan and corrected boxes, and the entry\'s own mask wins', () => {
    expect(entryAxisMask(entry('d'), room)).toEqual([true, true, false]);
    expect(entryAxisMask(entry('r'), room)).toBeUndefined();
    expect(entryAxisMask(entry('c'), room)).toBeUndefined();
    expect(entryAxisMask({ ...entry('d'), axisMask: [false, true, true] }, room)).toEqual([false, true, true]);
    expect(entryAxisMask(entry('nope'), room)).toBeUndefined();
  });
});

describe('a bound run places at the opening centre whatever the leader\'s raw yaw (review L2)', () => {
  it('a leader whose detector yaw is a quarter turn off does not shift the wall point', () => {
    const wall = product('p1', { anchorType: 'WALL', allowedAnchors: ['WALL'], depth: 0.1, height: 2.4, width: 1.9, categorySlug: 'perde' });
    const run = (rotationY: number) => planMatchApply(ctx(scanRoom([obj('k', 'textiles.curtain', 3.4, 0.075, { anchor: 'WALL', width: 0.9, depth: 0.15, height: 2.4, rotationY })]), { products: productMap(wall) }), [{ entry: entry('k', { place: { x: 3.4, z: 0.075, width: 1.9, members: ['k'] } }), productId: 'p1' }]).scene.items[0]!;
    const straight = run(0);
    const crooked = run(Math.PI / 2); // 90 degrees wrong: the back point used to land 7.5 cm sideways
    expect(crooked.position.x).toBeCloseTo(straight.position.x, 9);
    expect(straight.position.x).toBeCloseTo(3.4, 9);
    expect(crooked.wallIndex).toBe(0);
  });
});
