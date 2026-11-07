import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAX_OPTIONAL_PARAMS, MAX_UNION_PARAMS } from '../../provider-schema';
import { livingRoom } from '../__fixtures__/world';
import {
  existingMaxTokens, existingMessage, existingParser, existingPrefix, existingProvider, type SuggestionAction,
} from './existing';

const allowed = new Map<string, SuggestionAction[]>([['e1', ['MOVE', 'SWAP', 'REMOVE']], ['e2', ['SWAP', 'REMOVE']], ['e3', ['REMOVE']]]);
const zones = new Set(['z-left', 'z-centre']);
const entry = (over: Record<string, unknown> = {}) => ({ item: 'e1', action: 'REMOVE', reason: 'FLOW', note: 'Geçişi daraltıyor.', toWall: null, toZone: null, swapCategory: null, ...over });

describe('AI-20a existing-suggestions stage', () => {
  it('provider schema: static, no optional property, 3 union params, within the measured limits, no forbidden keyword', () => {
    expect(existingProvider.optionalParams).toBe(0);
    expect(existingProvider.unionParams).toBe(3);
    expect(existingProvider.unionParams).toBeLessThanOrEqual(MAX_UNION_PARAMS);
    expect(existingProvider.optionalParams).toBeLessThanOrEqual(MAX_OPTIONAL_PARAMS);
    expect(JSON.stringify(existingProvider.schema)).not.toMatch(/"(oneOf|minimum|maximum|maxItems|minItems)"/);
  });
  it('the prefix is pinned byte for byte (update deliberately) and carries the untrusted clause', () => {
    expect(existingPrefix).toContain('UNTRUSTED_DATA_BEGIN');
    expect(createHash('sha256').update(existingPrefix).digest('hex')).toMatchInlineSnapshot(`"a8cbcc24f6db189aa808d5f1210d4ffe876a784aa3441f2fb8072ff144b1b37a"`);
  });
  it('the parser keeps allowed entries, one per item, and drops unknown aliases, disallowed actions and MOVEs without a target', () => {
    const parse = existingParser(allowed, 4, zones);
    const out = parse({ suggestions: [
      entry({ item: 'e1', action: 'MOVE', toWall: 2, reason: 'FLOW' }),
      entry({ item: 'e1', action: 'REMOVE' }), // second for e1
      entry({ item: 'e9' }), // unknown alias
      entry({ item: 'e3', action: 'SWAP' }), // not allowed for e3
      entry({ item: 'e2', action: 'MOVE', toWall: 1 }), // MOVE not allowed for e2
      entry({ item: 'e2', action: 'SWAP', swapCategory: 'kanepe', toWall: 3 }),
      entry({ item: 'e3', action: 'REMOVE', note: 'e3 ile e1 çakışıyor' }), // alias in the note: the note goes, the entry stays
    ] });
    expect(out.intents.map((i) => [i.alias, i.action])).toEqual([['e1', 'MOVE'], ['e2', 'SWAP'], ['e3', 'REMOVE']]);
    expect(out.dropped).toBe(4);
    expect(out.intents[1]).toMatchObject({ swapCategory: 'kanepe', toWall: null });
    expect(out.intents[2]!.note).toBeNull();
  });
  it('a MOVE with a wall out of range and an unknown zone is dropped; a zone alone is enough', () => {
    const parse = existingParser(allowed, 4, zones);
    expect(parse({ suggestions: [entry({ action: 'MOVE', toWall: 7, toZone: 'z-nw' })] }).intents).toEqual([]);
    expect(parse({ suggestions: [entry({ action: 'MOVE', toZone: 'z-centre' })] }).intents[0]).toMatchObject({ toWall: null, toZone: 'z-centre' });
  });
  it('a wrong top-level shape throws (no suggestions), an empty list is fine', () => {
    const parse = existingParser(allowed, 4, zones);
    expect(() => parse({ nope: [] })).toThrow();
    expect(parse({ suggestions: [] })).toEqual({ intents: [], dropped: 0 });
  });
  it('the message carries only parsed brief fields (never the user text) and the budget left only with a band', () => {
    const base = {
      mode: 'FULL_ROOM' as const, locale: 'tr' as const, room: livingRoom(), existing: [{ alias: 'e1', category: 'kanepe', anchor: 'FLOOR', centreM: [1, 1], actions: ['REMOVE'] as SuggestionAction[] }],
      newItems: [{ category: 'sehpa', centreM: [2, 2] }], brief: { roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'WARM', accents: [] } },
    };
    const text = (m: ReturnType<typeof existingMessage>) => m[0]!.content.map((c) => ('text' in c ? c.text : '')).join('\n');
    expect(text(existingMessage({ ...base, budgetLeftTry: 1234.4 }))).toContain('"budgetLeftTry":1234');
    expect(text(existingMessage({ ...base, budgetLeftTry: null }))).not.toContain('budgetLeftTry');
    expect(text(existingMessage({ ...base, budgetLeftTry: null }))).not.toContain('brief');
  });
  it('the output cap grows with the eligible rows, inside the feature cap', () => {
    expect(existingMaxTokens(0)).toBe(768);
    expect(existingMaxTokens(10)).toBe(1456);
    expect(existingMaxTokens(29)).toBe(3736);
    expect(existingMaxTokens(40)).toBe(4096);
    expect(existingMaxTokens(100)).toBe(4096);
  });
});
