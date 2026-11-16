import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { designWallOpeningZones, effectiveRoom, validateScene } from '@keyif/scene-engine';
import { SceneDocumentSchema, type CurtainRail } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { useEditorStore, dimsOf } from '../editor.store';
import { designWallOpeningRefusalText } from '../designWallOpenings/designWallOpeningActions';
import { resetEditorHomes } from '../designWallOpenings/sharedWallIds';
import { answerQuestion, boxBack, placeAll, placeRow, revertAll, skipReasonText } from './matchActions';
import { resetMatchQueueForTests, useMatchStore } from './match.store';
import { buildRows } from './matchPlan';
import { cand, entry, obj, product, proposalOf, scanRoom, scene as emptySceneOf } from './matchTestKit';

/**
 * LV-8f-4 + M9 (owner decision 2026-11-16): the curtain question answered "Evet" adds a window / balcony door of the curtain span's width to THIS design only, then the rail
 * and the curtain, in the pick's ONE commit. REAL validation (the store's `blocksNew`, no stub), a real `perde` product, the real designed-opening engine.
 */
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: vi.fn().mockResolvedValue({ entries: {} }) }));

const perde = product('perde', { name: 'Perde', categorySlug: 'perde', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 1.6, depth: 0.1, height: 2.4 });
const perde2 = product('perde2', { name: 'Perde 2', categorySlug: 'perde', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 1.6, depth: 0.1, height: 2.4 });
const panel = obj('k', 'textiles.curtain', 3, 0.075, { anchor: 'WALL', width: 0.9, depth: 0.15, height: 2.4, position: { x: 3, y: 0, z: 0.075 } });
const frag = obj('f', 'textiles.curtain', 2.4, 0.075, { anchor: 'WALL', width: 0.4, depth: 0.15, height: 0.8, position: { x: 2.4, y: 0.9, z: 0.075 } });
const question = entry('k', {
  kind: 'question', tier: 'KEEP', groupId: 'g', reasonCode: 'CURTAIN_BEHIND', question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] },
  place: { x: 3, z: 0.075, width: 1.9, members: ['k', 'f'] }, candidates: [cand('perde'), cand('perde2')],
});
const follower = entry('f', { ...question, mergedInto: 'k', place: null });
const proposal = proposalOf([question, follower]);
const WALLS = ['wa', 'wb', 'wc', 'wd'].map((id) => ({ id }));

const st = () => useEditorStore.getState();
const load = (roomExtra: Parameters<typeof scanRoom>[1] = { walls: WALLS }, scene = emptySceneOf()) => {
  st().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([panel, frag], roomExtra), scene, products: [perde, perde2] });
  useEditorStore.setState({ designWallOpeningsEnabled: true });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal, runId: 'r1', status: 'READY', stale: false, disabled: false });
};
const rows = () => buildRows(proposal, st().room!, st().scene!, useMatchStore.getState().design);
const answer = (a: string) => answerQuestion(rows()[0]!, a);
const rails = () => st().scene!.curtainRails ?? [];
const zones = () => designWallOpeningZones(st().scene!);
const blocks = () => validateScene(effectiveRoom(st().room!, st().scene!), st().scene!, dimsOf(st().products), { skipWalkway: true }).issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code);
const edit = (id: string) => st().scene!.capturedEdits?.find((e) => e.capturedId === id);

beforeEach(() => {
  resetMatchQueueForTests();
  resetEditorHomes();
});
afterEach(() => resetEditorHomes());

