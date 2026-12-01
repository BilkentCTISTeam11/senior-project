import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { ProposeDto } from './propose.dto';

const base = { requestKey: 'k1', baseVersion: 1, brief: 'move the armchair next to the other armchair', mode: 'PLACE_ONLY', allowMoveManual: true };
const errors = async (over: Record<string, unknown>) => (await validate(plainToInstance(ProposeDto, { ...base, ...over }))).map((e) => e.property);

describe('ProposeDto.seatingIntent (AI-29)', () => {
  it('accepts auto, tv and conversation, is optional, and refuses anything else', async () => {
    expect(await errors({})).toEqual([]);
    for (const seatingIntent of ['auto', 'tv', 'conversation']) expect(await errors({ seatingIntent })).toEqual([]);
    for (const bad of ['', 'sofa', 1, null]) if (bad !== null) expect(await errors({ seatingIntent: bad })).toContain('seatingIntent');
  });
});

describe('ProposeDto.moveItemIds (AI-29 targeted move)', () => {
  it('is optional and accepts 1..8 unique non-empty ids', async () => {
    expect(await errors({})).toEqual([]);
    expect(await errors({ moveItemIds: ['chair-a'] })).toEqual([]);
    expect(await errors({ moveItemIds: Array.from({ length: 8 }, (_, n) => `i${n}`) })).toEqual([]);
  });
  it('refuses an empty list, duplicates, more than 8, empty or non-string ids and a non-array', async () => {
    for (const bad of [[], ['a', 'a'], Array.from({ length: 9 }, (_, n) => `i${n}`), [''], [1], ['x'.repeat(129)], 'chair-a']) {
      expect(await errors({ moveItemIds: bad })).toContain('moveItemIds');
    }
  });
});

describe('ProposeDto.moveReferenceItemId (AI-29 targeted move destination)', () => {
  it('is optional and a 1..128 char string', async () => {
    expect(await errors({ moveItemIds: ['a'], moveReferenceItemId: 'chair-b' })).toEqual([]);
    for (const bad of ['', 'x'.repeat(129), 1]) expect(await errors({ moveItemIds: ['a'], moveReferenceItemId: bad })).toContain('moveReferenceItemId');
  });
});
