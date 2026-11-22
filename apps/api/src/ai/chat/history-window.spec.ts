import { describe, expect, it } from 'vitest';
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';
import { completeToolHistory, fitHistory, omittedNote, splitTurns, usableRows } from './history-window';

const user = (value: string): MessageParam => ({ role: 'user', content: [{ type: 'text', text: value }] });
const answer = (value: string): MessageParam => ({ role: 'assistant', content: [{ type: 'text', text: value }] });
const use = (id: string): MessageParam => ({ role: 'assistant', content: [{ type: 'tool_use', id, name: 'search_products', input: {} }] });
const result = (id: string, size = 10): MessageParam => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'r'.repeat(size) }] });
/** One turn with `rounds` tool rounds. */
const turn = (n: number, rounds = 0, size = 10): MessageParam[] => [user(`soru ${n}`), ...Array.from({ length: rounds }, (_, r) => [use(`t${n}-${r}`), result(`t${n}-${r}`, size)]).flat(), answer(`cevap ${n}`)];

describe('history window', () => {
  it('keeps a short conversation untouched and adds no note', () => {
    const messages = [...turn(1, 2), ...turn(2)];
    const fitted = fitHistory(messages);
    expect(fitted.messages).toEqual(messages); expect(fitted.omittedTurns).toBe(0); expect(omittedNote(fitted)).toBeNull();
  });
  it('drops only whole oldest turns: every kept message list starts with a user text and keeps tool pairs valid', () => {
    const messages = Array.from({ length: 30 }, (_, n) => turn(n, 2)).flat();
    const fitted = fitHistory(messages, { maxMessages: 40, quantum: 1 });
    expect(fitted.messages.length).toBeLessThanOrEqual(40); expect(fitted.messages[0]).toEqual(user(`soru ${fitted.omittedTurns}`));
    expect(completeToolHistory(fitted.messages)).toBe(true);
    expect(fitted.messages.at(-1)).toEqual(answer('cevap 29'));
  });
  it('never drops the current turn, even when it alone is over budget', () => {
    const messages = [...turn(0, 1), ...turn(1, 1), user('şimdi'), use('big'), result('big', 5000)];
    const fitted = fitHistory(messages, { maxChars: 1000, quantum: 1 });
    expect(fitted.messages).toEqual(messages.slice(-3)); expect(fitted.omittedTurns).toBe(2);
  });
  it('trims by size as well as by count', () => {
    const messages = Array.from({ length: 10 }, (_, n) => turn(n, 1, 3000)).flat();
    const fitted = fitHistory(messages, { maxChars: 20_000, quantum: 1 });
    expect(JSON.stringify(fitted.messages).length).toBeLessThan(21_000); expect(fitted.omittedTurns).toBeGreaterThan(0);
  });
  it('moves the cut in steps of the quantum so the prompt prefix survives consecutive turns', () => {
    const starts = new Set<number>();
    for (let n = 25; n < 40; n += 1) starts.add(fitHistory(Array.from({ length: n }, (_, i) => turn(i)).flat(), { maxMessages: 40, quantum: 8 }).omittedTurns);
    expect(starts.size).toBeLessThanOrEqual(3);
    for (const cut of starts) expect(cut % 8 === 0 || cut === 0).toBe(true);
  });
  it('lists what the user asked in the omitted turns, shortened and bounded', () => {
    const messages = [user('a'.repeat(400)), answer('x'), ...Array.from({ length: 60 }, (_, n) => turn(n)).flat()];
    const fitted = fitHistory(messages, { maxMessages: 20, quantum: 1 });
    const note = omittedNote(fitted)!;
    expect(note).toContain(`first ${fitted.omittedTurns} turn(s)`); expect(fitted.omittedRequests.length).toBeLessThanOrEqual(12);
    expect(fitted.omittedRequests.every((text) => text.length <= 140)).toBe(true);
    expect(note).toContain(fitted.omittedRequests.at(-1)!); expect(fitted.omittedRequests.at(-1)).toMatch(/^soru \d+$/);
  });
  it('skips a crashed turn (unmatched tool_use) but keeps every complete turn', () => {
    const crashed = [user('çöken'), use('lost')];
    const rows = [...turn(0, 1), ...crashed, ...turn(2, 1)].map((m) => ({ role: m.role, content: m.content }));
    const kept = usableRows(rows);
    expect(kept).toHaveLength(turn(0, 1).length + turn(2, 1).length); expect(JSON.stringify(kept)).not.toContain('lost');
    expect(completeToolHistory(kept)).toBe(true);
  });
  it('splits turns at real user text only and drops rows before the first one', () => {
    const rows = [result('orphan'), ...turn(0, 1), ...turn(1)].map((m) => ({ role: m.role, content: m.content }));
    const turns = splitTurns(rows);
    expect(turns).toHaveLength(2); expect(turns[0]).toHaveLength(4);
  });
});
