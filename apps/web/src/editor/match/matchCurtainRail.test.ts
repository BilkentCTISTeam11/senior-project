import { describe, expect, it } from 'vitest';
import { validateScene } from '@keyif/scene-engine';
import { SceneDocumentSchema, type CurtainRail } from '@keyif/scene-schema';
import { useEditorStore, dimsOf } from '../editor.store';
import { cand, entry, obj, product, scanRoom, scene as emptySceneOf } from './matchTestKit';

/** M9-7 review H2 (i) and H1: REAL validation (the store's `blocksNew`, no stub), a real `perde` product, a window with and without a rail. */
const perde = product('perde', { name: 'Perde', categorySlug: 'perde', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 1.6, depth: 0.1, height: 2.4 });
const perde2 = product('perde2', { name: 'Perde 2', categorySlug: 'perde', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 1.6, depth: 0.1, height: 2.4 });
const window = { id: 'win', wallIndex: 0, type: 'WINDOW' as const, width: 1.6, height: 1.2, sillHeight: 0.9, offset: 2.2, swing: 'NONE' as const };
const panel = obj('k', 'textiles.curtain', 3, 0.075, { anchor: 'WALL', width: 0.9, depth: 0.15, height: 2.4, position: { x: 3, y: 0, z: 0.075 } });
const frag = obj('f', 'textiles.curtain', 2.4, 0.075, { anchor: 'WALL', width: 0.4, depth: 0.15, height: 0.8, position: { x: 2.4, y: 0.9, z: 0.075 } });
const leader = entry('k', { groupId: 'g', place: { x: 3, z: 0.075, width: 1.9, members: ['k', 'f'] }, candidates: [cand('perde'), cand('perde2')] });
const follower = entry('f', { groupId: 'g', mergedInto: 'k', candidates: [cand('perde'), cand('perde2')] });
const st = () => useEditorStore.getState();
const load = (over: { openings?: unknown[]; scene?: ReturnType<typeof emptySceneOf> } = {}) =>
  st().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([panel, frag], { openings: (over.openings ?? [window]) as never }), scene: over.scene ?? emptySceneOf(), products: [perde, perde2] });
const place = (productId: string, removeItemIds?: string[]) => st().applyMatchPicks([{ entry: leader, productId }], removeItemIds ? { allowEdited: true, removeItemIds } : {});
const rails = () => st().scene!.curtainRails ?? [];
const edit = (id: string) => st().scene!.capturedEdits?.find((e) => e.capturedId === id);
const blocks = () => validateScene(st().room!, st().scene!, dimsOf(st().products), { skipWalkway: true }).issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code);

