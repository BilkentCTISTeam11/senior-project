import { afterEach, describe, expect, it } from 'vitest';
import { loadScenes } from './scenes';
import { runScene } from './run';
import { setArm } from './arms';

/** AI-29 step 2: the FULL_ROOM wiring of `arrangeAndSolve` through the real pipeline (scripted FakeAi, no live calls). */
const scene = (id: string) => loadScenes().find((s) => s.id === id)!;
const ids = (r: Awaited<ReturnType<typeof runScene>>) => r.finalScene.items.map((i) => `${i.id}:${i.productId}`).sort();
afterEach(() => setArm('A'));

describe('AI-29 step 2 FULL_ROOM seating groups', () => {
  it('flag off: no seating record at all (byte-identical path)', async () => {
    setArm('A');
    const r = await runScene(scene('b-owner'));
    expect(r.completed).toBe(true);
    expect((r as { seating?: unknown }).seating).toBeUndefined();
  });

  it('flag on: commits a group for b-owner, keeps product ids and counts, adds no BLOCK, replays deterministically', async () => {
    setArm('A');
    const off = await runScene(scene('b-owner'));
    setArm('C');
    const on = await runScene(scene('b-owner')), again = await runScene(scene('b-owner'));
    const seating = (on as { seating?: { outcome: string; committedIds?: string[] } }).seating;
    expect(seating?.outcome).toBe('COMMITTED');
    expect(seating?.committedIds?.length).toBeGreaterThanOrEqual(5);
    expect(on.finalScene.items.map((i) => i.productId).sort()).toEqual(off.finalScene.items.map((i) => i.productId).sort());
    expect(on.measurements.newBlocks).toEqual([]);
    expect(on.measurements.passed).toBe(true);
    expect(JSON.stringify(again.finalScene)).toBe(JSON.stringify(on.finalScene));
    expect(ids(on)).toHaveLength(ids(off).length);
  });

  it('flag on: a room that already has a good layout is kept (ALREADY_GOOD = arm A poses), a bedroom falls back with NO_SEATING', async () => {
    setArm('A');
    const offGood = await runScene(scene('b-inward-door')), offBed = await runScene(scene('b-bedroom'));
    setArm('C');
    const good = await runScene(scene('b-inward-door')), bed = await runScene(scene('b-bedroom'));
    expect((good as { seating?: { outcome: string } }).seating?.outcome).toBe('ALREADY_GOOD');
    expect(JSON.stringify(good.finalScene.items)).toBe(JSON.stringify(offGood.finalScene.items));
    expect((bed as { seating?: { outcome: string; fallbackReason?: string } }).seating).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'NO_SEATING' });
    expect(JSON.stringify(bed.finalScene.items)).toBe(JSON.stringify(offBed.finalScene.items));
  });

  it('generator off (flag on): FULL_ROOM result equals flag off', async () => {
    setArm('A');
    const off = await runScene(scene('b-narrow'));
    setArm('B');
    const b = await runScene(scene('b-narrow'));
    expect((b as { seating?: { outcome: string } }).seating?.outcome).toBe('GENERATOR_OFF');
    expect(JSON.stringify(b.finalScene.items)).toBe(JSON.stringify(off.finalScene.items));
  });

  it('step 3a: a rearrange that falls back with NO_SEATING keeps the ghost fix (arm B poses), flag off unchanged', async () => {
    setArm('B');
    const b = await runScene(scene('a-small-bedroom'));
    setArm('C');
    const c = await runScene(scene('a-small-bedroom'));
    expect((c as { seating?: { fallbackReason?: string } }).seating?.fallbackReason).toBe('NO_SEATING');
    expect(c.completed).toBe(true);
    expect(c.measurements.passed).toBe(true);
    expect(JSON.stringify(c.finalScene.items)).toBe(JSON.stringify(b.finalScene.items));
  });

  it('step 3a dining: rearrange keeps a good input group (INPUT_KEPT, bunched solver result rejected), FULL_ROOM commits a symmetric group', async () => {
    setArm('C');
    const a = await runScene(scene('a-dining-office')), b = await runScene(scene('b-dining-office'));
    type Rec = { outcome: string; group?: string; notes?: string[]; committedRank?: number; gate?: { evaluations: { label: string; score: number }[] } };
    const sa = (a as { seating?: Rec }).seating!, sb = (b as { seating?: Rec }).seating!;
    expect(sa).toMatchObject({ outcome: 'COMMITTED', group: 'dining', committedRank: 0 });
    expect(sa.notes).toContain('INPUT_KEPT');
    const input = new Map(a.inputScene.items.map((i) => [i.id, i]));
    for (const id of ['item-1', 'item-2', 'item-3', 'item-4', 'item-5']) {
      const f = a.finalScene.items.find((i) => i.id === id)!;
      expect(f.position.x).toBeCloseTo(input.get(id)!.position.x, 6);
      expect(f.position.z).toBeCloseTo(input.get(id)!.position.z, 6);
    }
    expect(a.measurements.passed).toBe(true);
    // D3 (owner decision 2026-12-01): the solver now poses chairs at the same partially tucked default as the generator, so today's
    // FULL_ROOM solver result (table centred, 2 + 2 chairs tucked 8 cm) scores 0 like the best candidate and is kept (ALREADY_GOOD).
    // Before, its chairs sat 15 cm under the top (overlap 4 x 2 = 8 points) and the generated candidate (score 0) was committed.
    expect(sb).toMatchObject({ outcome: 'ALREADY_GOOD', group: 'dining', gate: { good: true, evaluations: [{ score: 0 }] } });
    expect(b.measurements.passed).toBe(true);
    expect(b.finalScene.items).toHaveLength(6);
    setArm('A');
    expect((await runScene(scene('a-dining-office')) as { seating?: unknown }).seating).toBeUndefined();
  });
});
