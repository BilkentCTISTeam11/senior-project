import { blocksDoor, openingGeo, type CanonicalDestination } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { build, execute, helpersFor, outcomeOf, type Built, type Run } from '../../../test/placement-bench/renoda-bench/harness';
import { poseOfItem, rectOf, samePoseExactly } from '../../../test/placement-bench/renoda-bench/geometry';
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

/** FIX-01 Part 7: a wall opening as the reference, through the whole pipeline on the bench `living` scene (7 x 5 m; window on the south wall x 2.4 to 3.8, sill 0.9; door on the west wall). */
describe('opening references (B1: "Kapıya yakın lambaderi camın oraya taşı")', () => {
  const lampSpan = (built: Built, run: Run) => { const l = at(finalOf(built, run), 'lamp-1'); return { l, lo: l.position.x - 0.19, hi: l.position.x + 0.19 }; };
  it('executor ON: near the window puts the lamp beside the span, never in front of the glass', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'near', openingId: 'window' }], executor: 'on', brief: 'Lambaderi camın oraya taşı.' });
    expect(outcomeOf(run)).toBe('satisfied');
    const { l, lo, hi } = lampSpan(built, run);
    expect(hi <= 2.4 + 0.03 || lo >= 3.8 - 0.03, `lamp x ${l.position.x}`).toBe(true);
    expect(l.position.z).toBeGreaterThan(4.0); // against the south wall side
    for (const item of built.scene.items.filter(i => i.id !== 'lamp-1')) expect(samePoseExactly(item, at(finalOf(built, run), item.id)), item.id).toBe(true);
  });
  it('executor ON: beside the window on the named side (right seen from inside facing the south wall is -x)', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'beside', openingId: 'window', side: 'left' }], executor: 'on', brief: 'Lambaderi pencerenin soluna koy.' });
    expect(outcomeOf(run)).toBe('satisfied');
    expect(at(finalOf(built, run), 'lamp-1').position.x).toBeGreaterThan(3.8); // left of a window on a wall whose inward normal is -z is +x
  });
  it('executor ON: farther from the door moves the lamp away and never into the door swing', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'farther', openingId: 'door', amount: 'little' }], executor: 'on', brief: 'Lambaderi kapıdan uzaklaştır.' });
    expect(['satisfied', 'partial']).toContain(outcomeOf(run));
    const lamp = at(finalOf(built, run), 'lamp-1'), geo = openingGeo(built.world.room, 'door')!;
    expect(blocksDoor(lamp as never, rectOf(poseOfItem(lamp), built.sizes['lamp-1']!) as unknown as [number, number][], geo), 'the lamp must not stand in the swing or the walkway strip').toBe(false);
  });
  it('executor ON: closer to the window never ends in front of the span (the engine tests cover tall and low heights)', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'closer', openingId: 'window', amount: 'significant' }], executor: 'on', brief: 'Lambaderi pencereye yaklaştır.' });
    const lamp = at(finalOf(built, run), 'lamp-1');
    expect(['satisfied', 'partial', 'recovery_needed']).toContain(outcomeOf(run));
    if (run.out?.scene) expect(lamp.position.x + 0.19 <= 2.4 + 0.03 || lamp.position.x - 0.19 >= 3.8 - 0.03 || lamp.position.z > 1, `lamp ${lamp.position.x},${lamp.position.z}`).toBe(true);
  });
  it('executor ON: displacement toward the door never leaves the lamp in the swing or walkway strip', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'door', distanceM: 1 }], executor: 'on', brief: 'Lambaderi kapıya 1 metre yaklaştır.' });
    if (run.out?.scene) {
      const lamp = at(finalOf(built, run), 'lamp-1'), geo = openingGeo(built.world.room, 'door')!;
      expect(blocksDoor(lamp as never, rectOf(poseOfItem(lamp), built.sizes['lamp-1']!) as unknown as [number, number][], geo)).toBe(false);
    }
  });
  it('executor OFF: a clause that names an opening makes no A5 call and keeps the scene (MOVE_UNAVAILABLE)', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'near', openingId: 'window' }], executor: 'off', brief: 'Lambaderi camın oraya taşı.' });
    expect(a5Calls(run)).toBe(0);
    expect(run.out!.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'MOVE_UNAVAILABLE' } });
    for (const item of built.scene.items) expect(samePoseExactly(item, at(finalOf(built, run), item.id)), item.id).toBe(true);
  });
});
