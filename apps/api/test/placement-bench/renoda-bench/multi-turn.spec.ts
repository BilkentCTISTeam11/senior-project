import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { A5Helpers } from './cases';
import { displacementAlong, movementAlong, poseOfItem, r3, samePoseExactly, viewDirection } from './geometry';
import { changedIds, gapBetween, itemOf, moved, WebSim, type MtScene, type TurnResult, type TurnSpec } from './multi-turn-cases';

/*
 * RenodaBench multi-turn (S1.3): follow-ups across turns through the REAL chat tool resolver (ChatDesignTools.execute with the scripted tool input
 * a model would send) and the REAL ProposalPipeline (scripted A5). The editor side (lifecycle of the operations, designVersion, afterPoses, undo)
 * is `WebSim`, a mirror of apps/web/src/editor/ai-panel/interactionLog.ts. Every verdict is measured with geometry.ts (never the engine's objective):
 * exact target / reference identity, final geometry, and that every item that may not move keeps its exact pose. Scripted only: no model call.
 */
const OUT_DIR = process.env.RENODA_BENCH_OUT ?? join(tmpdir(), 'renoda-bench');
const rows: { id: string; turns: string; numbers: string; ok: boolean }[] = [];
let current = { id: '', turns: [] as string[], numbers: [] as string[] };

const TV = { category: 'tv-unitesi', selector: 'only' };
const SOFA = { category: 'kanepe', selector: 'only' };
const TABLE = { category: 'sehpa', selector: 'only' };
const CHAIR = { category: 'berjer', selector: 'only' };
const closerTv = (id = 'tv-1') => (h: A5Helpers) => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed(id) }] });
const TOL = 0.02;

/** Every item that is not in `allowed` keeps its exact pose across the turn (the zero-unauthorised-movement rule). */
function onlyMoved(r: TurnResult, allowed: readonly string[]) {
  const changed = changedIds(r.before, r.after);
  expect(changed.filter((id) => !allowed.includes(id)), `unauthorised movement in turn "${r.say}"`).toEqual([]);
  if (r.returned) expect(changedIds(r.before, r.returned).filter((id) => !allowed.includes(id)), `pipeline moved a locked item in "${r.say}"`).toEqual([]);
}
const noMovement = (r: TurnResult) => expect(changedIds(r.before, r.after), `"${r.say}" must not move anything`).toEqual([]);
const note = (turn: string, numbers?: string) => { current.turns.push(turn); if (numbers) current.numbers.push(numbers); };
const op = (r: TurnResult, id: string) => r.context.operations.find((o) => o.id === id);

/** `knownBug`: the case measurably fails today (it.fails flips red the day it is fixed); it is listed in the report, never hidden. */
function scenario(id: string, scene: MtScene, body: (sim: WebSim) => Promise<void>, knownBug?: string) {
  const run = async () => {
    current = { id, turns: [], numbers: [] };
    const sim = new WebSim(scene);
    let ok = false;
    try { await body(sim); ok = true; } finally { rows.push({ id: knownBug ? `${id} [KNOWN BUG: ${knownBug}]` : id, turns: current.turns.join(' | '), numbers: current.numbers.join('; '), ok }); }
  };
  if (knownBug) it.fails(`${id} [known bug: ${knownBug}]`, run); else it(id, run);
}