describe('"Evet, pencere"', () => {
  it('placing the curtain creates the window, the rail and the curtain in ONE commit; the room is untouched; the real validator finds no BLOCK', () => {
    load();
    answer('window');
    const roomBefore = JSON.stringify(st().room);
    const past = st().past.length;
    const notes = placeRow(rows()[0]!, 'perde');
    expect(notes).toEqual({});
    expect(st().past.length).toBe(past + 1);
    const item = st().scene!.items[0]!;
    expect(zones()).toHaveLength(1);
    expect(zones()[0]).toMatchObject({ type: 'WINDOW', createdByItemId: item.id, width: 1.9, along: 3 });
    expect(rails()).toHaveLength(1);
    expect(rails()[0]).toMatchObject({ wallIndex: 0, createdByItemId: item.id });
    expect(blocks()).toEqual([]);
    expect(JSON.stringify(st().room)).toBe(roomBefore);
    expect(SceneDocumentSchema.safeParse(st().scene).success).toBe(true);
    expect(edit('f')).toMatchObject({ hidden: true, hiddenByItemId: item.id });
    st().undo();
    expect(zones()).toHaveLength(0);
    expect(rails()).toEqual([]);
    expect(st().scene!.items).toHaveLength(0);
  });

  it('"Kutuya dön" removes the window, the rail and the curtain together (one undo step) and the row asks again', () => {
    load();
    answer('window');
    placeRow(rows()[0]!, 'perde');
    expect(boxBack(rows()[0]!)).toEqual({});
    expect(st().scene!.items).toHaveLength(0);
    expect(zones()).toHaveLength(0);
    expect(rails()).toEqual([]);
    expect(rows()[0]!.state).toBe('open');
    expect(st().scene!.designZones ?? []).toEqual([]);
  });

  it('"Tümünü geri al" removes the created opening and rail', () => {
    load();
    answer('window');
    placeRow(rows()[0]!, 'perde');
    expect(revertAll().count).toBe(1);
    expect(zones()).toHaveLength(0);
    expect(rails()).toEqual([]);
    expect(st().scene!.items).toHaveLength(0);
  });

  it('the delete key removes the window the apply created', () => {
    load();
    answer('window');
    placeRow(rows()[0]!, 'perde');
    st().removeItem(st().scene!.items[0]!.id);
    expect(zones()).toHaveLength(0);
    expect(rails()).toEqual([]);
  });

  it('a swap ("Seç" another curtain) replaces the opening with a new one owned by the NEW item, in one commit', () => {
    load();
    answer('window');
    placeRow(rows()[0]!, 'perde');
    const first = st().scene!.items[0]!.id;
    const past = st().past.length;
    expect(placeRow(rows()[0]!, 'perde2')).toEqual({});
    expect(st().past.length).toBe(past + 1);
    const second = st().scene!.items[0]!.id;
    expect(second).not.toBe(first);
    expect(zones()).toHaveLength(1);
    expect(zones()[0]!.createdByItemId).toBe(second);
    expect(rails()).toHaveLength(1);
    expect(blocks()).toEqual([]);
  });

  it('a user rail on the created opening keeps the opening when the curtain goes', () => {
    load();
    answer('window');
    placeRow(rows()[0]!, 'perde');
    const made = rails()[0]!;
    // The user adopts the rail (it no longer carries the marker), as a hand-added rail over the same opening would.
    const { createdByItemId: _gone, ...mine } = made;
    st().commit((s) => ({ ...s, curtainRails: [mine as CurtainRail] }));
    st().removeItem(st().scene!.items[0]!.id);
    expect(zones()).toHaveLength(1);
    expect(rails()).toHaveLength(1);
  });

  it('"Tümünü yerleştir" places an answered-yes curtain with its window; an open question is left alone', () => {
    load();
    expect(placeAll(rows())).toEqual({});
    expect(zones()).toHaveLength(0);
    answer('window');
    expect(placeAll(rows())).toEqual({});
    expect(zones()).toHaveLength(1);
    expect(st().scene!.items).toHaveLength(1);
    expect(blocks()).toEqual([]);
  });
});

