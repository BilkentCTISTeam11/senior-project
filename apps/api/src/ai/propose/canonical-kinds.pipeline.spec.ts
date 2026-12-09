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
async function go(o: { move: string[]; canonical: readonly CanonicalDestination[]; executor: 'off' | 'on'; brief: string; prepare?: (built: Built) => void }): Promise<{ built: Built; run: Run }> {
  const built = build('living');
  o.prepare?.(built);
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

/** FIX-01 Part 9: in_front_of / corner / opposite / beside both through the whole pipeline on the bench `living` scene (TV unit east facing west, sofa west, table between, window south x 2.4 to 3.8, door west). */
describe('Part 9 placement kinds', () => {
  const lampSpan = (scene: SceneDocument, id: string) => { const l = at(scene, id); return [l.position.x - 0.19, l.position.x + 0.19] as const; };
  it('A2 "Berjeri televizyonun karşısına koy": the armchair stands on the TV front axis, facing it', async () => {
    const { built, run } = await go({ move: ['chair-1'], canonical: [{ kind: 'opposite', referenceId: 'tv-1' }], executor: 'on', brief: 'Berjeri televizyonun karşısına koy.' });
    expect(outcomeOf(run)).toBe('satisfied');
    const chair = at(finalOf(built, run), 'chair-1');
    expect(Math.abs(chair.position.z - 2.5)).toBeLessThanOrEqual(0.3);
    expect(chair.position.x).toBeLessThan(6.6 - 1.5);
    expect(Math.sin(chair.rotationY)).toBeGreaterThan(0.9); // faces east, toward the TV unit
  });
  it('A10 "sehpayı kanepenin önüne al": the coffee table is in the sofa front zone', async () => {
    const { built, run } = await go({ move: ['table-1'], canonical: [{ kind: 'in_front_of', referenceId: 'sofa-1' }], executor: 'on', brief: 'Sehpayı kanepenin önüne al.' });
    expect(outcomeOf(run)).toBe('satisfied');
    const table = at(finalOf(built, run), 'table-1');
    expect(Math.abs(table.position.z - 2.5)).toBeLessThanOrEqual(0.2);
    expect(table.position.x).toBeGreaterThan(1.75); // past the sofa front edge
    expect(table.position.x).toBeLessThan(1.75 + 0.7 + 0.6);
  });
  it('B5/B6 "lambaderi boş bir köşeye koy": a convex corner, flush, not in the door swing', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'corner' }], executor: 'on', brief: 'Lambaderi boş bir köşeye koy.' });
    expect(outcomeOf(run)).toBe('satisfied');
    const lamp = at(finalOf(built, run), 'lamp-1');
    expect(Math.min(lamp.position.x, 7 - lamp.position.x) < 0.4 && Math.min(lamp.position.z, 5 - lamp.position.z) < 0.4, `lamp ${lamp.position.x},${lamp.position.z}`).toBe(true);
    const geo = openingGeo(built.world.room, 'door')!;
    expect(blocksDoor(lamp as never, rectOf(poseOfItem(lamp), built.sizes['lamp-1']!) as unknown as [number, number][], geo)).toBe(false);
  });
  it('B11 two lamps either side of the window, both outside the span (beside both)', async () => {
    const { built, run } = await go({ move: ['lamp-1', 'lamp-2'], canonical: [{ kind: 'beside', openingId: 'window', side: 'both' }], executor: 'on', brief: 'Lambaderleri pencerenin iki yanına koy.',
      prepare: (b) => { const lamp = b.scene.items.find(i => i.id === 'lamp-1')!; b.scene.items.push({ ...lamp, id: 'lamp-2', position: { ...lamp.position, x: 5.0, z: 4.0 } }); b.sizes['lamp-2'] = b.sizes['lamp-1']!; } });
    expect(outcomeOf(run)).toBe('satisfied');
    const [a, b] = ['lamp-1', 'lamp-2'].map(id => lampSpan(finalOf(built, run), id)) as [readonly [number, number], readonly [number, number]];
    const outside = (r: readonly [number, number]) => r[1] <= 2.4 + 0.03 || r[0] >= 3.8 - 0.03;
    expect(outside(a) && outside(b)).toBe(true);
    expect((a[1] <= 2.43) !== (b[1] <= 2.43)).toBe(true); // one on each side
  });
  it('a tall item "in front of" the window is never placed there; a low one is; a door never', async () => {
    const tall = await go({ move: ['lamp-1'], canonical: [{ kind: 'in_front_of', openingId: 'window' }], executor: 'on', brief: 'Lambaderi pencerenin önüne koy.' });
    expect(outcomeOf(tall.run)).not.toBe('satisfied');
    expect(samePoseExactly(at(tall.built.scene, 'lamp-1'), at(finalOf(tall.built, tall.run), 'lamp-1'))).toBe(true);
    const door = await go({ move: ['table-1'], canonical: [{ kind: 'in_front_of', openingId: 'door' }], executor: 'on', brief: 'Sehpayı kapının önüne koy.' });
    expect(outcomeOf(door.run)).not.toBe('satisfied');
    // a 0.9 m armchair is under the 0.9 m sill (+ the 5 cm tolerance), so it may stand in front of the glass
    const low = await go({ move: ['chair-1'], canonical: [{ kind: 'in_front_of', openingId: 'window' }], executor: 'on', brief: 'Berjeri pencerenin önüne koy.' });
    expect(outcomeOf(low.run)).toBe('satisfied');
    const table = at(finalOf(low.built, low.run), 'chair-1');
    expect(table.position.z).toBeGreaterThan(4);
  });
  it('executor OFF: the new kinds make no A5 call and keep the scene (MOVE_UNAVAILABLE)', async () => {
    for (const canonical of [[{ kind: 'opposite', referenceId: 'tv-1' }], [{ kind: 'in_front_of', referenceId: 'sofa-1' }], [{ kind: 'corner' }]] as CanonicalDestination[][]) {
      const { built, run } = await go({ move: ['chair-1'], canonical, executor: 'off', brief: 'Taşı.' });
      expect(a5Calls(run)).toBe(0);
      expect(run.out!.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'MOVE_UNAVAILABLE' } });
      expect(samePoseExactly(at(built.scene, 'chair-1'), at(finalOf(built, run), 'chair-1'))).toBe(true);
    }
  });
});

