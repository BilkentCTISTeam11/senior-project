import { describe, expect, it } from 'vitest';
import {
  BUILTIN_FLOOR_KEY,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
  FLOOR_ANSWER_MEMBERS,
  FLOOR_ANSWER_PRODUCT_IDS,
  floorAnswerMember,
  floorAnswerRef,
  floorAnswerState,
  floorIsDefaultLike,
  floorSlotWritable,
  parseFloorMemory,
  sameFloorRef,
  serializeFloorMemory,
} from './index';

const CERAMIC = floorAnswerMember('CERAMIC');
const CARPET = floorAnswerMember('CARPET');
const DEFAULT = { key: BUILTIN_FLOOR_KEY, productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID };
const BUILTIN = { key: BUILTIN_FLOOR_KEY };
const USER_PRODUCT = { key: BUILTIN_FLOOR_KEY, productId: '11111111-2222-5333-8444-555555555555' };

describe('M9-9 floor answer members', () => {
  it('one member per product type, unique ids, the Parke member is the CV2-19 default laminate', () => {
    expect(FLOOR_ANSWER_MEMBERS.map((m) => m.type)).toEqual(['PARQUET', 'CERAMIC', 'CARPET']);
    expect(new Set(FLOOR_ANSWER_PRODUCT_IDS).size).toBe(3);
    expect(floorAnswerMember('PARQUET')).toMatchObject({ productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID, key: BUILTIN_FLOOR_KEY, categorySlug: 'parke' });
    expect(CERAMIC).toMatchObject({ categorySlug: 'fayans', key: 'floor/white-tile' });
    expect(CARPET).toMatchObject({ categorySlug: 'hali-kaplama', key: 'floor/carpet-beige' });
    for (const m of FLOOR_ANSWER_MEMBERS) expect(m.productId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('floorAnswerRef: the product on its key when usable, the key alone otherwise', () => {
    expect(floorAnswerRef('CERAMIC', true)).toEqual({ key: 'floor/white-tile', productId: CERAMIC.productId });
    expect(floorAnswerRef('CERAMIC', false)).toEqual({ key: 'floor/white-tile' });
    expect(sameFloorRef(floorAnswerRef('PARQUET', true), DEFAULT)).toBe(true);
  });
});

describe('M9-9 memory', () => {
  it('round-trips and ignores anything unknown', () => {
    expect(parseFloorMemory(serializeFloorMemory({ kind: 'answered', type: 'CARPET' }))).toEqual({ kind: 'answered', type: 'CARPET' });
    expect(parseFloorMemory('kept')).toEqual({ kind: 'kept' });
    expect(parseFloorMemory('answered:OTHER')).toBeNull();
    expect(parseFloorMemory('garbage')).toBeNull();
    expect(parseFloorMemory(null)).toBeNull();
  });
});

describe('M9-9 writable slot (spec §5)', () => {
  it.each([
    ['the built-in', BUILTIN, true],
    ['the CV2-19 default product', DEFAULT, true],
    ['a member product', { key: CERAMIC.key, productId: CERAMIC.productId }, true],
    ['a user product', USER_PRODUCT, false],
    ['a user library pick (key only)', { key: 'floor/walnut' }, false],
    ['a member key alone (key-only is never answer-owned)', { key: 'floor/white-tile' }, false],
    ['a free colour', { key: BUILTIN_FLOOR_KEY, colorHex: '#aabbcc' }, false],
    ['a member with a variant', { key: CERAMIC.key, productId: CERAMIC.productId, variantId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' }, false],
  ])('%s → %s', (_n, ref, writable) => {
    expect(floorSlotWritable(ref)).toBe(writable);
  });

  it('default-like is the built-in or the default product only', () => {
    expect(floorIsDefaultLike(BUILTIN)).toBe(true);
    expect(floorIsDefaultLike(DEFAULT)).toBe(true);
    expect(floorIsDefaultLike({ key: 'floor/oak-dark' })).toBe(false);
  });
});

describe('M9-9 answer state (spec §6 table)', () => {
  const answered = (type: 'PARQUET' | 'CERAMIC' | 'CARPET') => ({ kind: 'answered' as const, type });
  it('a member other than the default answers by its id, whatever the memory (also when delisted)', () => {
    expect(floorAnswerState({ key: CERAMIC.key, productId: CERAMIC.productId }, null)).toEqual({ kind: 'answered', type: 'CERAMIC', productId: CERAMIC.productId });
    expect(floorAnswerState({ key: CARPET.key, productId: CARPET.productId }, answered('CERAMIC'))).toMatchObject({ kind: 'answered', type: 'CARPET' });
  });
  it('the default product is open until the memory says Parke', () => {
    expect(floorAnswerState(DEFAULT, null)).toEqual({ kind: 'open' });
    expect(floorAnswerState(DEFAULT, answered('PARQUET'))).toEqual({ kind: 'answered', type: 'PARQUET', productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID });
    // A stale memory after an undo of a Ceramic answer: the default reads open again.
    expect(floorAnswerState(DEFAULT, answered('CERAMIC'))).toEqual({ kind: 'open' });
    expect(floorAnswerState(DEFAULT, { kind: 'kept' })).toEqual({ kind: 'kept' });
  });
  it('the bare built-in with a Parke memory is the Parke fallback write', () => {
    expect(floorAnswerState(BUILTIN, answered('PARQUET'))).toEqual({ kind: 'answered', type: 'PARQUET' });
    expect(floorAnswerState(BUILTIN, null)).toEqual({ kind: 'open' });
  });
  it('a member key alone is answered only when the memory explains it, else it is the user’s', () => {
    expect(floorAnswerState({ key: 'floor/white-tile' }, answered('CERAMIC'))).toEqual({ kind: 'answered', type: 'CERAMIC' });
    expect(floorAnswerState({ key: 'floor/white-tile' }, null)).toEqual({ kind: 'own' });
    expect(floorAnswerState({ key: 'floor/white-tile' }, answered('CARPET'))).toEqual({ kind: 'own' });
  });
  it('anything else is own', () => {
    expect(floorAnswerState(USER_PRODUCT, answered('PARQUET'))).toEqual({ kind: 'own' });
    expect(floorAnswerState({ key: 'floor/walnut' }, { kind: 'kept' })).toEqual({ kind: 'own' });
    expect(floorAnswerState({ key: BUILTIN_FLOOR_KEY, colorHex: '#aabbcc' }, null)).toEqual({ kind: 'own' });
  });
});