describe('"Evet, balkon kapısı"', () => {
  it('adds a GLAZED door; rail and curtain follow, no BLOCK', () => {
    load();
    answer('balcony-door');
    expect(placeRow(rows()[0]!, 'perde')).toEqual({});
    expect(zones()[0]).toMatchObject({ type: 'DOOR', width: 1.9 });
    const id = `dz:${zones()[0]!.id}`;
    expect(st().scene!.openings).toEqual([{ openingId: id, style: 'GLAZED' }]);
    expect(rails()).toHaveLength(1);
    expect(blocks()).toEqual([]);
    boxBack(rows()[0]!);
    expect(st().scene!.openings ?? []).toEqual([]);
    expect(zones()).toHaveLength(0);
  });
});

describe('refusals write nothing and say why', () => {
  it('WALL_IDS_MISSING (an old scan without wall ids)', async () => {
    load({});
    answer('window');
    const before = st().scene;
    const notes = placeRow(rows()[0]!, 'perde');
    expect(notes).toEqual({ [rows()[0]!.key]: 'opening:WALL_IDS_MISSING' });
    expect(st().scene).toBe(before);
    const t = (await testI18n('tr')).t;
    expect(skipReasonText(t, 'opening:WALL_IDS_MISSING')).toBe(designWallOpeningRefusalText(t, { code: 'WALL_IDS_MISSING' }));
    expect(skipReasonText(t, 'opening:WALL_IDS_MISSING')).toMatch(/numaralanmamış/);
  });

  it('WALL_SHARED (a wall the room shares with a neighbour)', () => {
    load();
    answer('window');
    const shared = new Set(['wa']);
    const plan = st().applyMatchPicks([{ entry: question, productId: 'perde' }], { curtainOpenings: { answers: new Map([['k', 'window' as const]]), sharedWallIds: shared } });
    expect(plan!.placed).toEqual([]);
    expect(plan!.skipped).toEqual([{ capturedId: 'k', reason: 'opening:WALL_SHARED' }]);
    expect(st().scene!.items).toEqual([]);
    expect(zones()).toEqual([]);
  });

  it('a wall too short for the curtain span (DESIGN_ZONE_OUTSIDE_ROOM)', () => {
    load();
    const wide = { ...question, place: { x: 3, z: 0.075, width: 7, members: ['k', 'f'] } };
    const plan = st().applyMatchPicks([{ entry: wide, productId: 'perde' }], { curtainOpenings: { answers: new Map([['k', 'window' as const]]) } });
    expect(plan!.placed).toEqual([]);
    expect(plan!.skipped[0]!.reason).toMatch(/^opening:/);
    expect(st().scene!.items).toEqual([]);
    expect(zones()).toEqual([]);
    expect(rails()).toEqual([]);
  });

  it('a hang refusal (the picked product is no curtain, so no rail can be hung) skips the whole pick: no window without its curtain', () => {
    load();
    const poster = product('poster', { name: 'Poster', categorySlug: 'tablo', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 1.6, depth: 0.05, height: 1 });
    st().addProducts([poster]);
    const plan = st().applyMatchPicks([{ entry: { ...question, candidates: [cand('poster')] }, productId: 'poster' }], { curtainOpenings: { answers: new Map([['k', 'window' as const]]) } });
    expect(plan!.placed).toEqual([]);
    expect(plan!.skipped).toEqual([{ capturedId: 'k', reason: 'opening:RAIL_REFUSED' }]);
    expect(st().scene!.designZones ?? []).toEqual([]);
    expect(st().scene!.items).toEqual([]);
  });
});

describe('the flag is off or the capability is withdrawn', () => {
  it('no candidate action creates an opening: the placement stays refused by the unchanged rule', () => {
    load();
    useEditorStore.setState({ designWallOpeningsEnabled: false });
    answer('window');
    const notes = placeRow(rows()[0]!, 'perde');
    expect(notes).toEqual({ [rows()[0]!.key]: 'blocked' });
    expect(zones()).toEqual([]);
    expect(st().scene!.items).toEqual([]);
  });
});
