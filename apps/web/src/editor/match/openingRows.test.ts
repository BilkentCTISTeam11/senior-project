import { emptyScene, type RoomOpening } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { cand, opening, product, productMap, scanRoom, scene } from './matchTestKit';
import { bulkStyleRows, buildOpeningRows, openOpeningRows, withOpeningStyles } from './openingRows';
import type { MatchOpeningCandidate } from './matchTypes';

const door = (id: string, patch: Partial<RoomOpening> = {}): RoomOpening => ({ id, wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT', ...patch });
const win = (id: string): RoomOpening => ({ id, wallIndex: 1, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' });
const room = scanRoom([], { openings: [door('d1'), win('w1')] });
const fitCand = (productId: string): MatchOpeningCandidate => ({ productId, fit: 'EXACT', dWidthCm: 0, dHeightCm: 0, operation: 'SINGLE_LEAF', edits: [] });
const doorProduct = (id: string) => product(id, { opening: { openingType: 'DOOR', operation: 'SINGLE_LEAF' } as never });
const narrow = opening('w1', { type: 'WINDOW', kind: 'WINDOW', widthCm: 100, heightCm: 120, sillCm: 90, finish: { style: 'SINGLE', reasonCode: 'WINDOW_NARROW', reasonTr: 'Dar pencere' } });

describe('M9-4 P2 opening rows', () => {
  it('a row exists only for an opening still in the room with the same type, and only with something to show', () => {
    const rows = buildOpeningRows([opening('d1', { candidates: [fitCand('p')] }), opening('gone'), opening('w1', { type: 'DOOR' }), narrow, opening('d1x')], room, scene(), {});
    expect(rows.map((r) => r.key)).toEqual(['o-d1', 'o-w1']);
    expect(rows[1]).toMatchObject({ state: 'open', suggestStyle: 'SINGLE', currentStyle: 'DOUBLE' });
  });

  it('suggests a style only when it differs from the current look, exists for the type and the opening carries no product', () => {
    const same = buildOpeningRows([{ ...narrow, finish: { ...narrow.finish!, style: 'DOUBLE' } }], room, scene(), {});
    expect(same).toEqual([]);
    const wrongType = buildOpeningRows([{ ...narrow, finish: { ...narrow.finish!, style: 'GLAZED' } }], room, scene(), {});
    expect(wrongType).toEqual([]);
    const withUser = buildOpeningRows([narrow], room, scene({ openings: [{ openingId: 'w1', style: 'GRID' }] }), {});
    expect(withUser).toEqual([]); // the user's own style is never suggested over
    const colourOnly = buildOpeningRows([narrow], room, scene({ openings: [{ openingId: 'w1', color: 'oak' }] }), {});
    expect(colourOnly[0]).toMatchObject({ suggestStyle: 'SINGLE' });
  });

  it('a fitted product is "Şu an" and the style suggestion is dropped; its row stays only when other candidates exist', () => {
    const products = productMap(doorProduct('p1'), doorProduct('p2'));
    const fitted = scene({ openings: [{ openingId: 'd1', productId: 'p1' as never }] });
    const rows = buildOpeningRows([opening('d1', { candidates: [fitCand('p1'), fitCand('p2')], finish: { style: 'GLAZED', reasonCode: 'x', reasonTr: '' } })], room, fitted, products);
    expect(rows[0]).toMatchObject({ state: 'fitted', currentProductId: 'p1', suggestStyle: null });
    expect(buildOpeningRows([opening('d1', { candidates: [] })], room, fitted, products)).toEqual([]);
    expect(openOpeningRows(rows)).toEqual([]);
  });

  it('decisions: accepted/swapped rows stay as "applied", kept rows as "kept", reverted reopens', () => {
    const base = opening('d1', { candidates: [fitCand('p')] });
    const withFinish = { ...base, finish: { style: 'GLAZED' as const, reasonCode: 'x', reasonTr: '' } };
    const decide = (state: 'accepted' | 'swapped' | 'kept' | 'reverted', sc = scene(), productId?: string) => buildOpeningRows([withFinish], room, sc, {}, { entries: { 'o-d1': { state, at: '', ...(productId ? { productId } : {}) } } })[0]!.state;
    // accepted counts only while the scene still carries the style; swapped only while it carries that product; the decision alone is not enough.
    expect(decide('accepted', scene({ openings: [{ openingId: 'd1', style: 'GLAZED' }] }))).toBe('applied');
    expect(decide('accepted')).toBe('open');
    expect(decide('swapped', scene({ openings: [{ openingId: 'd1', productId: 'pd1' as never }] }), 'pd1')).toBe('applied');
    expect(decide('swapped', scene(), 'pd1')).toBe('open');
    expect([decide('kept'), decide('reverted')]).toEqual(['kept', 'open']);
    const none = buildOpeningRows([{ ...base, candidates: [] }], room, scene(), {}, { entries: { 'o-d1': { state: 'kept', at: '' } } });
    expect(none[0]!.state).toBe('kept');
    expect(none[0]).toMatchObject({ widthCm: 90, heightCm: 210, sillCm: 0 });
  });

  it('open work = a style to apply, or products on an opening with none; the bulk takes only openings with no stored finish', () => {
    const rows = buildOpeningRows([narrow, opening('d1', { candidates: [fitCand('p')] })], room, scene({ openings: [{ openingId: 'd1', style: 'FLAT' }] }), {});
    expect(openOpeningRows(rows).map((r) => r.key)).toEqual(['o-w1', 'o-d1']);
    expect(bulkStyleRows(rows, scene({ openings: [{ openingId: 'd1', style: 'FLAT' }] })).map((r) => r.key)).toEqual(['o-w1']);
    expect(bulkStyleRows(rows, scene({ openings: [{ openingId: 'w1', style: 'GRID' }] }))).toEqual([]);
  });

  it('withOpeningStyles keeps colour and product and replaces nothing else', () => {
    const s = scene({ openings: [{ openingId: 'w1', color: 'oak' }, { openingId: 'd1', productId: 'p1' as never }] });
    const next = withOpeningStyles(s, [{ openingId: 'w1', style: 'SINGLE' }]);
    expect(next.openings).toEqual([{ openingId: 'd1', productId: 'p1' }, { openingId: 'w1', color: 'oak', style: 'SINGLE' }]);
    expect(withOpeningStyles(emptyScene('r'), [{ openingId: 'a', style: 'DOUBLE' }]).openings).toEqual([{ openingId: 'a', style: 'DOUBLE' }]);
    expect(cand).toBeDefined();
  });
});
