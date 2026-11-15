import { describe, expect, it } from 'vitest';
import {
  LEAVE_CHECK_CALL_MAX_MS, leaveCheckAdvice, leaveCheckAnswerOf, leaveCheckCallTimeoutMs, leaveCheckFrames, leaveCheckGate, leaveCheckMessage,
  leaveCheckOperationPrefix, type LeaveCheckRead,
} from './leave-check-rules';

/** OC-08d: the leave check's rules as pure functions (OC-08 §3a). */
const CLEAN: LeaveCheckRead = { productSeen: true, sidesMissing: [], blur: 'NONE', closeups: [], conditions: [], againstWall: false };
const read = (over: Partial<LeaveCheckRead>): LeaveCheckRead => ({ ...CLEAN, ...over });

describe('leaveCheckAnswerOf (lenient, toward the value that claims less)', () => {
  it('reads a good answer as given', () => {
    expect(leaveCheckAnswerOf({ productSeen: true, sidesMissing: ['BACK', 'LEFT'], blur: 'MOST', closeups: ['HANDLE'], conditions: ['MORE_LIGHT'], againstWall: false }))
      .toEqual({ productSeen: true, sidesMissing: ['BACK', 'LEFT'], blur: 'MOST', closeups: ['HANDLE'], conditions: ['MORE_LIGHT'], againstWall: false });
  });

  it('null only for a non-object or a productSeen that is not a boolean', () => {
    for (const bad of [null, 'x', 3, [], {}, { productSeen: 'maybe' }, { productSeen: 1 }]) expect(leaveCheckAnswerOf(bad)).toBeNull();
    expect(leaveCheckAnswerOf({ productSeen: 'false' })).toEqual({ productSeen: false, sidesMissing: [], blur: 'NONE', closeups: [], conditions: [], againstWall: null });
    const hostile = Object.defineProperty({}, 'productSeen', { get: () => { throw new Error('boom'); } });
    expect(leaveCheckAnswerOf(hostile)).toBeNull();
  });

  it('drops unknown and repeated values, reads case loosely, cuts close-ups to 2; unknown blur is NONE, unknown wall null', () => {
    expect(leaveCheckAnswerOf({
      productSeen: true, sidesMissing: ['back', 'BACK', 'TOP', 7], blur: 'VERY', closeups: ['LEG', 'LEG', 'HANDLE', 'EDGE', 'KNOB'],
      conditions: ['LEFT_SIDE_DARK', 'AGAINST_WALL_USE_FIXED_MODE', 'CLEAR_SURROUNDINGS'], againstWall: 'perhaps',
    })).toEqual({ productSeen: true, sidesMissing: ['BACK'], blur: 'NONE', closeups: ['LEG', 'HANDLE'], conditions: ['CLEAR_SURROUNDINGS'], againstWall: null });
  });
});

describe('leaveCheckAdvice', () => {
  it('a product that was not seen gets no advice at all', () => {
    expect(leaveCheckAdvice(read({ productSeen: false, sidesMissing: ['FRONT'], blur: 'MOST', closeups: ['LEG'], conditions: ['MORE_LIGHT'] }))).toEqual([]);
  });

  it('a clean shoot gets no advice', () => {
    expect(leaveCheckAdvice(CLEAN)).toEqual([]);
  });

  it('one missing side gets RESHOOT_SIDE_PASS with its part when the parts list has it (FRONT, BACK), without it for LEFT or RIGHT', () => {
    expect(leaveCheckAdvice(read({ sidesMissing: ['BACK'] }))).toEqual([{ code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }]);
    expect(leaveCheckAdvice(read({ sidesMissing: ['FRONT'] }))).toEqual([{ code: 'RESHOOT_SIDE_PASS', params: { part: 'FRONT' } }]);
    expect(leaveCheckAdvice(read({ sidesMissing: ['LEFT'] }))).toEqual([{ code: 'RESHOOT_SIDE_PASS', params: {} }]);
    expect(leaveCheckAdvice(read({ sidesMissing: ['LEFT', 'BACK'] }))).toEqual([{ code: 'RESHOOT_SIDE_PASS', params: {} }]);
  });

  it('a missing back is not advised against a wall or when the wall is unknown: the vendor may not be able to go there', () => {
    expect(leaveCheckAdvice(read({ sidesMissing: ['BACK'], againstWall: true }))).toEqual([]);
    expect(leaveCheckAdvice(read({ sidesMissing: ['BACK'], againstWall: null }))).toEqual([]);
    // Another side still counts, and is then the only one (its part follows).
    expect(leaveCheckAdvice(read({ sidesMissing: ['BACK', 'FRONT'], againstWall: true }))).toEqual([{ code: 'RESHOOT_SIDE_PASS', params: { part: 'FRONT' } }]);
  });

  it('blur: MOST gives SHOOT_BLURRED, SOME gives nothing', () => {
    expect(leaveCheckAdvice(read({ blur: 'MOST' }))).toEqual([{ code: 'SHOOT_BLURRED', params: {} }]);
    expect(leaveCheckAdvice(read({ blur: 'SOME' }))).toEqual([]);
  });

  it('the order: side, blur, conditions in list order, then one close-up per part, at most 2 and none repeated', () => {
    expect(leaveCheckAdvice(read({
      sidesMissing: ['RIGHT'], blur: 'MOST', conditions: ['REMOVE_ITEMS_ON_PRODUCT', 'MORE_LIGHT'], closeups: ['HANDLE', 'HANDLE', 'LEG', 'EDGE'],
    }))).toEqual([
      { code: 'RESHOOT_SIDE_PASS', params: {} },
      { code: 'SHOOT_BLURRED', params: {} },
      { code: 'MORE_LIGHT', params: {} },
      { code: 'REMOVE_ITEMS_ON_PRODUCT', params: {} },
      { code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } },
      { code: 'TAKE_CLOSEUP', params: { part: 'LEG' } },
    ]);
  });

  it('never gives the approved codes whose sentences are untrue of a leave check', () => {
    const all = leaveCheckAdvice(read({ sidesMissing: ['LEFT'], blur: 'MOST', closeups: ['LEG'], conditions: ['MORE_LIGHT', 'CLEAR_SURROUNDINGS', 'REMOVE_ITEMS_ON_PRODUCT'] }));
    for (const code of ['ADD_CLOSEUP', 'RESHOOT_SLOWER', 'LEFT_SIDE_DARK', 'RIGHT_SIDE_DARK', 'AGAINST_WALL_USE_FIXED_MODE', 'CHECK_SIZE']) {
      expect(all.map((entry) => entry.code)).not.toContain(code);
    }
  });
});

