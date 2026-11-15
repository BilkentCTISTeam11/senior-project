import { describe, expect, it } from 'vitest';
import { emptyScene, SceneDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { createLevelIndex } from '@keyif/scene-engine';
import { buildMatchedItem, MATCH_SLIDE_BUDGET, observedLevel } from './matchPlacement';
import { autoPicks, AUTO_APPLY_TIERS, buildRows, choosePicks, isFreshDesign, openRows, planMatchApply, planMatchRevert, rowPicks, type MatchApplyContext } from './matchPlan';
import { entry, obj, product, productMap, proposalOf, scanRoom, scene } from './matchTestKit';

const noBlock = () => false;
let n = 0;
const ctx = (room: RoomDocument, over: Partial<MatchApplyContext> = {}): MatchApplyContext => ({
  room, scene: scene(), products: productMap(product('p1'), product('p2')), newId: () => `i${++n}`, blocksNew: noBlock, ...over,
});
const withoutItems = (s: ReturnType<typeof scene>, ids: ReadonlySet<string>) => ({
  ...s,
  items: s.items.filter((i) => !ids.has(i.id)),
  capturedEdits: s.capturedEdits?.filter((e) => !(e.replacedByItemId && ids.has(e.replacedByItemId))),
});

describe('M9-4 P1c buildMatchedItem: the floor height comes from resolveFloorPlacement', () => {
  const sofa = obj('o1', 'seating.sofa', 1, 1);
  const podium = { id: 'P', x: 3, z: 0, width: 3, depth: 4, elevation: 0.15 };
  const p = product('p1');

  it('a flat room: y 0, origin MATCH, the scanned centre and yaw', () => {
    const r = buildMatchedItem(scanRoom([sofa]), scene(), p, sofa);
    expect(r).toMatchObject({ ok: true, item: { productId: 'p1', origin: 'MATCH', anchor: 'FLOOR', position: { x: 1, y: 0, z: 1 }, rotationY: 0 } });
  });

  it('an object observed on the podium (base 0.15) stands on it; the same footprint observed at 0 on the floor is refused', () => {
    const room = scanRoom([], { raisedAreas: [podium] });
    const onPodium = buildMatchedItem(room, scene(), p, obj('a', 'seating.sofa', 4.5, 2, { position: { x: 4.5, y: 0.15, z: 2 } }));
    expect(onPodium).toMatchObject({ ok: true, item: { position: { x: 4.5, y: 0.15, z: 2 } } });
    const mismatch = buildMatchedItem(room, scene(), p, obj('b', 'seating.sofa', 4.5, 2, { position: { x: 4.5, y: 0, z: 2 } }));
    expect(mismatch).toEqual({ ok: false, reason: 'LEVEL_MISMATCH' });
    // On the floor (observed 0) and fully off the podium it is fine.
    expect(buildMatchedItem(room, scene(), p, obj('c', 'seating.sofa', 1, 2))).toMatchObject({ ok: true, item: { position: { y: 0 } } });
  });

  it('scan noise: a 1 cm overhang across the step edge slides onto the observed level; a hopeless straddle is blocked', () => {
    const room = scanRoom([], { raisedAreas: [podium] });
    // Footprint 0.8 wide centred at x = 3.39: its left edge sits 1 cm over the riser at x = 3.
    const slid = buildMatchedItem(room, scene(), p, obj('a', 'seating.sofa', 3.39, 2, { position: { x: 3.39, y: 0.15, z: 2 } }));
    expect(slid.ok).toBe(true);
    if (slid.ok) {
      expect(slid.item.position.y).toBe(0.15);
      expect(Math.abs(slid.item.position.x - 3.39)).toBeLessThanOrEqual(MATCH_SLIDE_BUDGET + 1e-9);
    }
    const straddle = buildMatchedItem(room, scene(), p, obj('b', 'seating.sofa', 3.0, 2, { position: { x: 3, y: 0.15, z: 2 } }));
    expect(straddle).toMatchObject({ ok: false });
  });

  it('observedLevel names the floor or the level within the hint band, else nothing', () => {
    const index = createLevelIndex({ raisedAreas: [podium] });
    expect(observedLevel(index, 0.02)).toEqual({ levelId: null });
    expect(observedLevel(index, 0.14)).toEqual({ levelId: 'P' });
    expect(observedLevel(index, 0.4)).toBeUndefined();
  });

  it('a wall item goes through buildPlacedItem with origin MATCH', () => {
    const art = obj('w', 'decor.wall_art', 3, 0.05, { anchor: 'WALL', position: { x: 3, y: 1.4, z: 0.05 } });
    const r = buildMatchedItem(scanRoom([art]), scene(), product('p1', { anchorType: 'WALL', allowedAnchors: ['WALL'], depth: 0.05, height: 0.6 }), art);
    expect(r).toMatchObject({ ok: true, item: { origin: 'MATCH', anchor: 'WALL' } });
  });
});

describe('M9-4 P1c planMatchApply', () => {
  const chairs = [obj('c1', 'seating.chair', 1, 1), obj('c2', 'seating.chair', 2, 1), obj('c3', 'seating.chair', 3, 1)];
  const room = scanRoom([...chairs, obj('t', 'tables.dining_table', 4, 3)]);
  const group = chairs.map((c) => entry(c.id, { groupId: 'g1' }));

  it('places one MATCH item per member of a group in one scene, linked to the scans; no AUTO tier means no automatic picks', () => {
    const plan = planMatchApply(ctx(room), rowPicks(buildRows(proposalOf(group), room, scene())[0]!, 'p1'));
    expect(plan.placed).toHaveLength(3);
    expect(plan.skipped).toEqual([]);
    expect(plan.scene.items.every((i) => i.origin === 'MATCH' && i.productId === 'p1')).toBe(true);
    expect(plan.scene.capturedEdits?.map((e) => e.capturedId).sort()).toEqual(['c1', 'c2', 'c3']);
    expect(AUTO_APPLY_TIERS).toEqual(['AUTO']);
    expect(autoPicks(proposalOf(group))).toEqual([]);
    expect(autoPicks(proposalOf([entry('c1', { tier: 'AUTO' })]))).toHaveLength(1);
    // Owner 2026-11-14: "Yaklaşık" never auto-applies, whatever its tier.
    expect(autoPicks(proposalOf([entry('c1', { tier: 'AUTO', approximate: true })]))).toEqual([]);
  });

  it('skips instead of aborting: a refused pick keeps its box and the others are placed', () => {
    const picks = [
      { entry: entry('c1'), productId: 'p1' },
      { entry: entry('c2'), productId: 'unknown' },
      { entry: entry('c3'), productId: 'p1' },
    ];
    const plan = planMatchApply(ctx(room, { blocksNew: (_b, after) => after.items.length === 2 }), picks);
    expect(plan.placed.map((p) => p.capturedId)).toEqual(['c1']);
    expect(plan.skipped).toEqual([{ capturedId: 'c2', reason: 'noProduct' }, { capturedId: 'c3', reason: 'blocked' }]);
  });

  it('does not use the plan quota; the per-design cap of 64 MATCH items stops it; the anchor the product allows is respected', () => {
    const picks = rowPicks(buildRows(proposalOf(group), room, scene())[0]!, 'p1');
    expect(planMatchApply(ctx(room), picks).placed).toHaveLength(3);
    const manyMatch = Array.from({ length: 64 }, (_, i) => ({ id: `m${i}`, productId: 'p1', variantId: null, assetVersion: 1, position: { x: 5, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'MATCH' as const }));
    expect(planMatchApply(ctx(room, { scene: scene({ items: manyMatch }) }), picks).skipped.map((s) => s.reason)).toEqual(['limit', 'limit', 'limit']);
    const wallOnly = productMap(product('p1', { anchorType: 'WALL', allowedAnchors: ['WALL'] }));
    expect(planMatchApply(ctx(room, { products: wallOnly }), picks).skipped.map((s) => s.reason)).toEqual(['anchor', 'anchor', 'anchor']);
  });

  it('never touches an object the user edited or replaced, unless a row tap allows it', () => {
    const edited = scene({ capturedEdits: [{ capturedId: 'c1', move: { dx: 0.3, dz: 0, dRotationY: 0 } }] });
    const pick = [{ entry: entry('c1'), productId: 'p1' }];
    expect(planMatchApply(ctx(room, { scene: edited }), pick).skipped).toEqual([{ capturedId: 'c1', reason: 'edited' }]);
    expect(planMatchApply(ctx(room, { scene: edited, allowEdited: true }), pick).placed).toHaveLength(1);
    const item: PlacedItem = { id: 'x', productId: 'p2', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
    const replaced = scene({ items: [item], capturedEdits: [{ capturedId: 'c1', replacedByItemId: 'x' }] });
    expect(planMatchApply(ctx(room, { scene: replaced, allowEdited: true }), pick).skipped).toEqual([{ capturedId: 'c1', reason: 'replaced' }]);
  });

  it('a floor-level refusal skips that object with the reason, the others still go', () => {
    const podiumRoom = scanRoom([obj('a', 'seating.chair', 4.5, 2), obj('b', 'seating.chair', 1, 1)], { raisedAreas: [{ id: 'P', x: 3, z: 0, width: 3, depth: 4, elevation: 0.15 }] });
    const plan = planMatchApply(ctx(podiumRoom), [{ entry: entry('a'), productId: 'p1' }, { entry: entry('b'), productId: 'p1' }]);
    expect(plan.skipped).toEqual([{ capturedId: 'a', reason: 'LEVEL_MISMATCH' }]);
    expect(plan.placed.map((p) => p.capturedId)).toEqual(['b']);
  });

  it('a merged curtain run: the leader is placed at the run centre, the other boxes are hidden (one replacing item per scan only)', () => {
    const curtains = [obj('k1', 'decor.curtain', 1, 0.05, { anchor: 'WALL' }), obj('k2', 'decor.curtain', 2, 0.05, { anchor: 'WALL' })];
    const curtainRoom = scanRoom(curtains);
    const leader = entry('k1', { groupId: 'g', place: { x: 1.5, z: 0.05, width: 2, members: ['k1', 'k2'] } });
    const follower = entry('k2', { groupId: 'g', mergedInto: 'k1' });
    const wall = product('p1', { anchorType: 'WALL', allowedAnchors: ['WALL'], depth: 0.05, height: 2, width: 2 });
    const rows = buildRows(proposalOf([leader, follower]), curtainRoom, scene());
    expect(rows).toHaveLength(1);
    const plan = planMatchApply(ctx(curtainRoom, { products: productMap(wall) }), rowPicks(rows[0]!, 'p1'));
    expect(plan.placed).toHaveLength(1);
    expect(plan.scene.items).toHaveLength(1);
    const edits = plan.scene.capturedEdits!;
    expect(edits.find((e) => e.capturedId === 'k1')).toMatchObject({ replacedByItemId: plan.placed[0]!.itemId });
    expect(edits.find((e) => e.capturedId === 'k2')).toEqual({ capturedId: 'k2', hidden: true });
    // The server parses exactly this scene on save: one replacing item per scan, a hidden member (the old shape, a shared replacedByItemId, is refused).
    expect(SceneDocumentSchema.safeParse(plan.scene).success).toBe(true);
    const duplicate = { ...plan.scene, capturedEdits: plan.scene.capturedEdits!.map((e) => (e.capturedId === 'k2' ? { capturedId: 'k2', replacedByItemId: plan.placed[0]!.itemId } : e)) };
    expect(SceneDocumentSchema.safeParse(duplicate).success).toBe(false);
    // Reverting the leader brings both boxes back.
    const back = planMatchRevert({ scene: plan.scene, proposal: proposalOf([leader, follower]), decisions: undefined, remove: withoutItems }, undefined);
    expect(back.removed).toHaveLength(1);
    expect(back.scene.capturedEdits ?? []).toEqual([]);
  });
});

describe('M9-4 P1c rows, freshness and revert', () => {
  const room = scanRoom([obj('a', 'seating.sofa', 1, 1), obj('b', 'seating.chair', 2, 1), obj('c', 'seating.chair', 3, 1), obj('hood', 'appliances.range_hood', 5, 1)]);
  const proposal = proposalOf([
    entry('a'),
    entry('b', { groupId: 'g', approximate: true }),
    entry('c', { groupId: 'g', approximate: true }),
    entry('hood', { kind: 'question', tier: 'KEEP', candidates: [], conflict: { rule: 'R1', decision: 'question', chosen: null, default: null, alternatives: ['appliances.range_hood', 'climate.air_conditioner', 'none'], members: ['hood'] }, question: { key: 'which-one', options: ['appliances.range_hood', 'climate.air_conditioner', 'none'] } }),
    entry('gone', {}),
  ]);

  it('one row per group, questions first, entries of objects that left the room dropped; open rows are choices and questions', () => {
    const rows = buildRows(proposal, room, scene());
    expect(rows.map((r) => [r.kind, r.entries.length])).toEqual([['question', 1], ['choose', 1], ['choose', 2]]);
    expect(openRows(rows)).toHaveLength(3);
    expect(choosePicks(rows).map((p) => p.entry.capturedId)).toEqual(['a', 'b', 'c']);
  });

  it('a design is fresh with only default spots, no replaced scan and no review state', () => {
    const spot: PlacedItem = { id: 's1', productId: 'spot', variantId: null, assetVersion: 1, position: { x: 1, y: 2.6, z: 1 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL' };
    const lit = scene({ items: [spot], lighting: { ...emptyScene('room').lighting, defaultSpotIds: ['s1'] } });
    expect(isFreshDesign(lit)).toBe(true);
    expect(isFreshDesign(scene({ items: [spot] }))).toBe(false);
    expect(isFreshDesign(lit, { entries: { a: { state: 'kept', at: 't' } } })).toBe(false);
    expect(isFreshDesign(lit, { applied: { runId: 'r', applyId: 'a', at: 't', designVersion: 1 }, entries: {} })).toBe(false);
  });

  it('revert removes every matcher item the user tapped too, keeps items that carry guests; a row revert removes exactly its items', () => {
    const mk = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({ id, productId: 'p1', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MATCH', ...extra });
    const s = scene({
      items: [mk('i1'), mk('i2'), mk('i3'), mk('cushion', { anchor: 'SURFACE', parentItemId: 'i3', origin: 'MANUAL' })],
      capturedEdits: [{ capturedId: 'a', replacedByItemId: 'i1' }, { capturedId: 'b', replacedByItemId: 'i2' }, { capturedId: 'c', replacedByItemId: 'i3' }],
    });
    const decisions = { entries: { a: { state: 'accepted' as const, at: 't' } } };
    const all = planMatchRevert({ scene: s, proposal, decisions, remove: withoutItems });
    expect(all.removed).toEqual(['i1', 'i2']);
    expect(all.capturedIds).toEqual(['a', 'b']);
    expect(all.chosen).toBe(1); // the accepted one is named in the confirmation
    expect(all.keptGuests).toBe(1);
    expect(planMatchRevert({ scene: s, proposal, decisions, remove: withoutItems }, ['i1']).removed).toEqual(['i1']);
  });

  it('surface guests (MATCH, owner 2026-11-15) are never removed by "Tümünü geri al" nor by a row revert; their MATCH host stays while it carries them', () => {
    const mk = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({ id, productId: 'p1', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MATCH', ...extra });
    const s = scene({
      items: [mk('i1'), mk('i2'), mk('cup', { anchor: 'SURFACE', parentItemId: 'i2' }), mk('lamp', { anchor: 'SURFACE', parentItemId: 'i1' })],
      // `lamp` replaces a scanned object itself (a replacement on a table), so it is no guest: the bulk revert removes it.
      capturedEdits: [{ capturedId: 'a', replacedByItemId: 'i1' }, { capturedId: 'b', replacedByItemId: 'i2' }, { capturedId: 'c', replacedByItemId: 'lamp' }],
    });
    const all = planMatchRevert({ scene: s, proposal, decisions: undefined, remove: withoutItems });
    // i1 carries the lamp and i2 carries the cup: both hosts stay; the lamp is a replacement of its own (removed), the cup is a guest (kept).
    expect(all.removed).toEqual(['lamp']);
    expect(all.keptGuests).toBe(2);
    expect(all.keptSurface).toBe(1);
    // A row's "Kutuya dön" never names a guest; one that does is skipped, and its host that carries it is refused.
    const row = planMatchRevert({ scene: s, proposal, decisions: undefined, remove: withoutItems }, ['i2', 'cup']);
    expect(row.removed).toEqual([]);
    expect(row.keptGuests).toBe(1);
  });
});

describe('M9-4 P1c: an ordinary swap or a refusal makes a matcher item the user\'s own placement', () => {
  it('demoteMatchItems turns only the listed MATCH items into MANUAL in one commit', async () => {
    const { useEditorStore } = await import('../editor.store');
    const mk = (id: string, origin: 'MATCH' | 'MANUAL'): PlacedItem => ({ id, productId: 'p1', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin });
    const room = scanRoom([]);
    useEditorStore.getState().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene: scene({ items: [mk('a', 'MATCH'), mk('b', 'MATCH'), mk('c', 'MANUAL')] }), products: [product('p1'), product('p2')] });
    const past = useEditorStore.getState().past.length;
    useEditorStore.getState().demoteMatchItems(['a', 'c']);
    expect(useEditorStore.getState().scene!.items.map((i) => i.origin)).toEqual(['MANUAL', 'MATCH', 'MANUAL']);
    expect(useEditorStore.getState().past.length).toBe(past + 1);
    expect(useEditorStore.getState().placementNotice).toBe('editor.match.demoted'); // told, not silent
    // The ordinary replace (a product outside the matcher's candidates) is the user's own placement now.
    expect(useEditorStore.getState().replaceItem('b', product('p2')).ok).toBe(true);
    expect(useEditorStore.getState().scene!.items.find((i) => i.id === 'b')).toMatchObject({ productId: 'p2', origin: 'MANUAL' });
  });

  it('the 422 demotion is id-generic: a MATCH surface guest is demoted with the others, and an ordinary swap of a guest makes it MANUAL', async () => {
    const { useEditorStore } = await import('../editor.store');
    const mk = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({ id, productId: 'p1', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MATCH', ...extra });
    const surface = { anchorType: 'SURFACE' as const, allowedAnchors: ['SURFACE' as const, 'FLOOR' as const], width: 0.1, depth: 0.1, height: 0.1 };
    const table = product('table', { carriesItems: true });
    const cup = product('cup', surface);
    const mug = product('mug', surface);
    const guest = (id: string) => mk(id, { productId: 'cup', anchor: 'SURFACE', parentItemId: 'host', position: { x: id === 'g1' ? 0.9 : 1.1, y: 0.75, z: 1 } });
    useEditorStore.getState().load({
      designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([]),
      scene: scene({ items: [mk('host', { productId: 'table' }), guest('g1'), guest('g2')], capturedEdits: [{ capturedId: 'a', replacedByItemId: 'host' }] }),
      products: [table, cup, mug],
    });
    useEditorStore.getState().demoteMatchItems(['g1']);
    expect(useEditorStore.getState().scene!.items.map((i) => [i.id, i.origin])).toEqual([['host', 'MATCH'], ['g1', 'MANUAL'], ['g2', 'MATCH']]);
    expect(useEditorStore.getState().placementNotice).toBe('editor.match.demoted');
    expect(useEditorStore.getState().replaceItem('g2', mug).ok).toBe(true);
    expect(useEditorStore.getState().scene!.items.find((i) => i.id === 'g2')).toMatchObject({ productId: 'mug', origin: 'MANUAL' });
  });
});
