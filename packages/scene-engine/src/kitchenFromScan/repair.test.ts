import { describe, expect, it } from 'vitest';
import type { PlacementIssue } from '../validation';
import { emptyState, type BoxOutcome, type RunBuild } from './assemble';
import { repair } from './repair';

const outcome = (id: string, modules: number[], role = 'cabinet'): BoxOutcome =>
  ({ box: { box: { id }, role }, modules, candidates: 3, reasons: new Set(), startT: 0, scanA: 0, scanB: 0, sumM: 0 }) as unknown as BoxOutcome;
const build = (runId: string, items: string[], outcomes: BoxOutcome[], links: { start?: string; end?: string } = {}): RunBuild =>
  ({ plan: { id: runId, links }, modules: items.map((itemId) => ({ itemId })), outcomes }) as unknown as RunBuild;
const block = (code: string, itemIds: string[], details?: PlacementIssue['details']): PlacementIssue =>
  ({ code, severity: 'BLOCK', itemIds, message: '', ...(details ? { details } : {}) }) as PlacementIssue;

describe('repair', () => {
  const run = () => build('r', ['i0', 'i1', 'i2'], [outcome('a', [0]), outcome('b', [1, 2])]);

  it('RUN_MODULE_OVERLAP removes the later box of the pair', () => {
    const st = emptyState();
    expect(repair([block('RUN_MODULE_OVERLAP', ['i0', 'i1'], { runId: 'r' })], [run()], st)).toBe(true);
    expect([...st.dropped]).toEqual([['b', 'REMOVED_BY_REPAIR']]);
  });

  it('CONFIG_INVALID tries ranked candidates once per pass and removes the box on the third rejection', () => {
    const st = emptyState();
    const live = [run()];
    // Two rejected modules of one box in one pass are still one try.
    expect(repair([block('CONFIG_INVALID', ['i1']), block('CONFIG_INVALID', ['i2'])], live, st)).toBe(true);
    expect(st.retry.get('b')).toBe(1);
    expect(repair([block('CONFIG_INVALID', ['i1'])], live, st)).toBe(true);
    expect(st.retry.get('b')).toBe(2);
    expect(st.dropped.size).toBe(0);
    expect(repair([block('CONFIG_INVALID', ['i1'])], live, st)).toBe(true);
    expect(st.dropped.get('b')).toBe('REMOVED_BY_REPAIR');
  });

  it('a box without alternatives (an oven) is removed on its first CONFIG BLOCK', () => {
    const st = emptyState();
    const live = [build('r', ['i0'], [outcome('o', [0], 'oven')])];
    repair([block('CONFIG_INVALID', ['i0'])], live, st);
    expect(st.dropped.get('o')).toBe('REMOVED_BY_REPAIR');
  });

  it('a corner BLOCK unlinks both ends first, then removes the box on the next', () => {
    const st = emptyState();
    const live = [build('p', ['i0', 'i1'], [outcome('a', [0]), outcome('b', [1])], { end: 'q' }), build('q', [], [], { start: 'p' })];
    expect(repair([block('CORNER_COLLISION', ['i0', 'i1'], { runId: 'p' })], live, st)).toBe(true);
    expect([...st.unlinked].sort()).toEqual(['p|end', 'q|start']);
    expect(st.dropped.size).toBe(0);
    expect(repair([block('CORNER_COLLISION', ['i0', 'i1'], { runId: 'p' })], live, st)).toBe(true);
    expect([...st.dropped.keys()]).toEqual(['b']);
  });

  it('a run-level BLOCK without an item removes the run\'s last box (fallback)', () => {
    const st = emptyState();
    expect(repair([block('RUN_DETACHED', [], { runId: 'r' })], [run()], st)).toBe(true);
    expect([...st.dropped.keys()]).toEqual(['b']);
  });

  it('reports false when there is nothing it can change', () => {
    expect(repair([block('RUN_OVERFLOW', ['elsewhere'])], [run()], emptyState())).toBe(false);
  });
});