describe('a matched curtain on a window with no rail (the validator is unchanged)', () => {
  it('the apply makes the rail in the same commit, hangs the curtain on it, and the REAL validator finds no BLOCK', () => {
    load();
    const before = st().past.length;
    const plan = place('perde');
    expect(plan!.placed).toHaveLength(1);
    expect(plan!.skipped).toEqual([]);
    expect(st().past.length).toBe(before + 1); // one commit: the item, the rail and the hidden fragment together
    const item = st().scene!.items[0]!;
    expect(rails()).toHaveLength(1);
    expect(rails()[0]).toMatchObject({ wallIndex: 0, createdByItemId: item.id, mount: 'WALL' });
    expect(rails()[0]!.offset).toBeCloseTo(2.05, 6); // the window plus the 0.15 m overhang each side
    expect(rails()[0]!.length).toBeCloseTo(1.9, 6);
    expect(item.position.y).toBeCloseTo(Math.max(0, rails()[0]!.height - 2.4), 6); // hung with its top at the rod (a curtain longer than the rod is high stands on the floor)
    expect(blocks()).toEqual([]);
    expect(SceneDocumentSchema.safeParse(st().scene).success).toBe(true);
    expect(edit('f')).toMatchObject({ hidden: true, hiddenByItemId: item.id });
  });

  it('the old unbound refusal stays: with no window under it the same curtain is refused, the rule is not downgraded', () => {
    load({ openings: [] });
    const plan = place('perde');
    expect(plan!.placed).toHaveLength(0);
    expect(plan!.skipped).toEqual([{ capturedId: 'k', reason: 'blocked' }]);
    expect(rails()).toEqual([]);
  });

  it('a rail already over the window (the user\'s) is used as it is: none is made, none is marked, and a revert leaves it', () => {
    const userRail: CurtainRail = { id: 'mine', wallIndex: 0, offset: 2, length: 2, height: 2.5, mount: 'WALL' };
    load({ scene: { ...emptySceneOf(), curtainRails: [userRail] } });
    const plan = place('perde');
    expect(plan!.placed).toHaveLength(1);
    expect(rails()).toEqual([expect.objectContaining({ id: 'mine' })]);
    expect(rails()[0]).not.toHaveProperty('createdByItemId');
    expect(blocks()).toEqual([]);
    st().revertMatch({ proposal: null, decisions: undefined }, undefined);
    expect(st().scene!.items).toHaveLength(0);
    expect(rails()).toHaveLength(1);
    expect(rails()[0]!.id).toBe('mine');
  });

  it('"Tümünü geri al" removes the item, the rail it made and un-hides the fragment', () => {
    load();
    place('perde');
    const plan = st().revertMatch({ proposal: { version: 1, roomId: 'room', docHash: 'h', pass: 'SIZE', entries: [leader, follower], openings: [], surface: [] }, decisions: undefined }, undefined);
    expect(plan!.removed).toHaveLength(1);
    expect(st().scene!.items).toHaveLength(0);
    expect(rails()).toEqual([]);
    expect(st().scene!.capturedEdits ?? []).toEqual([]);
  });

  it('H1 swap ("Seç"): the old rail goes, a new one (marked with the NEW item) is made, the fragment stays hidden under the new id, and a later revert brings everything back', () => {
    load();
    place('perde');
    const first = st().scene!.items[0]!.id;
    place('perde2', [first]);
    const second = st().scene!.items[0]!.id;
    expect(second).not.toBe(first);
    expect(rails()).toHaveLength(1);
    expect(rails()[0]!.createdByItemId).toBe(second);
    expect(edit('f')).toMatchObject({ hidden: true, hiddenByItemId: second });
    expect(blocks()).toEqual([]);
    st().revertMatch({ proposal: null, decisions: undefined }, undefined);
    expect(st().scene!.items).toHaveLength(0);
    expect(rails()).toEqual([]);
    expect(st().scene!.capturedEdits ?? []).toEqual([]);
  });

  it('H1 delete key: removing the matched curtain by hand brings its fragment box back and takes the rail it made', () => {
    load();
    place('perde');
    st().removeItem(st().scene!.items[0]!.id);
    expect(st().scene!.items).toHaveLength(0);
    expect(rails()).toEqual([]);
    expect(st().scene!.capturedEdits ?? []).toEqual([]);
  });

  it('a rail that now carries another curtain is not removed with the item that made it', () => {
    load();
    place('perde');
    const first = st().scene!.items[0]!;
    // The user hangs a second curtain on the same rail.
    const other = { ...first, id: 'second', productId: 'perde2', origin: 'MANUAL' as const, position: { ...first.position, x: first.position.x - 0.1 } };
    st().commit((s) => ({ ...s, items: [...s.items, other] }));
    st().removeItem(first.id);
    expect(st().scene!.items.map((i) => i.id)).toEqual(['second']);
    expect(rails()).toHaveLength(1);
    expect(edit('f')).toBeUndefined(); // the fragment box is back
  });

  it('a user-hidden fragment stays hidden through apply and revert', () => {
    load({ scene: { ...emptySceneOf(), capturedEdits: [{ capturedId: 'f', hidden: true }] } });
    place('perde');
    expect(edit('f')).toEqual({ capturedId: 'f', hidden: true });
    st().revertMatch({ proposal: null, decisions: undefined }, undefined);
    expect(edit('f')).toEqual({ capturedId: 'f', hidden: true });
  });
});

describe('R5 twins through a swap (H1)', () => {
  it('the twin is hidden under the new item after "Seç" and comes back with the revert', () => {
    const a = obj('a', 'decor.plant', 2, 2, { width: 0.8, depth: 0.8 });
    const b = obj('b', 'decor.plant', 2.1, 2.1, { width: 0.5, depth: 0.5 });
    const p1 = product('p1');
    const p2 = product('p2');
    st().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([a, b]), scene: emptySceneOf(), products: [p1, p2] });
    const keep = entry('a', { absorbs: ['b'], candidates: [cand('p1'), cand('p2')] });
    st().applyMatchPicks([{ entry: keep, productId: 'p1' }]);
    const first = st().scene!.items[0]!.id;
    st().applyMatchPicks([{ entry: keep, productId: 'p2' }], { allowEdited: true, removeItemIds: [first] });
    const second = st().scene!.items[0]!.id;
    expect(edit('b')).toMatchObject({ hidden: true, hiddenByItemId: second });
    st().revertMatch({ proposal: null, decisions: undefined }, undefined);
    expect(st().scene!.capturedEdits ?? []).toEqual([]);
  });
});

describe('the curtain question\'s "Evet" adds no opening, so no rail can be made: nothing is placed (the apply is not even offered)', () => {
  it('a question entry placed directly is refused by the unchanged rule', () => {
    load({ openings: [] });
    const q = { ...leader, kind: 'question' as const, question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] } };
    const plan = st().applyMatchPicks([{ entry: q, productId: 'perde' }]);
    expect(plan!.placed).toHaveLength(0);
    expect(plan!.skipped[0]!.reason).toBe('blocked');
    expect(st().room!.openings).toEqual([]);
  });
});
