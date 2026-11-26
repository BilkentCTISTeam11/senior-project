import { afterEach, describe, expect, it } from 'vitest';
import { loadScenes } from './scenes';
import { runScene } from './run';
import { setArm } from './arms';

/** AI-29 step 3c: bedroom input-vs-result gate through the real pipeline (scripted FakeAi, no live calls). */
const scene = (id: string) => loadScenes().find((s) => s.id === id)!;
type Evaluation = { valid: boolean; score: number; costs: Record<string, number> };
type Seating = { outcome: string; notes?: string[]; bedroom?: { committed: string; margin: number; evaluations: Evaluation[] } };
const seatingOf = (r: Awaited<ReturnType<typeof runScene>>) => (r as unknown as { seating?: Seating }).seating;
const poses = (items: { id: string; position: { x: number; z: number }; rotationY: number }[]) => items.map((i) => [i.id, i.position.x, i.position.z, i.rotationY]);
afterEach(() => setArm('A'));

describe('AI-29 step 3c bedroom gate', () => {
  it('a-bedroom: the cheaper input layout is kept (poses unchanged, INPUT_KEPT), per-term costs in the trace', async () => {
    setArm('C');
    const r = await runScene(scene('a-bedroom'));
    const s = seatingOf(r)!;
    expect(s.bedroom!.committed).toBe('input');
    expect(s.notes).toContain('INPUT_KEPT');
    // the bench redacts the `label` key in captured traces: the order is input, then solver
    const [input, solver] = s.bedroom!.evaluations as [Evaluation, Evaluation];
    expect(input.valid).toBe(true);
    expect(input.score).toBeLessThanOrEqual(solver.score + s.bedroom!.margin);
    expect(Object.keys(input.costs)).toContain('doorCrowd');
    expect(poses(r.finalScene.items)).toEqual(poses(r.inputScene.items));
    expect(r.measurements.passed).toBe(true);
  }, 20_000);
  it('a-small-bedroom: the solver result stays (input is worse by more than the margin)', async () => {
    setArm('C');
    const r = await runScene(scene('a-small-bedroom'));
    expect(seatingOf(r)!.bedroom!.committed).toBe('solver');
    setArm('B');
    const b = await runScene(scene('a-small-bedroom'));
    expect(poses(r.finalScene.items)).toEqual(poses(b.finalScene.items));
  }, 20_000);
  it('flag off has no bedroom trace; from-scratch bedrooms are not gated', async () => {
    setArm('A');
    expect(seatingOf(await runScene(scene('a-bedroom')))).toBeUndefined();
    setArm('C');
    expect(seatingOf(await runScene(scene('b-bedroom')))?.bedroom).toBeUndefined();
  }, 20_000);
});
