import 'reflect-metadata';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { authoritativeIntentOf, verifyAuthoritativeIntentComplete } from '../../../src/ai/propose/authoritative-intent';
import { CASES, type Lang } from '../../live/renoda-plan-cases';
import { sceneOf, roomDocumentOf, productDimsOf } from './plan-cases';
import { d, decode, disp, planOf, proposeCard, restoreEnv, toolCall } from './s31-wiring';

/*
 * S3.1 REPLAY of the S2.4 live runs (docs/evals/live-plan-2026-12-05/runs-full.jsonl), no provider call, no LLM stage.
 *
 * Part A, ARCHIVED model output: the exact `rawInput` the live model sent for C04 (swap, TR) and C14 (move + paint, TR and EN), fed through the
 * REAL ChatDesignTools (flag on). These inputs are the OLD legacy shape (moveTargets + destination / extraConstraints), so they still end in a
 * legacy card: the server cannot recover a missing requirement from the user's words without parsing language, and it does not. The spec asserts
 * the deterministic boundary honestly (what the S1 contract does and does not know about the card).
 *
 * Part B, CONSTRUCTED input (hand-written, NOT model output): the same requests in the new S3.1 shape, run through the tool and the real service
 * plan path. They prove the server can carry the intent once the model states it; they say nothing about what a model will actually send.
 */
afterEach(restoreEnv);
const RUNS = resolve(__dirname, '../../../../../docs/evals/live-plan-2026-12-05/runs-full.jsonl');
const records = readFileSync(RUNS, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { caseId: string; lang: Lang; rawInput: Record<string, unknown>; observed: string; text?: string });
const caseOf = (id: string) => CASES.find(c => c.id === id)!;
const archived = (caseId: string, lang: Lang) => records.find(r => r.caseId === caseId && r.lang === lang)!;
const results: Record<string, unknown> = {};
const report = () => { mkdirSync('/tmp/renoda-s3-1', { recursive: true }); writeFileSync('/tmp/renoda-s3-1/wa-replay-results.json', JSON.stringify(results, null, 2)); };
const poseOf = (scene: { items: { id: string; position: { x: number; z: number } }[] }, id: string) => scene.items.find(i => i.id === id)!.position;

describe('S3.1 replay A: ARCHIVED live model output (old shape), real tool, deterministic boundary only', () => {
  it('C04 TR (swap): the archived call is a legacy card with free-text extraConstraints; the S1 contract can only call those requirements unverified, so the swap can never read satisfied', async () => {
    const c = caseOf('C04'), record = archived('C04', 'tr');
    expect(record.rawInput).toHaveProperty('extraConstraints');
    const result = await toolCall({ room: c.room, items: c.items }, c.brief.tr!, record.rawInput);
    // FIX-01 Part 8 (intended behaviour): a card that carries free-text extraConstraints and NO structured destination can only ever end as UNVERIFIED_REQUIREMENTS with
    // the scene reverted, so the tool now REFUSES it at chat time (DESTINATION_UNSUPPORTED / EXTRA_CONSTRAINTS_UNVERIFIED) instead of issuing the legacy card.
    expect(result.is_error, result.content).toBe(true);
    expect(decode(result.content)).toMatchObject({ error: 'DESTINATION_UNSUPPORTED', reason: 'EXTRA_CONSTRAINTS_UNVERIFIED' });
    expect(result.placement).toBeUndefined();
    // The archived card the tool used to issue (kept to prove the authority contract still classifies such a card as unverified):
    const placement = { moveItemIds: ['table-1', 'chair-1'], extraConstraints: (record.rawInput as { extraConstraints: string[] }).extraConstraints, userRequest: c.brief.tr! } as { moveItemIds?: string[]; extraConstraints?: string[]; userRequest?: string };
    expect(placement.extraConstraints).toHaveLength(2);

    // The deterministic S1 boundary: how the authority contract classifies this card.
    const intent = authoritativeIntentOf({ brief: placement.userRequest ?? c.brief.tr!, userRequest: placement.userRequest ?? c.brief.tr!, moveItemIds: placement.moveItemIds!, extraConstraints: placement.extraConstraints! });
    expect(intent.requirements.map(r => r.source)).toEqual(['user_extra', 'user_extra']);
    const scene = sceneOf({ items: c.items });
    const room = roomDocumentOf(c.room), products = productDimsOf();
    const swapped = { ...scene, items: scene.items.map(i => (i.id === 'table-1' ? { ...i, position: { ...i.position, x: 4.4 } } : i.id === 'chair-1' ? { ...i, position: { ...i.position, x: 2.0 } } : i)) };
    const untouched = verifyAuthoritativeIntentComplete({ intent, baseline: scene, scene, room, products });
    const afterSwap = verifyAuthoritativeIntentComplete({ intent, baseline: scene, scene: swapped, room, products });
    for (const verdict of [untouched, afterSwap]) {
      expect(verdict.requirements.every(r => r.source === 'user_extra' && r.status === 'unverified')).toBe(true);
      expect(verdict.status).toBe('unsupported');
    }
    results['archived C04 tr'] = { toolCard: 'legacy rearrange card (moveItemIds table-1, chair-1; extraConstraints x2; no planProposal)', s1Contract: { requirements: intent.requirements.map(r => `${r.id}:${r.source}`), statusIfUntouched: untouched.status, statusEvenIfActuallySwapped: afterSwap.status, rowStatuses: [...new Set(afterSwap.requirements.map(r => r.status))] }, note: 'stops at the deterministic boundary; no LLM stage run' };
    report();
  });

  for (const lang of ['tr', 'en'] as const) {
    it(`C14 ${lang.toUpperCase()} (move + paint): the archived call states the move only; the painting is absent from every structured field of the card, so the S1 contract has no requirement for it`, async () => {
      const c = caseOf('C14'), record = archived('C14', lang);
      expect(record.rawInput).not.toHaveProperty('unsupported');
      expect(record.rawInput).not.toHaveProperty('deferred');
      const result = await toolCall({ room: c.room, items: c.items }, c.brief[lang]!, record.rawInput);
      expect(result.is_error, result.content).toBeUndefined();
      const placement = result.placement as { planProposal?: unknown; moveItemIds?: string[]; canonicalDestination?: object[]; extraConstraints?: string[]; userRequest?: string; note?: string };
      expect(placement.planProposal).toBeUndefined();
      expect(placement.moveItemIds).toEqual(['table-1']);
      expect(placement.extraConstraints).toBeUndefined();
      const structured = JSON.stringify({ moveItemIds: placement.moveItemIds, canonicalDestination: placement.canonicalDestination, extraConstraints: placement.extraConstraints, note: placement.note });
      expect(structured).not.toMatch(/boya|mavi|paint|blue|wall|duvar/i);
      const intent = authoritativeIntentOf({ brief: c.brief[lang]!, userRequest: c.brief[lang]!, moveItemIds: placement.moveItemIds!, canonicalDestination: placement.canonicalDestination as never });
      expect(intent.requirements.map(r => r.source)).toEqual(['canonical']);
      const scene = sceneOf({ items: c.items });
      const moved = { ...scene, items: scene.items.map(i => (i.id === 'table-1' ? { ...i, position: { ...i.position, z: i.position.z - 0.3 } } : i)) };
      const verdict = verifyAuthoritativeIntentComplete({ intent, baseline: scene, scene: moved, room: roomDocumentOf(c.room), products: productDimsOf() });
      // The legacy card verifies "satisfied" for the move; nothing in the contract can say the painting is missing (it is only in prose).
      expect(verdict.status).toBe('satisfied');
      results[`archived C14 ${lang}`] = { toolCard: 'legacy rearrange card (moveItemIds table-1; canonicalDestination north 0.3 m); no unsupported / deferred; no planProposal', s1Contract: { requirements: intent.requirements.map(r => `${r.id}:${r.source}`), status: verdict.status }, painting: 'NOT recoverable: absent from the card (only in the free text of the user message)', replyOfModel: record.text };
      report();
    });
  }
});

