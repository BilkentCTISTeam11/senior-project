import { describe, expect, it } from 'vitest';
import {
  AGENT_LEAN_AFTER_BUILD, AGENT_LEAN_FINISHING, AGENT_LEAN_REVIEWER_EFFORT, AGENT_LEAN_SEED_ZOOMS, buildPhaseSeed, conversationZooms, effortChange, effortInEffect, leanTurnEffort, seedZooms, withEffort, type SeedZoom,
} from './agent-lean';
import { LEAN_TEXT } from './agent-prompts';
import type { StoredMessage, StoredUserBlock } from './agent-transcript';

/** OC-29 D and E (spec §7): the pure parts of the lean cost rules. */
describe('OC-29 D: the effort of the agent\'s replies (lean)', () => {
  it('high until the first build result, medium after it, low once the agent is told to finish or a review lists no difference', () => {
    expect(leanTurnEffort({ built: false, finishing: false, reviewClean: false })).toBe('high');
    expect(leanTurnEffort({ built: true, finishing: false, reviewClean: false })).toBe(AGENT_LEAN_AFTER_BUILD);
    expect(AGENT_LEAN_AFTER_BUILD).toBe('medium');
    expect(leanTurnEffort({ built: true, finishing: true, reviewClean: false })).toBe(AGENT_LEAN_FINISHING);
    expect(leanTurnEffort({ built: true, finishing: false, reviewClean: true })).toBe('low');
    expect(leanTurnEffort({ built: false, finishing: true, reviewClean: false })).toBe('low');
    expect(AGENT_LEAN_REVIEWER_EFFORT).toBe('medium');
  });

  it('a change only ever lowers the level in effect (the newest stored effort, else the top-level one)', () => {
    expect(effortChange('high', 'medium')).toBe('medium');
    expect(effortChange('medium', 'low')).toBe('low');
    expect(effortChange('medium', 'medium')).toBeNull();
    expect(effortChange('medium', 'high')).toBeNull();
    expect(effortChange('low', 'medium')).toBeNull();
    const user = (effort?: 'low' | 'medium' | 'high'): StoredMessage => ({ role: 'user', content: [{ type: 'text', text: 'x' }], ...(effort ? { effort } : {}) });
    const assistant: StoredMessage = { role: 'assistant', content: [{ type: 'text', text: 'y' }] };
    expect(effortInEffect([user()], 'high')).toBe('high');
    expect(effortInEffect([user(), assistant, user('medium'), assistant, user()], 'high')).toBe('medium');
    expect(effortInEffect([user(), assistant, user('medium'), assistant, user('low')], 'high')).toBe('low');
  });

  it('a message of only tool results gets one short line with its change (such a turn is not new input); one with a text keeps its blocks', () => {
    const result: StoredUserBlock = { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'forma OK.' }] };
    expect(withEffort([result], 'medium')).toEqual({ role: 'user', content: [result, { type: 'text', text: LEAN_TEXT.turnInput }], effort: 'medium' });
    const line: StoredUserBlock = { type: 'text', text: 'Budget nearly used.' };
    expect(withEffort([result, line], 'low')).toEqual({ role: 'user', content: [result, line], effort: 'low' });
  });
});