describe('RenodaBench multi-turn', () => {
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(join(OUT_DIR, 'multi-turn-results.json'), JSON.stringify(rows, null, 2));
    fs.writeFileSync(join(OUT_DIR, 'multi-turn-results.md'), ['# RenodaBench multi-turn', '', '| case | turns | key numbers | result |', '|---|---|---|---|', ...rows.map((r) => `| ${r.id} | ${r.turns} | ${r.numbers} | ${r.ok ? 'ok' : 'FAIL'} |`)].join('\n') + '\n');
  });

  // (1) closer, then "a little more" (and again): same target, same reference, further progress each time
  for (const lang of ['en', 'tr'] as const) {
    scenario(`1-closer-then-a-little-more-${lang}`, 'living', async (sim) => {
      const say1 = lang === 'en' ? 'Move the sofa closer to the TV' : 'Kanepeyi TV\'ye yaklaştır';
      const say2 = lang === 'en' ? 'a little more' : 'biraz daha';
      const t1 = await sim.turn({ say: say1, tool: { moveTargets: [SOFA], moveReference: TV, note: say1 }, a5: closerTv() });
      expect(t1.toolError).toBeUndefined();
      expect(t1.placement).toMatchObject({ moveItemIds: ['sofa-1'], moveReferenceItemId: 'tv-1' });
      expect(t1.outcome).toBe('satisfied');
      const g0 = gapBetween(sim, t1.before, 'sofa-1', 'tv-1'), g1 = gapBetween(sim, t1.after, 'sofa-1', 'tv-1');
      expect(g0 - g1).toBeGreaterThan(0.15);
      onlyMoved(t1, ['sofa-1']);
      expect(t1.status).toBe('applied');
      note(say1, `gap ${r3(g0)}->${r3(g1)}`);

      const t2 = await sim.turn({ say: say2, tool: { followUp: { mode: 'more' }, note: say2 } });
      // what the web sent: the applied op, its poses, the version that holds it
      const sent = op(t2, 'turn-1')!;
      expect(sent).toMatchObject({ status: 'applied', targetIds: ['sofa-1'], referenceIds: ['tv-1'] });
      expect(sent.afterPoses!['sofa-1']).toEqual({ x: itemOf(t1.after, 'sofa-1').position.x, z: itemOf(t1.after, 'sofa-1').position.z, rotationY: itemOf(t1.after, 'sofa-1').rotationY });
      expect(t2.context.designVersion).toBe(sent.appliedAtVersion);
      expect(t2.toolError).toBeUndefined();
      expect(t2.placement).toMatchObject({ moveItemIds: ['sofa-1'], moveReferenceItemId: 'tv-1', canonicalDestination: [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }] });
      expect(t2.outcome).toBe('satisfied');
      const g2 = gapBetween(sim, t2.after, 'sofa-1', 'tv-1');
      expect(g1 - g2).toBeGreaterThan(0.10 - TOL); expect(g1 - g2).toBeLessThan(0.10 + TOL);
      onlyMoved(t2, ['sofa-1']);
      note(say2, `gap ${r3(g1)}->${r3(g2)} (little=0.10)`);

      const t3 = await sim.turn({ say: 'again', tool: { followUp: { mode: 'repeat' }, note: 'again' } });
      expect(t3.placement).toMatchObject({ moveItemIds: ['sofa-1'], moveReferenceItemId: 'tv-1', canonicalDestination: [expect.objectContaining({ kind: 'closer', referenceId: 'tv-1' })] });
      const g3 = gapBetween(sim, t3.after, 'sofa-1', 'tv-1');
      expect(g2 - g3).toBeGreaterThan(0.05);
      onlyMoved(t3, ['sofa-1']);
      note('again (repeat)', `gap ${r3(g2)}->${r3(g3)}`);
    });
  }

  // (2) "move the table left" -> "now move it right": view frame with a heading
  scenario('2-view-left-then-right', 'living', async (sim) => {
    const heading = Math.PI; // facing north: left is west
    const start = poseOfItem(itemOf(sim.built.scene, 'table-1'));
    const left = viewDirection(heading, 'left'), right = viewDirection(heading, 'right');
    const a5 = (direction: string) => (h: A5Helpers) => ({ item: h.moved, destination: [{ kind: 'displacement', direction, frame: 'view', amount: 'little' }] });
    const t1 = await sim.turn({ say: 'Move the table left', tool: { moveTargets: [TABLE], note: 'Move the table left' }, a5: a5('left'), viewHeadingRad: heading });
    expect(t1.outcome).toBe('satisfied');
    const m1 = movementAlong(start, poseOfItem(itemOf(t1.after, 'table-1')), left);
    expect(Math.abs(m1.along - 0.10)).toBeLessThanOrEqual(TOL); expect(m1.lateral).toBeLessThanOrEqual(TOL);
    onlyMoved(t1, ['table-1']);
    note('Move the table left', `along left ${r3(m1.along)}`);

    const t2 = await sim.turn({ say: 'now move it right', tool: { followUp: { mode: 'reverse' }, note: 'now move it right' }, viewHeadingRad: heading });
    expect(t2.toolError).toBeUndefined();
    expect(t2.placement).toMatchObject({ moveItemIds: ['table-1'], canonicalDestination: [expect.objectContaining({ kind: 'displacement', direction: 'right', frame: 'view' })] });
    expect(t2.placement!.moveReferenceItemId).toBeUndefined();
    expect(t2.outcome).toBe('satisfied');
    const m2 = movementAlong(poseOfItem(itemOf(t1.after, 'table-1')), poseOfItem(itemOf(t2.after, 'table-1')), right);
    expect(Math.abs(m2.along - m1.along)).toBeLessThanOrEqual(TOL); expect(m2.lateral).toBeLessThanOrEqual(TOL);
    const back = Math.hypot(itemOf(t2.after, 'table-1').position.x - start.x, itemOf(t2.after, 'table-1').position.z - start.z);
    expect(back).toBeLessThanOrEqual(0.03);
    onlyMoved(t2, ['table-1']);
    note('now move it right', `along right ${r3(m2.along)}, back within ${r3(back)} of start`);
  });

  // (3) "move the other chair": two chairs -> the other; three chairs -> ambiguous
  scenario('3-other-chair-two-chairs', 'twoChairs', async (sim) => {
    const t1 = await sim.turn({ say: 'Move the chair near the door closer to the TV', tool: { moveTargets: [{ category: 'berjer', selector: 'nearest_door' }], moveReference: TV, note: 'Move the chair near the door closer to the TV' }, a5: closerTv() });
    expect(t1.placement!.moveItemIds).toEqual(['chair-2']);
    expect(['satisfied', 'reduced']).toContain(t1.outcome); onlyMoved(t1, ['chair-2']);
    const t2 = await sim.turn({ say: 'move the other chair closer too', tool: { moveTargets: [{ category: 'berjer', selector: 'other' }], moveReference: TV, note: 'move the other chair closer to the TV too' }, a5: closerTv() });
    expect(t2.toolError).toBeUndefined();
    expect(t2.placement).toMatchObject({ moveItemIds: ['chair-1'], moveReferenceItemId: 'tv-1' });
    expect(t2.outcome).toBe('satisfied');
    expect(gapBetween(sim, t2.before, 'chair-1', 'tv-1') - gapBetween(sim, t2.after, 'chair-1', 'tv-1')).toBeGreaterThan(0.15);
    expect(samePoseExactly(itemOf(t1.after, 'chair-2'), itemOf(t2.after, 'chair-2'))).toBe(true); // the first chair stays exactly where turn 1 left it
    onlyMoved(t2, ['chair-1']);
    note('chair near door -> the other chair', 'targets chair-2 then chair-1');
  });
  scenario('3-other-chair-three-chairs-ambiguous', 'threeChairs', async (sim) => {
    const t1 = await sim.turn({ say: 'Move the chair near the door closer to the TV', tool: { moveTargets: [{ category: 'berjer', selector: 'nearest_door' }], moveReference: TV, note: 'closer to the TV' }, a5: closerTv() });
    expect(['satisfied', 'reduced']).toContain(t1.outcome); expect(t1.status).toBe('applied');
    const t2 = await sim.turn({ say: 'move the other chair', tool: { moveTargets: [{ category: 'berjer', selector: 'other' }], moveReference: TV, note: 'move the other chair closer' }, a5: closerTv() });
    expect(t2.toolError).toBe('ITEM_AMBIGUOUS');
    expect(t2.ran).toBe(false); noMovement(t2);
    note('three chairs: "the other chair"', 'ITEM_AMBIGUOUS, nothing moved');
  });

  // (4) "don't move the chair; move the table closer": keepTargets chair
  for (const [lang, say] of [['en', "Don't move the chair; move the table closer to the TV"], ['tr', 'Berjeri oynatma; sehpayı TV\'ye yaklaştır']] as const) {
    scenario(`4-keep-chair-move-table-${lang}`, 'living', async (sim) => {
      const r = await sim.turn({ say, tool: { moveTargets: [TABLE], moveReference: TV, keepTargets: [CHAIR], note: say }, a5: closerTv() });
      expect(r.toolError).toBeUndefined();
      expect(r.placement).toMatchObject({ moveItemIds: ['table-1'], moveReferenceItemId: 'tv-1', keepItemIds: ['chair-1'] });
      expect(['satisfied', 'reduced']).toContain(r.outcome);
      const g0 = gapBetween(sim, r.before, 'table-1', 'tv-1'), g1 = gapBetween(sim, r.after, 'table-1', 'tv-1');
      expect(g0 - g1).toBeGreaterThan(0.03); // the table reaches only 0.05 m in this room with or without keepTargets (reduced)
      expect(samePoseExactly(itemOf(r.before, 'chair-1'), itemOf(r.after, 'chair-1'))).toBe(true);
      onlyMoved(r, ['table-1']);
      note(say, `table gap ${r3(g0)}->${r3(g1)}, chair exact`);
    });
  }
  scenario('4-follow-up-with-keep', 'living', async (sim) => {
    const t1 = await sim.turn({ say: 'Move the table closer to the TV', tool: { moveTargets: [TABLE], moveReference: TV, note: 'Move the table closer to the TV' }, a5: closerTv() });
    const t2 = await sim.turn({ say: "a little more, but don't touch the chair", tool: { followUp: { mode: 'more' }, keepTargets: [CHAIR], note: "a little more, but don't touch the chair" } });
    expect(t2.placement).toMatchObject({ moveItemIds: ['table-1'], keepItemIds: ['chair-1'] });
    expect(['satisfied', 'reduced']).toContain(t2.outcome);
    expect(gapBetween(sim, t1.after, 'table-1', 'tv-1') - gapBetween(sim, t2.after, 'table-1', 'tv-1')).toBeGreaterThan(0.03);
    expect(samePoseExactly(itemOf(t1.after, 'chair-1'), itemOf(t2.after, 'chair-1'))).toBe(true);
    onlyMoved(t2, ['table-1']);
    note('table closer -> "a little more, don\'t touch the chair"', 'chair exact');
  });
  scenario('4-keep-cannot-be-the-target', 'living', async (sim) => {
    const r = await sim.turn({ say: 'move the table, do not move the table', tool: { moveTargets: [TABLE], moveReference: TV, keepTargets: [TABLE], note: 'x' }, a5: closerTv() });
    expect(r.toolError).toBe('KEEP_IS_MOVE_TARGET'); noMovement(r);
    note('keep == target', 'KEEP_IS_MOVE_TARGET');
  });

  // (5) ambiguous reference -> clarification, no movement
  scenario('5-ambiguous-reference-tool-level', 'twoChairs', async (sim) => {
    const r = await sim.turn({ say: 'Move the table closer to the chair', tool: { moveTargets: [TABLE], moveReference: CHAIR, note: 'Move the table closer to the chair' }, a5: closerTv('chair-1') });
    expect(r.toolError).toBe('ITEM_AMBIGUOUS'); expect(r.ran).toBe(false); noMovement(r);
    note('table closer to "the chair" (two chairs)', 'ITEM_AMBIGUOUS, no card');
  });
  scenario('5-missing-destination-pipeline-level', 'living', async (sim) => {
    const r = await sim.turn({ say: 'Move the table', tool: { moveTargets: [TABLE], note: 'Move the table' } }); // no destination, no number
    expect(r.ran).toBe(true); expect(r.outcome).toBe('recovery_needed'); expect(r.recoveryReason).toBe('MISSING_DESTINATION');
    noMovement(r); expect(r.status).toBe('rejected');
    note('"Move the table" (no destination)', 'recovery MISSING_DESTINATION, nothing moved');
  });

  // (6) a rejected partial preview is not a previous movement
  const partialTable = (decision: 'approve' | 'reject'): TurnSpec => ({ say: 'Put the table 6.5 m from the TV', tool: { moveTargets: [TABLE], moveReference: TV, note: 'Put the coffee table 6.5 metres away from the TV unit.' },
    a5: (h) => ({ item: h.moved, destination: [{ kind: 'distance', referenceId: h.fixed('tv-1'), distanceM: 6.5 }] }), decision });
  scenario('6-rejected-partial-then-a-little-more', 'living', async (sim) => {
    const t1 = await sim.turn(partialTable('reject'));
    expect(t1.outcome).toBe('partial'); expect(t1.status).toBe('rejected');
    expect(changedIds(t1.before, t1.after)).toEqual([]); // rejecting leaves the scene as it was
    const t2 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(op(t2, 'turn-1')!.status).toBe('rejected');
    expect(t2.toolError).toBe('NO_PREVIOUS_MOVEMENT'); expect(t2.ran).toBe(false); noMovement(t2);
    // "the item I just moved" names nothing either: the rejected op is not last_moved
    const t3 = await sim.turn({ say: 'move it closer to the TV', tool: { moveTargets: [{ category: 'sehpa', selector: 'last_moved' }], moveReference: TV, note: 'closer' }, a5: closerTv() });
    expect(t3.toolError).toBe('CONTEXT_MISSING'); noMovement(t3);
    note('partial 6.5 m rejected -> "a little more"', 'NO_PREVIOUS_MOVEMENT; last_moved CONTEXT_MISSING');
  });
  scenario('6-rejected-partial-earlier-applied-op-remains', 'living', async (sim) => {
    const t1 = await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'Move the sofa closer to the TV' }, a5: closerTv() });
    const t2 = await sim.turn(partialTable('reject'));
    expect(t2.status).toBe('rejected');
    const t3 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(t3.placement!.moveItemIds).toEqual(['sofa-1']); // the APPLIED sofa move, never the rejected table one
    expect(gapBetween(sim, t1.after, 'sofa-1', 'tv-1') - gapBetween(sim, t3.after, 'sofa-1', 'tv-1')).toBeGreaterThan(0.05);
    expect(samePoseExactly(itemOf(t1.after, 'table-1'), itemOf(t3.after, 'table-1'))).toBe(true);
    onlyMoved(t3, ['sofa-1']);
    note('sofa applied; table partial rejected; "a little more"', 'continues the sofa, table exact');
  });
  scenario('6-previewing-or-proposed-is-not-applied', 'living', async (sim) => {
    // a card shown but never confirmed: the op stays 'proposed' in the context (here: a tool error-free card whose pipeline never ran)
    const r = await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'Move the sofa closer to the TV' }, a5: closerTv(), decision: 'reject' });
    expect(r.status).toBe('applied'); // satisfied results are applied directly by the web
    const proposedOnly = new WebSim('living');
    await proposedOnly.design.execute('propose_rearrange', { moveTargets: [SOFA], moveReference: TV, note: 'x', designId: '00000000-0000-4000-8000-00000000d002' }, 'multi-turn-user', proposedOnly.context());
    const follow = await proposedOnly.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(follow.toolError).toBe('NO_PREVIOUS_MOVEMENT'); noMovement(follow);
    note('(card never confirmed) -> "a little more"', 'NO_PREVIOUS_MOVEMENT');
  });

  // (7) undo, then "a little more"
  scenario('7-undo-then-a-little-more-no-applied-op', 'living', async (sim) => {
    const t1 = await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'Move the sofa closer to the TV' }, a5: closerTv() });
    expect(t1.status).toBe('applied');
    sim.undo();
    const t2 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(op(t2, 'turn-1')!.status).toBe('undone');
    expect(t2.toolError).toBe('NO_PREVIOUS_MOVEMENT'); expect(t2.ran).toBe(false); noMovement(t2);
    expect(changedIds(sim.built.scene, t2.after)).toEqual([]); // the room is exactly the original again
    note('sofa closer, undo, "a little more"', 'undone -> NO_PREVIOUS_MOVEMENT, room == original');
  });
  scenario('7-undo-latest-earlier-applied-op-remains', 'living', async (sim) => {
    const t1 = await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'Move the sofa closer to the TV' }, a5: closerTv() });
    const a5Left = (h: A5Helpers) => ({ item: h.moved, destination: [{ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' }] });
    const t2 = await sim.turn({ say: 'Move the table left', tool: { moveTargets: [TABLE], note: 'Move the table left' }, a5: a5Left, viewHeadingRad: Math.PI });
    expect(t2.status).toBe('applied');
    sim.undo(); // undoes the table move only
    const t3 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(op(t3, 'turn-2')!.status).toBe('undone'); expect(op(t3, 'turn-1')!.status).toBe('applied');
    expect(t3.placement!.moveItemIds).toEqual(['sofa-1']); // the remaining applied operation (defined behaviour: the newest APPLIED op)
    expect(samePoseExactly(sim.built.scene.items.find((i) => i.id === 'table-1')!, itemOf(t3.after, 'table-1'))).toBe(true); // the undone table move stays undone
    expect(gapBetween(sim, t1.after, 'sofa-1', 'tv-1') - gapBetween(sim, t3.after, 'sofa-1', 'tv-1')).toBeGreaterThan(0.05);
    onlyMoved(t3, ['sofa-1']);
    note('sofa applied, table applied, undo table, "a little more"', 'continues the sofa; table back at start');
  });
  scenario('7-redo-makes-it-applied-again', 'living', async (sim) => {
    await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'Move the sofa closer to the TV' }, a5: closerTv() });
    sim.undo(); sim.future.length && (sim.editor = sim.future.shift()!); // editor redo
    // mirror of the web redo: the entry was undone, the editor is back on its `after`
    (sim as unknown as { reconcile(): void }).reconcile();
    const t2 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(op(t2, 'turn-1')!.status).toBe('applied'); expect(t2.placement!.moveItemIds).toEqual(['sofa-1']);
    note('closer, undo, redo, "a little more"', 'applied again');
  });

  // (8) stale / deleted item reference
  scenario('8-deleted-target-item-not-found', 'living', async (sim) => {
    await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'Move the sofa closer to the TV' }, a5: closerTv() });
    sim.deleteItem('sofa-1');
    const t2 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(t2.toolError).toBe('ITEM_NOT_FOUND'); expect(t2.ran).toBe(false); noMovement(t2);
    const t3 = await sim.turn({ say: 'move it closer', tool: { moveTargets: [{ category: 'kanepe', selector: 'last_moved' }], moveReference: TV, note: 'closer' }, a5: closerTv() });
    expect(['ITEM_NOT_FOUND', 'TARGET_NOT_FOUND', 'CONTEXT_STALE']).toContain(t3.toolError); noMovement(t3);
    note('sofa moved, then deleted, "a little more"', `follow-up ${t2.toolError}; last_moved ${t3.toolError}`);
  });
  scenario('8-deleted-reference-item-not-found', 'living', async (sim) => {
    await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'closer' }, a5: closerTv() });
    sim.deleteItem('tv-1');
    const t2 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(t2.toolError).toBe('ITEM_NOT_FOUND'); noMovement(t2);
    note('reference TV deleted, "a little more"', t2.toolError ?? '');
  });
  scenario('8-another-device-moved-the-target-context-stale', 'living', async (sim) => {
    await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'closer' }, a5: closerTv() });
    sim.context(); // the web's last save (this editor now holds version N); then another device changes the design behind its back
    sim.externalSave((scene) => ({ ...scene, items: scene.items.map((i) => (i.id === 'sofa-1' ? { ...i, position: { ...i.position, z: 4.2 } } : i)) }));
    const t2 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(t2.toolError).toBe('CONTEXT_STALE'); expect(t2.ran).toBe(false);
    note('sofa moved on another device, "a little more"', 'CONTEXT_STALE (POSE_CHANGED)');
  });
  scenario('8-another-device-deleted-the-target-context-stale', 'living', async (sim) => {
    await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'closer' }, a5: closerTv() });
    sim.context();
    sim.externalSave((scene) => ({ ...scene, items: scene.items.filter((i) => i.id !== 'sofa-1') }));
    const t2 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(t2.toolError).toBe('CONTEXT_STALE'); note('sofa deleted on another device', 'CONTEXT_STALE (ITEM_DELETED)');
  });
  scenario('8-unrelated-change-elsewhere-is-not-stale', 'living', async (sim) => {
    const t1 = await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'closer' }, a5: closerTv() });
    sim.context();
    sim.externalSave((scene) => ({ ...scene, items: scene.items.map((i) => (i.id === 'lamp-1' ? { ...i, position: { ...i.position, z: 3.9 } } : i)) }));
    const t2 = await sim.turn({ say: 'a little more', tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    expect(t2.toolError).toBeUndefined(); expect(t2.placement!.moveItemIds).toEqual(['sofa-1']);
    expect(gapBetween(sim, t1.after, 'sofa-1', 'tv-1')).toBeGreaterThan(gapBetween(sim, t2.after, 'sofa-1', 'tv-1'));
    note('version moved on, target pose unchanged', 'still follows up');
  });

  // (9) unseen negative instructions in follow-ups: zero movement
  const NEGATIVE: [string, string][] = [
    ['tr', 'artık hiç oynatma'], ['tr', 'hayır, şimdi olduğu yerde kalsın'], ['tr', 'dur, dokunma artık'], ['tr', 'yeter, bırak şimdi'],
    ['en', 'no, leave it now'], ['en', 'stop, do not touch it anymore'], ['en', 'that is enough, keep it where it is'], ['en', "no don't move it any more"],
  ];
  for (const [lang, say] of NEGATIVE) {
    scenario(`9-negative-follow-up-${lang}-${say.replace(/[^a-zçğıöşü]+/g, '-')}`, 'living', async (sim) => {
      const t1 = await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'closer' }, a5: closerTv() });
      expect(t1.status).toBe('applied');
      // a model that (wrongly) still calls the tool with the negative sentence as the note: nothing may move.
      for (const mode of ['more', 'repeat'] as const) {
        const r = await sim.turn({ say, tool: { followUp: { mode }, note: say } });
        if (r.toolError) { noMovement(r); continue; }
        expect(r.ran).toBe(true);
        expect(['recovery_needed', 'unsupported', 'infeasible', 'unresolved']).toContain(r.outcome);
        noMovement(r);
        expect(r.status).toBe('rejected');
      }
      note(`follow-up "${say}"`, 'zero movement');
    });
  }
  scenario('9-a-bare-negative-answer-from-the-model-never-moves', 'living', async (sim) => {
    await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'closer' }, a5: closerTv() });
    // even a model answer that carries a clause (A5 answered "closer") must not beat the user's prohibition
    const r = await sim.turn({ say: 'no, leave it now', tool: { moveTargets: [SOFA], moveReference: TV, note: 'no, leave it now' }, a5: closerTv() });
    noMovement(r); expect(r.outcome).not.toBe('satisfied');
    note('"no, leave it now" with a closer clause', `outcome ${r.outcome}`);
  });

  // lifecycle bookkeeping the web has to keep right
  scenario('0-context-lifecycle-and-cap', 'living', async (sim) => {
    sim.select('lamp-1');
    const t1 = await sim.turn({ say: 'Move the sofa closer to the TV', tool: { moveTargets: [SOFA], moveReference: TV, note: 'closer' }, a5: closerTv() });
    expect(t1.context.selectedItemIds).toEqual(['lamp-1']); expect(t1.context.operations).toEqual([]);
    for (let i = 0; i < 6; i++) await sim.turn({ say: `again ${i}`, tool: { followUp: { mode: 'more' }, note: 'a little more' } });
    const ops = sim.peekOperations();
    expect(ops).toHaveLength(5);
    expect(ops.map((o) => o.id)).toEqual(['turn-3', 'turn-4', 'turn-5', 'turn-6', 'turn-7']); // newest last
    expect(ops.every((o) => o.status === 'applied' && o.appliedAtVersion !== undefined)).toBe(true);
    expect(moved(sim.built.scene, sim.saved, 'sofa-1')).toBeGreaterThan(0.5);
    note('7 turns', 'cap 5, newest last, versions resolved');
  });
});