describe('gate and deadline', () => {
  const on = { enabled: true, captureBudgetMicroUsd: 1n, vendorBudgetMicroUsd: 1n, evidenceStorage: true, leaseTtlSeconds: 120 };

  it('ON only when switched on, both ceilings above 0, evidence storage on and the deadline at least 10 s', () => {
    expect(leaveCheckGate(on)).toBe('ON');
    expect(leaveCheckGate({ ...on, enabled: false })).toBe('DISABLED');
    expect(leaveCheckGate({ ...on, captureBudgetMicroUsd: 0n })).toBe('BUDGET_ZERO');
    expect(leaveCheckGate({ ...on, vendorBudgetMicroUsd: 0n })).toBe('BUDGET_ZERO');
    expect(leaveCheckGate({ ...on, evidenceStorage: false })).toBe('NO_EVIDENCE_STORAGE');
    expect(leaveCheckGate({ ...on, leaseTtlSeconds: 14 })).toBe('TIMEOUT_TOO_SHORT');
    expect(leaveCheckGate({ ...on, leaseTtlSeconds: 15 })).toBe('ON');
  });

  it('the deadline is min(30 s, TTL - 5 s)', () => {
    expect(leaveCheckCallTimeoutMs(120)).toBe(LEAVE_CHECK_CALL_MAX_MS);
    expect(leaveCheckCallTimeoutMs(20)).toBe(15_000);
  });

  it('the operation id fits the client\'s pattern and starts with the asset\'s prefix', () => {
    const id = `${leaveCheckOperationPrefix('019a0000-0000-7000-8000-000000000001')}019a0000-0000-7000-8000-000000000002`;
    expect(id).toMatch(/^[a-zA-Z0-9_-]{1,128}$/);
    expect(id.startsWith('leave-019a0000-0000-7000-8000-000000000001-')).toBe(true);
  });
});

describe('frames', () => {
  it('all frames of a light set, in order', () => {
    expect(leaveCheckFrames(Array.from({ length: 12 }, () => ({ bytes: 300_000 })))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('a set over 8 MB is thinned evenly, first and last kept', () => {
    const chosen = leaveCheckFrames(Array.from({ length: 12 }, () => ({ bytes: 1_000_000 })));
    expect(chosen).toHaveLength(8);
    expect(chosen[0]).toBe(0);
    expect(chosen.at(-1)).toBe(11);
  });

  it('the message: a label before each frame, then the task; no cache flag', () => {
    const message = leaveCheckMessage([Buffer.from('a'), Buffer.from('b')], 'task');
    expect(message.role).toBe('user');
    expect(message.content).toEqual([
      { type: 'text', text: 'Frame 1 of 2:' }, { type: 'image', mediaType: 'image/jpeg', data: Buffer.from('a').toString('base64') },
      { type: 'text', text: 'Frame 2 of 2:' }, { type: 'image', mediaType: 'image/jpeg', data: Buffer.from('b').toString('base64') },
      { type: 'text', text: 'task' },
    ]);
  });
});
