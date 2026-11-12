import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProposalPipeline } from '../../src/ai/propose/pipeline';
import { loadScenes } from './scenes';
import { runScene } from './run';
import { setArm } from './arms';

/** AI-29 r7: when the rest-solve of a candidate is blocked or loses an item, the next candidate (up to 3 in total) is tried. Real pipeline, scripted FakeAi. */
const scene = (id: string) => loadScenes().find((s) => s.id === id)!;
type Seating = { outcome: string; fallbackReason?: string; committedRank?: number; attempts?: { rank: number; reason?: string }[]; committedIds?: string[] };
const seatingOf = (r: Awaited<ReturnType<typeof runScene>>) => (r as { seating?: Seating }).seating!;

/** Makes the rest-solves of the first `failures` distinct committed groups (identified by the fixed rows) BASELINE_BLOCKED. */
function blockFirst(failures: number) {
  const proto = ProposalPipeline.prototype as unknown as { arrangeAndSolveCore: (...args: unknown[]) => Promise<{ result: { status: string } }> };
  const original = proto.arrangeAndSolveCore;
  const seen: string[] = [];
  const spy = vi.spyOn(proto, 'arrangeAndSolveCore').mockImplementation(async function (this: unknown, ...args: unknown[]) {
    const out = await original.apply(this, args);
    const seating = args[7] as { baseScene?: unknown } | undefined;
    if (!seating?.baseScene) return out; // today's path and the ALREADY_GOOD probe are never touched
    const key = JSON.stringify(args[3]);
    if (!seen.includes(key)) seen.push(key);
    return seen.indexOf(key) < failures ? { ...out, result: { ...out.result, status: 'BASELINE_BLOCKED' } } : out;
  });
  return { spy, groups: seen };
}

afterEach(() => { vi.restoreAllMocks(); setArm('A'); });

describe.each([['rearrange (PLACE_ONLY)', 'a-owner'], ['FULL_ROOM', 'b-owner']])('AI-29 r7 candidate fallback, %s', (_label, id) => {
  it('baseline: the best candidate is committed at rank 1', async () => {
    setArm('C');
    const r = await runScene(scene(id));
    expect(seatingOf(r)).toMatchObject({ outcome: 'COMMITTED', committedRank: 1, attempts: [{ rank: 1 }] });
  });

  it('uses candidate 2 when the rest-solve of candidate 1 is blocked, and records the skipped reason', async () => {
    setArm('C');
    const base = await runScene(scene(id));
    const probe = blockFirst(1);
    const r = await runScene(scene(id));
    const seating = seatingOf(r);
    expect(probe.groups.length).toBeGreaterThanOrEqual(2);
    expect(seating).toMatchObject({ outcome: 'COMMITTED', committedRank: 2 });
    expect(seating.attempts).toEqual([{ rank: 1, reason: 'REST_SOLVE_BASELINE_BLOCKED' }, { rank: 2 }]);
    expect(JSON.stringify(r.finalScene.items)).not.toBe(JSON.stringify(base.finalScene.items));
  });

  it('falls back to today\'s path only after 3 failed candidates (cap 3, reasons recorded)', async () => {
    setArm('A');
    const off = await runScene(scene(id));
    setArm('C');
    const probe = blockFirst(99);
    const r = await runScene(scene(id));
    const seating = seatingOf(r);
    expect(probe.groups.length).toBe(3);
    expect(seating).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'REST_SOLVE_BASELINE_BLOCKED' });
    expect(seating.attempts?.map((a) => a.rank)).toEqual([1, 2, 3]);
    expect(seating.attempts?.every((a) => a.reason === 'REST_SOLVE_BASELINE_BLOCKED')).toBe(true);
    expect(JSON.stringify(r.finalScene.items)).toBe(JSON.stringify(off.finalScene.items));
  });
});
