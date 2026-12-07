import type { CanonicalDestination } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { build, execute, helpersFor, outcomeOf, type Built, type Run } from '../../../test/placement-bench/renoda-bench/harness';
import { samePoseExactly } from '../../../test/placement-bench/renoda-bench/geometry';
import type { Responder } from './__fixtures__/world';

/**
 * FIX-01 Part 6: the whole pipeline (scripted, no paid call) for the kinds only the targeted executor realises. `AI_TARGETED_EXECUTOR` off: the
 * legacy path must not pay for A5 and must keep the scene (MOVE_UNAVAILABLE); on: a turn works, "don't move it, just turn it" is a turn.
 */
async function go(o: { move: string[]; canonical: readonly CanonicalDestination[]; executor: 'off' | 'on'; brief: string }): Promise<{ built: Built; run: Run }> {
  const built = build('living');
  const relations: Responder = request => ({ relations: [{ item: helpersFor(request, built.scene).moved }] });
  const run = await execute({ world: built.world, scene: built.scene, brief: o.brief, moveItemIds: o.move, relations, canonical: o.canonical, userRequest: o.brief, executor: o.executor, hierarchical: 'off' });
  return { built, run };
}
const a5Calls = (run: Run) => run.aiCalls.filter(f => f === 'relations').length;
const finalOf = (built: Built, run: Run): SceneDocument => run.out?.scene ?? built.scene;
const at = (scene: SceneDocument, id: string) => scene.items.find(i => i.id === id)!;
const turnedBy = (built: Built, run: Run, id: string) => { const d = at(finalOf(built, run), id).rotationY - at(built.scene, id).rotationY; return Math.atan2(Math.sin(d), Math.cos(d)); };
afterEach(() => vi.unstubAllEnvs());

const kinds: [string, CanonicalDestination[]][] = [['rotate', [{ kind: 'rotate', deg: 90 }]], ['facing', [{ kind: 'facing', referenceId: 'tv-1' }]],
  ['against_wall', [{ kind: 'against_wall', wallIndex: 0 }]], ['beside', [{ kind: 'beside', referenceId: 'sofa-1', side: 'left' }]]];

describe('executor OFF (the production default): the kinds only the executor can realise', () => {
  it.each(kinds)('%s makes no A5 call, keeps every pose exactly and answers recovery_needed MOVE_UNAVAILABLE', async (_name, canonical) => {
    const { built, run } = await go({ move: ['chair-1'], canonical, executor: 'off', brief: 'Çevir.' });
    expect(a5Calls(run)).toBe(0);
    expect(outcomeOf(run)).toBe('recovery_needed');
    expect(run.out!.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'MOVE_UNAVAILABLE', detail: 'this kind of move is not available on this path' } });
    for (const item of built.scene.items) expect(samePoseExactly(item, at(finalOf(built, run), item.id)), item.id).toBe(true);
  });
});

describe('executor ON: turning', () => {
  it('"yerinden oynatma, sadece 90 derece döndür" turns the chair by 90 degrees and does not move it', async () => {
    const brief = 'Berjeri yerinden oynatma, sadece 90 derece döndür.';
    const { built, run } = await go({ move: ['chair-1'], canonical: [{ kind: 'rotate', deg: 90 }], executor: 'on', brief });
    expect(outcomeOf(run)).toBe('satisfied');
    const before = at(built.scene, 'chair-1'), after = at(finalOf(built, run), 'chair-1');
    expect(after.position.x).toBeCloseTo(before.position.x, 3);
    expect(after.position.z).toBeCloseTo(before.position.z, 3);
    expect(Math.abs(turnedBy(built, run, 'chair-1') - Math.PI / 2)).toBeLessThan(0.02);
    for (const item of built.scene.items.filter(i => i.id !== 'chair-1')) expect(samePoseExactly(item, at(finalOf(built, run), item.id)), item.id).toBe(true);
    // the response reports the turn and does not call a pure turn "unchanged"
    expect(run.out!.intentOutcome?.unchanged).not.toBe(true);
    expect(run.out!.intentOutcome?.items.some(item => item.turnedDeg !== undefined && Math.abs(Math.abs(item.turnedDeg) - 90) < 2)).toBe(true);
  });
  it('the same sentence WITHOUT a turn cue stays a veto, and a NEGATED turn is not a turn', async () => {
    for (const brief of ['Berjeri yerinden oynatma.', 'Berjeri yerinden oynatma, döndürme.', "Don't move it and don't rotate it."]) {
      const { built, run } = await go({ move: ['chair-1'], canonical: [{ kind: 'rotate', deg: 90 }], executor: 'on', brief });
      expect(outcomeOf(run), brief).toBe('recovery_needed');
      expect(run.out!.intentOutcome, brief).toMatchObject({ recovery: { reason: 'PROHIBITED_BY_USER' } });
      expect(samePoseExactly(at(built.scene, 'chair-1'), at(finalOf(built, run), 'chair-1')), brief).toBe(true);
    }
  });
  it('two targets and one rotate: both are turned 90 degrees and nothing else changes (the "ikisini de" card is satisfiable)', async () => {
    const { built, run } = await go({ move: ['chair-1', 'lamp-1'], canonical: [{ kind: 'rotate', deg: 90 }], executor: 'on', brief: 'Berjeri ve lambayı 90 derece döndür.' });
    expect(outcomeOf(run)).toBe('satisfied');
    for (const id of ['chair-1', 'lamp-1']) expect(Math.abs(turnedBy(built, run, id) - Math.PI / 2), id).toBeLessThan(0.02);
    for (const item of built.scene.items.filter(i => !['chair-1', 'lamp-1'].includes(i.id))) expect(samePoseExactly(item, at(finalOf(built, run), item.id)), item.id).toBe(true);
  });
});