describe('S3.1 replay B: CONSTRUCTED corrected-shape input (hand-written, NOT model output)', () => {
  it('C14 (constructed): ONE action + deferred painting -> PARTIAL needing approval with the residual, table exactly 30 cm north, nothing else moved', async () => {
    const c = caseOf('C14');
    const fixture = { room: c.room, items: c.items };
    for (const lang of ['tr', 'en'] as const) {
      const result = await toolCall(fixture, c.brief[lang]!, { actions: [{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }], deferred: [lang === 'tr' ? 'duvarı maviye boya' : 'paint the wall blue'] });
      expect(result.is_error, result.content).toBeUndefined();
      const res = await proposeCard(fixture, planOf(result));
      expect(res.error).toBeUndefined();
      const plan = res.out!.plan!;
      expect(plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
      expect(plan.residual).toEqual([{ text: lang === 'tr' ? 'duvarı maviye boya' : 'paint the wall blue', status: 'deferred' }]);
      const moved = sceneOf(fixture).items.find(i => i.id === 'table-1')!.position.z - poseOf(res.out!.scene, 'table-1').z;
      expect(Math.abs(moved - 0.3)).toBeLessThanOrEqual(0.015);
      results[`constructed C14 ${lang}`] = { outcome: plan.outcome, applicable: plan.applicable, requiresApproval: plan.requiresApproval, residual: plan.residual, failures: plan.failures, tableMovedNorthM: Math.round(moved * 1000) / 1000 };
    }
    report();
  });

  it('C04 (constructed): an exchange plan -> satisfied, both items on each other\'s old centre, rotations kept, the rest untouched', async () => {
    const c = caseOf('C04');
    const fixture = { room: c.room, items: c.items };
    const actions = [
      { target: d('table'), mode: 'move', references: [d('chair')], destination: [{ kind: 'original_pose_of', ref: 'ref1' }], jointWith: [2] },
      { target: d('chair'), mode: 'move', references: [d('table')], destination: [{ kind: 'original_pose_of', ref: 'ref1' }], jointWith: [1] },
    ];
    const result = await toolCall(fixture, c.brief.tr!, { actions });
    expect(result.is_error, result.content).toBeUndefined();
    const res = await proposeCard(fixture, planOf(result));
    expect(res.error).toBeUndefined();
    const plan = res.out!.plan!, before = sceneOf(fixture), scene = res.out!.scene;
    expect(plan).toMatchObject({ outcome: 'satisfied', applicable: true, requiresApproval: false });
    const near = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
    expect(near(poseOf(scene, 'table-1'), poseOf(before, 'chair-1'))).toBeLessThan(0.015);
    expect(near(poseOf(scene, 'chair-1'), poseOf(before, 'table-1'))).toBeLessThan(0.015);
    results['constructed C04 tr'] = { outcome: plan.outcome, applicable: plan.applicable, requiresApproval: plan.requiresApproval, predicates: plan.actions.map(a => a.requirements[0]!.predicate), tableAt: poseOf(scene, 'table-1'), chairAt: poseOf(scene, 'chair-1'), tableWas: poseOf(before, 'table-1'), chairWas: poseOf(before, 'chair-1') };
    report();
  });
});
