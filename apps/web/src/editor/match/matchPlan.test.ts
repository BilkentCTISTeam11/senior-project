import { describe, expect, it } from 'vitest';
import { emptyScene, SceneDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { createLevelIndex } from '@keyif/scene-engine';
import { buildMatchedItem, MATCH_SLIDE_BUDGET, observedLevel } from './matchPlacement';
import { applyFrontVeto, autoPicks, AUTO_APPLY_TIERS, buildRows, choosePicks, isFreshDesign, keepTurns, openRows, planMatchApply, planMatchRevert, rowPicks, type MatchApplyContext } from './matchPlan';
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
    expect(edits.find((e) => e.capturedId === 'k2')).toEqual({ capturedId: 'k2', hidden: true, hiddenByItemId: plan.placed[0]!.itemId }); // marked with the item that hid it (review H1)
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

describe('M9-7a front direction in the apply', () => {
  const swappedDelta = { w: 0, d: 0, h: 0 };
  const cand = (productId: string, sizeDeltaCm = swappedDelta) => ({ productId, score: 0.7, sizeDeltaCm, fits: true });
  const coffeeBox = obj('t', 'tables.coffee', 3, 2, { width: 1.2, depth: 0.6, height: 0.45, source: 'ROOMPLAN' });
  const coffee = product('coffee', { categorySlug: 'sehpa', width: 0.6, depth: 1.2, height: 0.45 });
  const fridgeBox = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.7, height: 1.8, source: 'ROOMPLAN' });
  const fridge = product('fridge', { categorySlug: 'buzdolabi', width: 0.7, depth: 0.6, height: 1.8 });
  const pick = (box: ReturnType<typeof obj>, productId: string, patch: Partial<ReturnType<typeof entry>> = {}) => ({ entry: entry(box.id, { candidates: [cand(productId)], ...patch }), productId });

  it('buildMatchedItem: options.rotationY feeds the clamp, the level resolution and the item (a turned footprint stays on its podium)', () => {
    const podium = { id: 'P', x: 3, z: 0, width: 3, depth: 4, elevation: 0.15 };
    const room = scanRoom([], { raisedAreas: [podium] });
    const long = product('long', { width: 1.6, depth: 0.4, height: 0.45 });
    const seen = obj('a', 'tables.coffee', 3.6, 2, { position: { x: 3.6, y: 0.15, z: 2 } });
    // Unturned, the 1.6 m long footprint crosses the riser at x = 3; turned 90 it stands on the podium.
    expect(buildMatchedItem(room, scene(), long, seen)).toMatchObject({ ok: false });
    const turned = buildMatchedItem(room, scene(), long, seen, { rotationY: Math.PI / 2 });
    expect(turned).toMatchObject({ ok: true, item: { position: { y: 0.15 }, rotationY: Math.PI / 2 } });
  });

  it('a coffee table the matcher scored sideways is placed turned 90 and its footprint matches the box', () => {
    const room = scanRoom([coffeeBox]);
    const plan = planMatchApply(ctx(room, { products: productMap(coffee) }), [pick(coffeeBox, 'coffee')]);
    expect(plan.placed).toHaveLength(1);
    const item = plan.scene.items[0]!;
    expect(item.rotationY).toBeCloseTo(Math.PI / 2, 9);
    // The product's 0.6 m width lies along z and its 1.2 m depth along x: the box's 1.2 x 0.6 footprint.
    expect(Math.abs(Math.sin(item.rotationY)) * 1.2 + Math.abs(Math.cos(item.rotationY)) * 0.6).toBeCloseTo(1.2, 9);
  });

  it('a swapped fridge keeps the scan yaw (the front decides), and a direct candidate is not turned', () => {
    const room = scanRoom([fridgeBox, coffeeBox]);
    const plan = planMatchApply(ctx(room, { products: productMap(fridge, coffee) }), [pick(fridgeBox, 'fridge'), pick(coffeeBox, 'coffee', { candidates: [cand('coffee', { w: -60, d: 60, h: 0 })] })]);
    expect(plan.placed).toHaveLength(2);
    expect(plan.scene.items.find((i) => i.productId === 'fridge')!.rotationY).toBe(0);
    // Box 1.2 x 0.6 + (-60, +60) cm = 0.6 x 1.2 = the product as built: the matcher scored it direct.
    expect(plan.scene.items.find((i) => i.productId === 'coffee')!.rotationY).toBe(0);
  });

  it('a user turn of a fronted scan is kept as the box yaw (USER_POSE); a user turn of a front-less scan still swaps', () => {
    const sofa = obj('s', 'seating.sofa', 3, 2, { source: 'ROOMPLAN', width: 2, depth: 0.9 });
    const sofaP = product('sofa', { categorySlug: 'kanepe', width: 2, depth: 0.9 });
    const edits = [{ capturedId: 's', move: { dx: 0, dz: 0, dRotationY: 0.4 } }, { capturedId: 't', move: { dx: 0, dz: 0, dRotationY: 0.2 } }];
    const room = scanRoom([sofa, coffeeBox]);
    const plan = planMatchApply(ctx(room, { scene: scene({ capturedEdits: edits }), allowEdited: true, products: productMap(sofaP, coffee) }), [pick(sofa, 'sofa', { candidates: [cand('sofa', { w: 0, d: 0, h: 0 })] }), pick(coffeeBox, 'coffee')]);
    expect(plan.placed).toHaveLength(2);
    expect(plan.scene.items.find((i) => i.productId === 'sofa')!.rotationY).toBeCloseTo(0.4, 9);
    expect(plan.scene.items.find((i) => i.productId === 'coffee')!.rotationY).toBeCloseTo(0.2 + Math.PI / 2, 9);
  });

  it('manual replace (replaceCaptured) resolves the front geometrically: a sideways front-less pick is turned 90, a fronted one keeps the scan yaw', async () => {
    const { useEditorStore } = await import('../editor.store');
    const load = (boxes: ReturnType<typeof obj>[], products: ReturnType<typeof product>[]) =>
      useEditorStore.getState().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom(boxes), scene: scene(), products });
    load([coffeeBox], [coffee]);
    const id = useEditorStore.getState().replaceCaptured('t', coffee);
    expect(id).not.toBeNull();
    expect(useEditorStore.getState().scene!.items.find((i) => i.id === id)!.rotationY).toBeCloseTo(Math.PI / 2, 9);
    load([fridgeBox], [fridge]);
    const fridgeId = useEditorStore.getState().replaceCaptured('f', fridge);
    expect(useEditorStore.getState().scene!.items.find((i) => i.id === fridgeId)!.rotationY).toBe(0);
  });

  // Review C6 (decision taken: a manual catalogue replace applies R1/R3 whatever the match flag says): the R3 flip is announced, never silent.
  it('C6: a manual replace of a scan that faces a wall is turned 180 and says so (the notice is the existing placement notice); no notice when nothing was flipped', async () => {
    const { useEditorStore } = await import('../editor.store');
    const sofaBox = obj('s', 'seating.sofa', 3, 0.45, { source: 'ROOMPLAN', width: 2, depth: 0.9, height: 0.85, rotationY: Math.PI }); // the front is on the wall z = 0
    const sofaP = product('sofaX', { categorySlug: 'kanepe', width: 2, depth: 0.9, height: 0.85 });
    const load = (boxes: ReturnType<typeof obj>[], products: ReturnType<typeof product>[]) =>
      useEditorStore.getState().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom(boxes), scene: scene(), products });
    load([sofaBox], [sofaP]);
    useEditorStore.setState({ placementNotice: null });
    const seq = useEditorStore.getState().placementNoticeSeq;
    const id = useEditorStore.getState().replaceCaptured('s', sofaP);
    expect(Math.abs(useEditorStore.getState().scene!.items.find((i) => i.id === id)!.rotationY)).toBeLessThan(1e-9); // turned to face the room
    expect(useEditorStore.getState().placementNotice).toBe('editor.match.frontFlipped');
    expect(useEditorStore.getState().placementNoticeSeq).toBe(seq + 1);
    load([fridgeBox], [fridge]);
    useEditorStore.setState({ placementNotice: null });
    useEditorStore.getState().replaceCaptured('f', fridge);
    expect(useEditorStore.getState().placementNotice).toBeNull();
  });
  it('C6: a manual replace of a DETECTOR box infers its axis mask: a default depth never turns the item 180 (and so never announces it)', async () => {
    const { useEditorStore } = await import('../editor.store');
    const detSofa = obj('s', 'seating.sofa', 3, 0.45, { width: 2, depth: 0.9, height: 0.85, rotationY: Math.PI }); // DETECTOR
    const sofaP = product('sofaY', { categorySlug: 'kanepe', width: 2, depth: 0.9, height: 0.85 });
    useEditorStore.getState().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([detSofa]), scene: scene(), products: [sofaP] });
    useEditorStore.setState({ placementNotice: null });
    const id = useEditorStore.getState().replaceCaptured('s', sofaP);
    expect(Math.abs(Math.abs(useEditorStore.getState().scene!.items.find((i) => i.id === id)!.rotationY) - Math.PI)).toBeLessThan(1e-9);
    expect(useEditorStore.getState().placementNotice).toBeNull();
    // A box the user corrected has its own depth: no mask, the flip applies.
    const corrected = obj('s', 'seating.sofa', 3, 0.45, { width: 2, depth: 0.9, height: 0.85, rotationY: Math.PI, userCorrected: true });
    useEditorStore.getState().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([corrected]), scene: scene(), products: [sofaP] });
    const id2 = useEditorStore.getState().replaceCaptured('s', sofaP);
    expect(Math.abs(useEditorStore.getState().scene!.items.find((i) => i.id === id2)!.rotationY)).toBeLessThan(1e-9);
  });

  describe('keepTurns: a product swap in a row keeps the user\'s flip', () => {
    const chair = obj('c', 'seating.chair', 2, 2, { source: 'ROOMPLAN', width: 0.5, depth: 0.5, height: 0.9 });
    const chairP = product('chairA', { categorySlug: 'sandalye', width: 0.5, depth: 0.5, height: 0.9 });
    const chairQ = product('chairB', { categorySlug: 'sandalye', width: 0.5, depth: 0.5, height: 0.9 });
    const old = (rotationY: number): PlacedItem => ({ id: 'i1', productId: 'chairA', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY, anchor: 'FLOOR', origin: 'MATCH' });
    const sceneWith = (rotationY: number) => scene({ items: [old(rotationY)], capturedEdits: [{ capturedId: 'c', replacedByItemId: 'i1' }] });
    const picks = [pick(chair, 'chairB', { candidates: [cand('chairA'), cand('chairB')] })];

    it('the flip by pi is the residual, and the new item carries it', () => {
      const room = scanRoom([chair]);
      const base = { room, products: productMap(chairP, chairQ) };
      const turns = keepTurns({ ...base, scene: sceneWith(Math.PI) }, picks, ['i1']);
      expect([...turns.keys()]).toEqual(['c']);
      expect(Math.abs(turns.get('c')!)).toBeCloseTo(Math.PI, 9);
      const next = planMatchApply(ctx(room, { scene: { ...sceneWith(Math.PI), items: [], capturedEdits: [] }, products: productMap(chairP, chairQ), allowEdited: true, keepTurn: turns }), picks);
      expect(Math.abs(Math.abs(next.scene.items[0]!.rotationY) - Math.PI)).toBeLessThan(1e-9);
    });
    it('an item still at the box yaw (placed before M9-7a), an unloaded old product and an unrelated item give no turn', () => {
      const room = scanRoom([chair]);
      expect(keepTurns({ room, scene: sceneWith(0), products: productMap(chairP, chairQ) }, picks, ['i1']).size).toBe(0);
      expect(keepTurns({ room, scene: sceneWith(Math.PI), products: productMap(chairQ) }, picks, ['i1']).size).toBe(0);
      expect(keepTurns({ room, scene: sceneWith(Math.PI), products: productMap(chairP, chairQ) }, picks, []).size).toBe(0);
      expect(keepTurns({ room, scene: sceneWith(Math.PI), products: productMap(chairP, chairQ) }, picks, ['other']).size).toBe(0);
    });
    // Review C1 (MEDIUM): "at the box yaw" alone cannot tell a pre-M9-7a item from a user's deliberate flip-back. Where the resolver itself had turned the product by 180
    // (R3: the scan faces a wall), being at the box yaw means the user turned it back, and that survives the swap; for a 90 degree footprint turn it stays legacy.
    it('C1: an R3-flipped item the user turned back to the box yaw keeps that choice when the product is swapped (it is not flipped again)', () => {
      const sofa = obj('s', 'seating.sofa', 3, 0.45, { source: 'ROOMPLAN', width: 2, depth: 0.9, height: 0.85, rotationY: Math.PI }); // the front is on the wall z = 0
      const sofaA = product('sofaA', { categorySlug: 'kanepe', width: 2, depth: 0.9, height: 0.85 });
      const sofaB = product('sofaB', { categorySlug: 'kanepe', width: 2, depth: 0.9, height: 0.85 });
      const room = scanRoom([sofa]);
      const sofaPicks = [pick(sofa, 'sofaB', { candidates: [cand('sofaA'), cand('sofaB')] })];
      const item = (rotationY: number): PlacedItem => ({ ...old(rotationY), productId: 'sofaA', position: { x: 3, y: 0, z: 0.45 } });
      const sceneOf2 = (rotationY: number) => scene({ items: [item(rotationY)], capturedEdits: [{ capturedId: 's', replacedByItemId: 'i1' }] });
      const products = productMap(sofaA, sofaB);
      // As placed by the resolver (R3 turned it to the room): nothing to keep, the new product is flipped the same way.
      expect(keepTurns({ room, scene: sceneOf2(0), products }, sofaPicks, ['i1']).size).toBe(0);
      // The user turned it back to the scan's yaw (pi): that residual survives.
      const turns = keepTurns({ room, scene: sceneOf2(Math.PI), products }, sofaPicks, ['i1']);
      expect(Math.abs(turns.get('s')!)).toBeCloseTo(Math.PI, 9);
      const next = planMatchApply(ctx(room, { scene: { ...sceneOf2(Math.PI), items: [], capturedEdits: [] }, products, allowEdited: true, keepTurn: turns }), sofaPicks);
      expect(Math.abs(Math.abs(next.scene.items[0]!.rotationY) - Math.PI)).toBeLessThan(1e-9); // back at the box yaw, not at 0 again
      // Without the carry-over the same pick WOULD flip it again (what the user saw wrongly before this fix).
      const again = planMatchApply(ctx(room, { scene: { ...sceneOf2(Math.PI), items: [], capturedEdits: [] }, products, allowEdited: true }), sofaPicks);
      expect(Math.abs(again.scene.items[0]!.rotationY)).toBeLessThan(1e-9);
    });
    // Review L3: the user's intent is their absolute facing, so it survives a swap to a product for which R3 does not fire (a chair has no "seating" kind).
    it('L3: a sofa the user turned back to the wall keeps facing the wall when swapped to a chair (R3 does not fire for it), and is not flipped by a second R3', () => {
      const sofa = obj('s', 'seating.sofa', 3, 0.45, { source: 'ROOMPLAN', width: 2, depth: 0.9, height: 0.85, rotationY: Math.PI });
      const sofaA = product('sofaA', { categorySlug: 'kanepe', width: 2, depth: 0.9, height: 0.85 });
      const chairB = product('chairB', { categorySlug: 'sandalye', width: 0.5, depth: 0.5, height: 0.9 });
      const room = scanRoom([sofa]);
      const picks2 = [pick(sofa, 'chairB', { candidates: [cand('sofaA'), cand('chairB')] })];
      const sceneAt = (rotationY: number) => scene({ items: [{ ...old(rotationY), productId: 'sofaA', position: { x: 3, y: 0, z: 0.45 } }], capturedEdits: [{ capturedId: 's', replacedByItemId: 'i1' }] });
      const products = productMap(sofaA, chairB);
      const turns = keepTurns({ room, scene: sceneAt(Math.PI), products }, picks2, ['i1']);
      const next = planMatchApply(ctx(room, { scene: { ...sceneAt(Math.PI), items: [], capturedEdits: [] }, products, allowEdited: true, keepTurn: turns }), picks2);
      expect(Math.abs(Math.abs(next.scene.items[0]!.rotationY) - Math.PI)).toBeLessThan(1e-9); // still facing the wall, as on screen
      // An untouched R3-flipped item (at the resolver's yaw 0) is not frozen: the chair is resolved on its own.
      expect(keepTurns({ room, scene: sceneAt(0), products }, picks2, ['i1']).size).toBe(0);
    });
    it('C1: a legacy item at the box yaw that the resolver would NOT have flipped, and a front-less one the resolver turned 90, stay legacy', () => {
      const fridgeOld = obj('f', 'appliances.refrigerator', 3, 0.35, { source: 'ROOMPLAN', width: 0.6, depth: 0.7, height: 1.8 }); // back on the wall: R2, turn 0
      const fA = product('fA', { categorySlug: 'buzdolabi', width: 0.6, depth: 0.7, height: 1.8 });
      const fB = product('fB', { categorySlug: 'buzdolabi', width: 0.6, depth: 0.7, height: 1.8 });
      const s = scene({ items: [{ ...old(0), productId: 'fA', position: { x: 3, y: 0, z: 0.35 } }], capturedEdits: [{ capturedId: 'f', replacedByItemId: 'i1' }] });
      expect(keepTurns({ room: scanRoom([fridgeOld]), scene: s, products: productMap(fA, fB) }, [pick(fridgeOld, 'fB', { candidates: [cand('fA'), cand('fB')] })], ['i1']).size).toBe(0);
      // The existing front-less legacy case (a 90 degree R1 turn) is pinned by the next test.
    });
    it('a legacy front-less item at the box yaw is not turned back by the swap bookkeeping', () => {
      const room = scanRoom([coffeeBox]);
      const legacy: PlacedItem = { ...old(0), productId: 'coffee', position: { x: 3, y: 0, z: 2 } };
      const s = scene({ items: [legacy], capturedEdits: [{ capturedId: 't', replacedByItemId: 'i1' }] });
      expect(keepTurns({ room, scene: s, products: productMap(coffee) }, [pick(coffeeBox, 'coffee')], ['i1']).size).toBe(0);
    });
  });

  describe('applyFrontVeto (R7)', () => {
    const auto = (patch: Partial<ReturnType<typeof entry>> = {}) => ({ tier: 'AUTO' as const, autoBasis: 'size' as const, ...patch });
    const room = (boxes: ReturnType<typeof obj>[]) => scanRoom(boxes);
    const products = productMap(fridge, coffee);

    it('T19: an AUTO fridge that fits only sideways is dropped; a front-less one is kept', () => {
      const picks = [pick(fridgeBox, 'fridge', auto()), pick(coffeeBox, 'coffee', auto())];
      const kept = applyFrontVeto(picks, { room: room([fridgeBox, coffeeBox]), scene: scene(), products });
      expect(kept.map((p) => p.entry.capturedId)).toEqual(['t']);
    });
    it('T21: a near-square swap that passes the exact bar direct is kept', () => {
      const box = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.62, height: 1.8, source: 'ROOMPLAN' });
      const p = product('fr2', { categorySlug: 'buzdolabi', width: 0.62, depth: 0.6, height: 1.8 });
      expect(applyFrontVeto([pick(box, 'fr2', auto())], { room: room([box]), scene: scene(), products: productMap(p) })).toHaveLength(1);
    });
    it('T22: autoLoose uses the fits bar', () => {
      const p = product('fr3', { categorySlug: 'buzdolabi', width: 0.66, depth: 0.6, height: 1.8 });
      const box = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.66, height: 1.8, source: 'ROOMPLAN' });
      expect(applyFrontVeto([pick(box, 'fr3', auto({ autoLoose: true }))], { room: room([box]), scene: scene(), products: productMap(p) })).toHaveLength(1); // 6 cm fits
      expect(applyFrontVeto([pick(box, 'fr3', auto())], { room: room([box]), scene: scene(), products: productMap(p) })).toHaveLength(0); // 6 cm is over the 3 cm exact bar
    });
    it('M9-7b: a fronted detector box with an unmeasured depth is not vetoed (no swap evidence), and its yaw is not R3-flipped on a guessed depth', () => {
      const box = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.7, height: 1.8 }); // DETECTOR
      const mask = [true, true, false] as const;
      const roomPlanBox = { ...box, source: 'ROOMPLAN' as const };
      expect(applyFrontVeto([pick(roomPlanBox, 'fridge', auto({ autoLoose: true }))], { room: room([roomPlanBox]), scene: scene(), products })).toHaveLength(0); // measured: vetoed
      expect(applyFrontVeto([pick(box, 'fridge', auto({ autoLoose: true, axisMask: mask }))], { room: room([box]), scene: scene(), products })).toHaveLength(1);
      // A stale p1b.3 run has no axisMask on a detector entry: the mask is inferred from the box (review L4), so it is not vetoed either.
      expect(applyFrontVeto([pick(box, 'fridge', auto({ autoLoose: true }))], { room: room([box]), scene: scene(), products })).toHaveLength(1);
      // The front face of a sofa-sized detector box on the wall z = 0 (yaw pi): the depth is a default, so the apply keeps the scan yaw instead of turning it 180.
      const sofaBox = obj('s', 'seating.sofa', 3, 0.45, { width: 2, depth: 0.9, rotationY: Math.PI });
      const sofaRP = { ...sofaBox, source: 'ROOMPLAN' as const };
      const sofaP = product('sofa', { categorySlug: 'kanepe', width: 2, depth: 0.9 });
      const place = (b: typeof sofaBox, axisMask?: readonly [boolean, boolean, boolean]) => planMatchApply(ctx(scanRoom([b]), { products: productMap(sofaP) }), [pick(b, 'sofa', { candidates: [cand('sofa', { w: 0, d: 0, h: 0 })], ...(axisMask ? { axisMask } : {}) })]).scene.items[0]!.rotationY;
      expect(Math.abs(place(sofaRP))).toBeLessThan(1e-9); // depth measured (RoomPlan): R3 turned it 180 to face the room
      expect(Math.abs(Math.abs(place(sofaBox, mask)) - Math.PI)).toBeLessThan(1e-9); // depth not measured: the scan yaw stays
      expect(Math.abs(Math.abs(place(sofaBox)) - Math.PI)).toBeLessThan(1e-9); // a stale run without a mask: inferred from the detector box, same result
    });
    it('a pick whose product or box is missing is kept (the apply skips it as before)', () => {
      const picks = [pick(fridgeBox, 'missing', auto()), pick(obj('nobox', 'seating.chair', 1, 1), 'fridge', auto())];
      expect(applyFrontVeto(picks, { room: room([fridgeBox]), scene: scene(), products })).toHaveLength(2);
    });
    it('a photo-basis or CHOOSE entry is never vetoed', () => {
      const picks = [pick(fridgeBox, 'fridge', { tier: 'AUTO', autoBasis: 'photo' }), pick(fridgeBox, 'fridge', { tier: 'CHOOSE' })];
      expect(applyFrontVeto(picks, { room: room([fridgeBox]), scene: scene(), products })).toHaveLength(2);
    });
    it('a group is vetoed as a whole: one chair that fails the direct bar drops both picks of the group', () => {
      const c1 = obj('c1', 'seating.chair', 2, 2, { width: 0.6, depth: 0.62, height: 0.9, source: 'ROOMPLAN' });
      const c2 = obj('c2', 'seating.chair', 3, 2, { width: 0.6, depth: 0.66, height: 0.9, source: 'ROOMPLAN' });
      const chairP = product('chairP', { categorySlug: 'sandalye', width: 0.62, depth: 0.6, height: 0.9 });
      // The group was scored sideways: box + delta = (0.6, 0.62) = (product depth, product width).
      const group = [pick(c1, 'chairP', auto({ groupId: 'g', candidates: [cand('chairP', { w: 0, d: 0, h: 0 })] })), pick(c2, 'chairP', auto({ groupId: 'g', candidates: [cand('chairP', { w: 0, d: -4, h: 0 })] }))];
      const ctxArgs = { room: room([c1, c2]), scene: scene(), products: productMap(chairP) };
      expect(applyFrontVeto([group[0]!], ctxArgs)).toHaveLength(1); // c1 alone passes the direct bar (2 cm)
      expect(applyFrontVeto(group, ctxArgs)).toHaveLength(0); // c2 fails (6 cm): both go
      const other = pick(obj('x', 'tables.coffee', 5, 3, { source: 'ROOMPLAN' }), 'chairP', auto({ groupId: 'h' }));
      expect(applyFrontVeto([...group, other], { ...ctxArgs, room: room([c1, c2, obj('x', 'tables.coffee', 5, 3, { source: 'ROOMPLAN' })]) }).map((p) => p.entry.capturedId)).toEqual(['x']);
    });
  });
});