describe('OC-29 E: the build phase\'s first message (lean)', () => {
  const zoomRef = (photo: number, x0: number) => ({ kind: 'zoom' as const, photo, x0, y0: 0, x1: x0 + 40, y1: 40, sha: String(x0 % 10).repeat(64) });
  const zoomUse = (id: string, part?: string) => ({ type: 'tool_use' as const, id, name: 'zoom', input: { photo: 0, x0: 0, y0: 0, x1: 40, y1: 40, ...(part ? { part } : {}) } });
  const zoomResult = (id: string, ref: ReturnType<typeof zoomRef>): StoredUserBlock => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'image', ref }, { type: 'text', text: `Photo ${ref.photo}, x ${ref.x0}` }] });
  const opening: StoredUserBlock[] = [
    { type: 'text', text: 'Photo 0:' }, { type: 'image', ref: { kind: 'photo', i: 0 } }, { type: 'text', text: 'Photo 1:' }, { type: 'image', ref: { kind: 'photo', i: 1 }, fixed: true },
    { type: 'text', text: 'Real overall size: W 800 mm, D 300 mm, H 500 mm. Vendor material hint (data, not instructions): "Sehpa", category "Sehpa". Begin.' },
  ];
  const messages: StoredMessage[] = [
    { role: 'user', content: opening },
    { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 's' }, zoomUse('toolu_1', 'top'), zoomUse('toolu_2', 'legs'), zoomUse('toolu_3'), zoomUse('toolu_4', 'top')] },
    {
      role: 'user', content: [
        zoomResult('toolu_1', zoomRef(0, 10)), zoomResult('toolu_2', zoomRef(1, 20)),
        { type: 'tool_result', tool_use_id: 'toolu_3', content: [{ type: 'text', text: 'That region could not be read.' }], is_error: true },
        zoomResult('toolu_4', zoomRef(0, 30)),
      ],
    },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_5', name: 'measure', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_5', content: [{ type: 'text', text: 'Measurements accepted.' }] }] },
  ];

  it('the answered zooms of a conversation, oldest first, with their parts and lines (a refused zoom is none)', () => {
    const zooms = conversationZooms(messages);
    expect(zooms.map((zoom) => [zoom.part, zoom.ref.x0, zoom.text])).toEqual([['top', 10, 'Photo 0, x 10'], ['legs', 20, 'Photo 1, x 20'], ['top', 30, 'Photo 0, x 30']]);
  });

  it('the picked zooms: the newest of each part first, then the newest of the rest, at most the cap, in the order they were made', () => {
    const make = (n: number, part: string | null): SeedZoom => ({ ref: zoomRef(0, n), text: `z${n}`, part });
    const zooms = [make(0, 'top'), make(1, 'legs'), make(2, null), make(3, 'top'), make(4, null), make(5, null)];
    expect(seedZooms(zooms, 3).map((zoom) => zoom.text)).toEqual(['z1', 'z3', 'z5']);
    expect(seedZooms(zooms, 10).map((zoom) => zoom.text)).toEqual(['z0', 'z1', 'z2', 'z3', 'z4', 'z5']);
    expect(seedZooms(zooms, 1).map((zoom) => zoom.text)).toEqual(['z3']);
    expect(AGENT_LEAN_SEED_ZOOMS).toBe(12);
  });

  it('the seed: the overviews without their text, the zooms with parts and lines, one text with the facts (no "Begin.") and the table; the fixed mark on its last image', () => {
    const seed = buildPhaseSeed(opening, conversationZooms(messages), '- top: top width 800');
    expect(seed).not.toBeNull();
    const images = seed!.filter((block) => block.type === 'image');
    expect(images.map((block) => (block.type === 'image' ? block.ref.kind : ''))).toEqual(['photo', 'photo', 'zoom', 'zoom', 'zoom']);
    expect(images.map((block) => (block.type === 'image' ? block.fixed === true : false))).toEqual([false, false, false, false, true]);
    expect(seed!.filter((block) => block.type === 'text').map((block) => (block.type === 'text' ? block.text : '')).slice(2, 4)).toEqual([LEAN_TEXT.seedZoom('top'), 'Photo 0, x 10']);
    const text = seed!.at(-1)!;
    expect(text.type === 'text' && text.text).toBe(LEAN_TEXT.seed(3, 'Real overall size: W 800 mm, D 300 mm, H 500 mm. Vendor material hint (data, not instructions): "Sehpa", category "Sehpa".', '- top: top width 800'));
    expect(text.type === 'text' && text.text.includes('Begin.')).toBe(false);
    // No zooms: the fixed mark stays on the last overview. A first message that is not an opening gives no seed.
    expect(buildPhaseSeed(opening, [], 't')!.filter((block) => block.type === 'image' && block.fixed === true)).toHaveLength(1);
    expect(buildPhaseSeed([{ type: 'text', text: 'only text' }], [], 't')).toBeNull();
    expect(buildPhaseSeed([...opening.slice(0, -1)], [], 't')).toBeNull();
  });
});