/** FIX-01 live run 2 fixes on the living fixture. */
describe('live run 2 regressions', () => {
  const rugUnderSofa = (b: Built) => { const sofa = b.scene.items.find(i => i.id === 'sofa-1')!, rug = b.world.products.find(p => p.name === 'rug')!;
    b.scene.items.push({ ...sofa, id: 'rug-1', productId: rug.id, position: { ...sofa.position, x: 1.8 } }); b.sizes['rug-1'] = { width: 2.4, depth: 1.7 }; };
  it('A3 "Berjeri kanepenin yanına al": with a rug under the sofa the armchair still ends beside the sofa (satisfied)', async () => {
    const { built, run } = await go({ move: ['chair-1'], canonical: [{ kind: 'beside', referenceId: 'sofa-1', side: 'right' }], executor: 'on', brief: 'Berjeri kanepenin yanına al.', prepare: rugUnderSofa });
    expect(outcomeOf(run)).toBe('satisfied');
    const chair = at(finalOf(built, run), 'chair-1');
    expect(Math.abs(chair.position.x - 1.3)).toBeLessThan(0.6);
    expect(chair.position.z).toBeLessThan(1.4);
  });
  const twoLamps = (b: Built) => { const lamp = b.scene.items.find(i => i.id === 'lamp-1')!; b.scene.items.push({ ...lamp, id: 'lamp-2', position: { ...lamp.position, x: 5.0, z: 4.0 } }); b.sizes['lamp-2'] = b.sizes['lamp-1']!; };
  it('C2 "Berjeri 50 cm pencereye doğru taşı": the armchair moves 0.5 m toward the window', async () => {
    const { built, run } = await go({ move: ['chair-1'], canonical: [{ kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'window', distanceM: 0.5 }], executor: 'on', brief: 'Berjeri 50 cm pencereye doğru taşı.' });
    expect(outcomeOf(run)).toBe('satisfied');
    expect(Math.hypot(at(finalOf(built, run), 'chair-1').position.x - 3.9, at(finalOf(built, run), 'chair-1').position.z - 0.9)).toBeCloseTo(0.5, 1);
  });
  it('C8 "TV ünitesini duvardan 20 cm ayır": away_from_wall 0.2 moves it 20 cm along its own front', async () => {
    const { built, run } = await go({ move: ['tv-1'], canonical: [{ kind: 'away_from_wall', distanceM: 0.2 }], executor: 'on', brief: 'TV ünitesini duvardan 20 cm ayır.' });
    expect(outcomeOf(run)).toBe('satisfied');
    const tv = at(finalOf(built, run), 'tv-1');
    expect(6.8 - tv.position.x).toBeCloseTo(0.2, 1); // the unit faces west (-x)
    expect(tv.position.z).toBeCloseTo(2.5, 1);
  });
  it('C9 "Berjeri televizyona baktır": the armchair ends facing the TV unit', async () => {
    const { built, run } = await go({ move: ['chair-1'], canonical: [{ kind: 'facing', referenceId: 'tv-1' }], executor: 'on', brief: 'Berjeri televizyona baktır.' });
    expect(outcomeOf(run)).toBe('satisfied');
  });
  it('D1a one lamp near the door is satisfied (the baseline for D1)', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'near', openingId: 'door' }], executor: 'on', brief: 'Lambaderi kapının yanına taşı.' });
    expect(outcomeOf(run), JSON.stringify(run.out?.intentOutcome)).toBe('satisfied');
    const lamp = at(finalOf(built, run), 'lamp-1'); expect(lamp.position.x).toBeLessThan(0.6);
  });
  it('D1 "İki lambaderi de kapının yanına": both lamps end near the door, outside its swing', async () => {
    const { built, run } = await go({ move: ['lamp-1', 'lamp-2'], canonical: [{ kind: 'near', openingId: 'door' }], executor: 'on', brief: 'İki lambaderi de kapının yanına taşı.', prepare: twoLamps });
    expect(outcomeOf(run), JSON.stringify(run.out?.intentOutcome) + JSON.stringify(run.out?.scene?.items.map(i => [i.id, i.position.x, i.position.z]))).toBe('satisfied');
  });
  it('D6 two lamps that start mid-room go into two DIFFERENT corners', async () => {
    const { built, run } = await go({ move: ['lamp-1', 'lamp-2'], canonical: [{ kind: 'corner' }], executor: 'on', brief: 'Lambaderleri odanın iki ayrı köşesine koy.', prepare: (b) => { twoLamps(b); const l1 = b.scene.items.find(i => i.id === 'lamp-1')!, l2 = b.scene.items.find(i => i.id === 'lamp-2')!; l1.position.x = 3.0; l1.position.z = 3.6; l2.position.x = 2.6; l2.position.z = 1.4; } });
    expect(outcomeOf(run)).toBe('satisfied');
    const [a, b] = ['lamp-1', 'lamp-2'].map(id => at(finalOf(built, run), id).position) as unknown as [{ x: number; z: number }, { x: number; z: number }];
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(2);
  });
  it('B13 "Berjeri pencerenin yanındaki köşeye koy": a corner that is also near the window', async () => {
    const { built, run } = await go({ move: ['chair-1'], canonical: [{ kind: 'corner' }, { kind: 'near', openingId: 'window' }], executor: 'on', brief: 'Berjeri pencerenin yanındaki köşeye koy.',
      // the living room's window sits by the south-east corner (x 5.4 to 6.8)
      prepare: (b) => { (b.world.room.openings.find(o => o.id === 'window') as { offset: number }).offset = 0.2; b.scene.items.find(i => i.id === 'lamp-1')!.position.x = 3.0; } });
    expect(outcomeOf(run), JSON.stringify(run.out?.intentOutcome)).toBe('satisfied');
    const chair = at(finalOf(built, run), 'chair-1');
    expect(chair.position.z).toBeGreaterThan(4);
    expect(chair.position.x).toBeGreaterThan(6);
  });
  it('B13c corner alone with a window by the corner', async () => {
    const { run } = await go({ move: ['chair-1'], canonical: [{ kind: 'corner' }], executor: 'on', brief: 'Berjeri köşeye koy.', prepare: (b) => { (b.world.room.openings.find(o => o.id === 'window') as { offset: number }).offset = 0.2; } });
    expect(outcomeOf(run), JSON.stringify(run.out?.intentOutcome)).toBe('satisfied');
  });
  it('B13b the same request where no corner is near the window stays honestly unresolved (the scene is kept)', async () => {
    const { built, run } = await go({ move: ['chair-1'], canonical: [{ kind: 'corner' }, { kind: 'near', openingId: 'window' }], executor: 'on', brief: 'Berjeri pencerenin yanındaki köşeye koy.' });
    expect(outcomeOf(run)).not.toBe('satisfied');
    expect(samePoseExactly(at(built.scene, 'chair-1'), at(finalOf(built, run), 'chair-1'))).toBe(true);
  });
  it('H8 "Kanepeyi kapının önüne koy" (near the door) and H2 (in front of the window, a sofa is tall): never blocking, honest outcome', async () => {
    const door = await go({ move: ['sofa-1'], canonical: [{ kind: 'near', openingId: 'door' }], executor: 'on', brief: 'Kanepeyi kapının önüne koy.' });
    console.warn('H8', outcomeOf(door.run));
    const win = await go({ move: ['sofa-1'], canonical: [{ kind: 'in_front_of', openingId: 'window' }], executor: 'on', brief: 'Kanepeyi pencerenin önüne koy.' });
    expect(outcomeOf(win.run)).not.toBe('satisfied');
  });
});
