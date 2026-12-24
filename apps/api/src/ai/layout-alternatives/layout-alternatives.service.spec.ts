/* eslint-disable @typescript-eslint/no-explicit-any -- the tamper tests rewrite the stored proposal row (candidatesJson, constraintsJson, baseline scene) and the scene's designZones directly, so those are deliberately untyped */
import { createHash } from 'node:crypto';
import type { SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../propose/input-hash';
import { sceneDigestOf } from '../propose/action-plan';
import { PooledLayoutRunner } from '../propose/solver-runner';
import { BASE_SCENE, DESIGN_ID, makeWorld, OTHER_DESIGN_ID, OTHER_USER, poolStandIn, USER } from './__fixtures__/alternatives-world';
import { LayoutAlternativesService, LAYOUT_PROPOSAL_KEEP_DECIDED, policyViewOf } from './layout-alternatives.service';
import { runVerifyTask } from './layout-alternatives.verify-task';

const sha256 = (v: unknown) => createHash('sha256').update(canonicalJson(v)).digest('hex');
const codeOf = (e: unknown) => ((e as { response?: { code?: string } }).response ?? {}).code;
const rejection = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as { status?: number; response?: { code?: string; details?: Record<string, unknown> } }; } throw new Error('expected a rejection'); };

/** One proposal for the shared world (the engine run is the slow part, so most specs reuse a fresh run through this helper). */
async function proposed(gate: 'open' | 'blocked' = 'open', preset = 'free') {
  const w = makeWorld(gate);
  const view = await w.service.create(USER, DESIGN_ID, { preset });
  return { ...w, view };
}

describe('LayoutAlternativesService.create', () => {
  it('stores an open proposal, returns a read-only reference and verified full scenes, and never claims "better" without measured evidence', async () => {
    const { view, prisma, designs } = await proposed('open');
    expect(view).toMatchObject({ status: 'open', baseVersion: 3, preset: 'free', applyGate: 'open', applicable: true, pipelineStatus: 'alternatives' });
    expect(view.reference).toMatchObject({ label: 'current', applicable: false });
    expect(view.alternatives.length).toBeGreaterThan(0);
    expect(view.alternatives.length).toBeLessThanOrEqual(3);
    for (const a of view.alternatives) {
      expect(a.verification.verified).toBe(true);
      expect(a.sceneDigest).toBe(sceneDigestOf(a.scene));
      expect(a.scene.items).toHaveLength(BASE_SCENE.items.length);
      if (a.suggestion.kind !== 'objective_improvement') expect(a.suggestion.text.en).not.toMatch(/\bbetter layout\b\.|\bis better\b/i);
      if (a.suggestion.kind === 'objective_improvement') expect(a.suggestion.improvements.some((d) => d.evidence === 'objective')).toBe(true);
    }
    expect(view.missingEvidence).toContain('appearance:catalogue_tags_unavailable');
    expect(view.inline).toBe(false); // on the pool (workers > 0); AI_SOLVER_WORKERS=0 is refused, see ALT_POOL_REQUIRED
    expect(view.timings).toMatchObject({ totalMs: expect.any(Number) });
    expect(view.apiTimings).toMatchObject({ runMs: expect.any(Number) });
    expect(prisma.rows).toHaveLength(1);
    expect(prisma.rows[0]).toMatchObject({ status: 'open', userId: USER, designId: DESIGN_ID, baseVersion: 3, baselineSceneDigest: sceneDigestOf(BASE_SCENE) });
    expect(prisma.rows[0]!.constraintsDigest).toBe(sha256(prisma.rows[0]!.constraintsJson));
    expect(designs.writes).toBe(0); // proposing never writes the design
  }, 60_000);

  it('supersedes the earlier open proposal of the same design and user, and blocked marks every alternative not applicable', async () => {
    const { service, prisma, view: first } = await proposed('blocked');
    expect(first.applicable).toBe(false);
    expect(first.alternatives.every((a) => !a.applicable)).toBe(true);
    const second = await service.create(USER, DESIGN_ID, { preset: 'free' });
    expect(prisma.rows.map((r) => r.status)).toEqual(['superseded', 'open']);
    expect((await service.get(USER, DESIGN_ID, first.proposalId!)).status).toBe('superseded');
    expect((await service.get(USER, DESIGN_ID, second.proposalId!)).status).toBe('open');
  }, 90_000);

  it('rejects an unknown preset or profile (400), another user (404) and another design (404) before any work', async () => {
    const w = makeWorld();
    expect((await rejection(w.service.create(USER, DESIGN_ID, { preset: 'everything' }))).status).toBe(400);
    expect((await rejection(w.service.create(USER, DESIGN_ID, { preset: 'free', profile: 'someone-else' }))).status).toBe(400);
    expect((await rejection(w.service.create(OTHER_USER, DESIGN_ID, { preset: 'free' }))).status).toBe(404);
    expect((await rejection(w.service.create(USER, OTHER_DESIGN_ID, { preset: 'free' }))).status).toBe(404);
    expect(w.prisma.rows).toHaveLength(0);
  });

  it('is 404 for another user or another design on read, reject, approve and undo', async () => {
    const { service, view } = await proposed('open');
    for (const [u, d] of [[OTHER_USER, DESIGN_ID], [USER, OTHER_DESIGN_ID]] as const) {
      expect((await rejection(service.get(u, d, view.proposalId!))).status).toBe(404);
      expect((await rejection(service.reject(u, d, view.proposalId!))).status).toBe(404);
      expect((await rejection(service.approve(u, d, view.proposalId!, view.alternatives[0]!.candidateId))).status).toBe(404);
      expect((await rejection(service.undo(u, d, view.proposalId!))).status).toBe(404);
    }
  }, 60_000);
});

describe('LayoutAlternativesService.approve', () => {
  it('is 409 ALT_APPLY_BLOCKED while the gate is blocked, and writes nothing', async () => {
    const { service, designs, prisma, view } = await proposed('blocked');
    const e = await rejection(service.approve(USER, DESIGN_ID, view.proposalId!, view.alternatives[0]!.candidateId));
    expect(e.status).toBe(409);
    expect(codeOf(e)).toBe('ALT_APPLY_BLOCKED');
    expect(designs.writes).toBe(0);
    expect(prisma.rows[0]!.status).toBe('open');
  }, 60_000);

  it('saves exactly the stored candidate scene through the versioned path, bumps the version and records the audit event', async () => {
    const { service, designs, prisma, view } = await proposed('open');
    const chosen = view.alternatives[0]!;
    const result = await service.approve(USER, DESIGN_ID, view.proposalId!, chosen.candidateId);
    expect(designs.writes).toBe(1);
    expect(result.design.version).toBe(4);
    expect(result.design.scene).toEqual(chosen.scene); // deep equal: the exact candidate
    expect(sceneDigestOf(designs.design.scene as SceneDocument)).toBe(chosen.sceneDigest);
    expect(result.receipt).toEqual({ proposalId: view.proposalId!, candidateId: chosen.candidateId, savedVersion: 4, sceneDigest: chosen.sceneDigest });
    expect(prisma.rows[0]).toMatchObject({ status: 'accepted', acceptedCandidateId: chosen.candidateId, acceptedVersion: 4, acceptedSceneDigest: chosen.sceneDigest });
    expect(prisma.events).toHaveLength(1);
    expect(prisma.events[0]!.data).toMatchObject({ type: 'AI_ACCEPT', userId: USER,
      metadata: { kind: 'layout_alternative', proposalId: view.proposalId!, candidateId: chosen.candidateId, savedVersion: 4, sceneDigest: chosen.sceneDigest } });
    // a second approve of the same proposal is refused, the design is not written again
    expect(codeOf(await rejection(service.approve(USER, DESIGN_ID, view.proposalId!, chosen.candidateId)))).toBe('ALT_NOT_OPEN');
    expect(designs.writes).toBe(1);
  }, 60_000);

  it('is ALT_STALE when the design version moved on, or when the scene changed under the same version, and writes nothing', async () => {
    const a = await proposed('open');
    a.designs.design = { ...a.designs.design, version: 4 };
    expect(codeOf(await rejection(a.service.approve(USER, DESIGN_ID, a.view.proposalId!, a.view.alternatives[0]!.candidateId)))).toBe('ALT_STALE');
    expect(a.designs.writes).toBe(0);
    const b = await proposed('open');
    b.designs.design = { ...b.designs.design, scene: { ...BASE_SCENE, items: BASE_SCENE.items.map((i) => (i.id === 'lamp' ? { ...i, position: { ...i.position, x: 4.9 } } : i)) } };
    expect(codeOf(await rejection(b.service.approve(USER, DESIGN_ID, b.view.proposalId!, b.view.alternatives[0]!.candidateId)))).toBe('ALT_STALE');
    expect(b.designs.writes).toBe(0);
  }, 90_000);

  it('is ALT_TAMPERED for an edited candidatesJson (scene, digest or list) and for an edited constraintsJson, and writes nothing', async () => {
    const mutations: [string, (row: Record<string, any>) => void][] = [
      ['scene pose', (r) => { r.candidatesJson.list[0].scene.items[0].position.x += 0.4; }],
      ['scene digest', (r) => { r.candidatesJson.list[0].sceneDigest = 'f'.repeat(64); }],
      ['list digest', (r) => { r.candidatesJson.digest = '0'.repeat(64); }],
      ['constraints', (r) => { r.constraintsJson.requiredCirculationWidthM = 0.2; }],
      ['baseline scene', (r) => { r.baselineScene.items[0].position.x += 0.4; }],
    ];
    for (const [name, mutate] of mutations) {
      const w = await proposed('open');
      mutate(w.prisma.rows[0] as Record<string, any>);
      const e = await rejection(w.service.approve(USER, DESIGN_ID, w.view.proposalId!, w.view.alternatives[0]!.candidateId));
      expect(codeOf(e), name).toBe('ALT_TAMPERED');
      expect(w.designs.writes, name).toBe(0);
    }
  }, 120_000);

  it('is ALT_UNSAFE with the failed check ids and no write when a consistently re-digested candidate no longer verifies', async () => {
    const w = await proposed('open');
    const row = w.prisma.rows[0] as Record<string, any>;
    const first = row.candidatesJson.list[0];
    // an attacker (or a bug) rewrites the scene so two items overlap and fixes up every digest of the row
    const arm = first.scene.items.find((i: { id: string }) => i.id === 'arm'), sofa = first.scene.items.find((i: { id: string }) => i.id === 'sofa');
    arm.position.x = sofa.position.x; arm.position.z = sofa.position.z;
    first.sceneDigest = sceneDigestOf(first.scene);
    row.candidatesJson.digest = sha256(row.candidatesJson.list);
    const e = await rejection(w.service.approve(USER, DESIGN_ID, w.view.proposalId!, first.candidateId));
    expect(e.status).toBe(422);
    expect(codeOf(e)).toBe('ALT_UNSAFE');
    expect(JSON.stringify(e.response?.details)).toMatch(/physicalSafety|scope|identity|mandatory|circulation/);
    expect(w.designs.writes).toBe(0);
    expect(row.status).toBe('open');
  }, 60_000);

  it('rolls the design write back when the proposal can no longer be marked accepted (a concurrent decision)', async () => {
    const w = await proposed('open');
    w.prisma.loseNextUpdate = true;
    expect(codeOf(await rejection(w.service.approve(USER, DESIGN_ID, w.view.proposalId!, w.view.alternatives[0]!.candidateId)))).toBe('ALT_NOT_OPEN');
    expect(w.designs.design.version).toBe(3);
    expect(w.prisma.events).toHaveLength(0);
  }, 60_000);

  it('is 404 for a candidate id that is not one of the stored alternatives', async () => {
    const w = await proposed('open');
    expect((await rejection(w.service.approve(USER, DESIGN_ID, w.view.proposalId!, 'c:nothere'))).status).toBe(404);
    expect(w.designs.writes).toBe(0);
  }, 60_000);
});

describe('LayoutAlternativesService.reject and undo', () => {
  it('reject closes the proposal with no design write, and a rejected proposal cannot be approved', async () => {
    const w = await proposed('open');
    expect(await w.service.reject(USER, DESIGN_ID, w.view.proposalId!)).toEqual({ proposalId: w.view.proposalId!, status: 'rejected' });
    expect(w.designs.writes).toBe(0);
    expect(w.designs.design.version).toBe(3);
    expect(codeOf(await rejection(w.service.approve(USER, DESIGN_ID, w.view.proposalId!, w.view.alternatives[0]!.candidateId)))).toBe('ALT_NOT_OPEN');
    expect(codeOf(await rejection(w.service.reject(USER, DESIGN_ID, w.view.proposalId!)))).toBe('ALT_NOT_OPEN');
  }, 60_000);

  it('undo restores the stored baseline scene exactly through the versioned save, once', async () => {
    const w = await proposed('open');
    await w.service.approve(USER, DESIGN_ID, w.view.proposalId!, w.view.alternatives[0]!.candidateId);
    const undone = await w.service.undo(USER, DESIGN_ID, w.view.proposalId!);
    expect(undone.design.version).toBe(5);
    expect(undone.design.scene).toEqual(BASE_SCENE);
    expect(sceneDigestOf(w.designs.design.scene as SceneDocument)).toBe(sceneDigestOf(BASE_SCENE));
    expect(undone.receipt).toMatchObject({ proposalId: w.view.proposalId!, undoneVersion: 5 });
    expect(w.prisma.rows[0]).toMatchObject({ status: 'undone', undoneVersion: 5 });
    expect(codeOf(await rejection(w.service.undo(USER, DESIGN_ID, w.view.proposalId!)))).toBe('ALT_NOT_ACCEPTED');
  }, 60_000);

  it('undo after another edit is ALT_UNDO_STALE and writes nothing; an open proposal cannot be undone', async () => {
    const w = await proposed('open');
    expect(codeOf(await rejection(w.service.undo(USER, DESIGN_ID, w.view.proposalId!)))).toBe('ALT_NOT_ACCEPTED');
    await w.service.approve(USER, DESIGN_ID, w.view.proposalId!, w.view.alternatives[0]!.candidateId);
    const writes = w.designs.writes;
    // the user edits the design afterwards (a new version and a different scene)
    const scene = w.designs.design.scene as SceneDocument;
    w.designs.design = { ...w.designs.design, version: 5, scene: { ...scene, items: scene.items.map((i) => (i.id === 'lamp' ? { ...i, position: { ...i.position, x: 5.5 } } : i)) } };
    expect(codeOf(await rejection(w.service.undo(USER, DESIGN_ID, w.view.proposalId!)))).toBe('ALT_UNDO_STALE');
    // the same version but a different scene is stale too
    w.designs.design = { ...w.designs.design, version: 4 };
    expect(codeOf(await rejection(w.service.undo(USER, DESIGN_ID, w.view.proposalId!)))).toBe('ALT_UNDO_STALE');
    expect(w.designs.writes).toBe(writes);
    expect(w.prisma.rows[0]!.status).toBe('accepted');
  }, 60_000);
});

describe('Phase B review fixes', () => {
  it('recomputes the constraints from the preset at approve: a widened scope with a consistent re-digest is rejected and nothing is written', async () => {
    const w = makeWorld('open');
    const view = await w.service.create(USER, DESIGN_ID, { preset: 'free' });
    const row = w.prisma.rows[0] as Record<string, any>;
    // the row claims the narrower preset but carries (and re-digests) the widest scope: the server recomputes from the preset, so it cannot match
    row.preset = 'protect-seating';
    row.constraintsDigest = sha256(row.constraintsJson);
    const e = await rejection(w.service.approve(USER, DESIGN_ID, view.proposalId!, view.alternatives[0]!.candidateId));
    expect(['ALT_STALE', 'ALT_TAMPERED']).toContain(codeOf(e));
    expect(w.designs.writes).toBe(0);
  }, 60_000);

  it('never runs on the event loop: with no worker pool create and approve are 503 ALT_POOL_REQUIRED', async () => {
    const w = makeWorld('open');
    const view = await w.service.create(USER, DESIGN_ID, { preset: 'free' });
    const loop = new PooledLayoutRunner({ workers: 0, timeoutMs: 15_000 });
    const noPool = new LayoutAlternativesService(w.prisma as never, w.designs as never, loop, 'open');
    const a = await rejection(noPool.create(USER, DESIGN_ID, { preset: 'free' }));
    expect([a.status, codeOf(a)]).toEqual([503, 'ALT_POOL_REQUIRED']);
    const b = await rejection(noPool.approve(USER, DESIGN_ID, view.proposalId!, view.alternatives[0]!.candidateId));
    expect([b.status, codeOf(b)]).toEqual([503, 'ALT_POOL_REQUIRED']);
    expect(w.prisma.rows).toHaveLength(1);
    expect(w.designs.writes).toBe(0);
  }, 60_000);

  it('stores nothing and supersedes nothing when no alternative was found; retention keeps the newest decided rows; creates take the advisory lock', async () => {
    const w = makeWorld('open');
    const real = await w.service.create(USER, DESIGN_ID, { preset: 'free' });
    const stub = (alternatives: boolean) => ({
      workers: 1, verify: poolStandIn().verify,
      alternatives: async (i: Parameters<ReturnType<typeof poolStandIn>['alternatives']>[0]) => {
        const r = await realRunner.alternatives(i);
        return alternatives ? r : { ...r, result: { ...r.result, status: 'no_satisfactory_alternative' as const, alternatives: [] } };
      },
    });
    const realRunner = poolStandIn();
    const none = new LayoutAlternativesService(w.prisma as never, w.designs as never, stub(false) as never, 'open');
    const empty = await none.create(USER, DESIGN_ID, { preset: 'free' });
    expect(empty).toMatchObject({ proposalId: null, status: 'none', applicable: false, alternatives: [], pipelineStatus: 'no_satisfactory_alternative' });
    expect(w.prisma.rows.map((r) => r.status)).toEqual(['open']);
    expect(w.prisma.rows[0]!.id).toBe(real.proposalId);
    // retention: after many creates only the newest few decided rows stay, plus the one open proposal
    const locks = w.prisma.lockCalls;
    for (let n = 0; n < LAYOUT_PROPOSAL_KEEP_DECIDED + 3; n++) await w.service.create(USER, DESIGN_ID, { preset: 'free' });
    expect(w.prisma.lockCalls).toBe(locks + LAYOUT_PROPOSAL_KEEP_DECIDED + 3);
    expect(w.prisma.rows.filter((r) => r.status === 'open')).toHaveLength(1);
    expect(w.prisma.rows.filter((r) => r.status === 'superseded').length).toBe(LAYOUT_PROPOSAL_KEEP_DECIDED);
  }, 120_000);

  it('keeps the verbatim stored scene as the baseline (digest included) even when it is off the 1 cm grid, and undo restores it exactly', async () => {
    const off = { ...BASE_SCENE, designZones: [{ id: 'nw1', kind: 'NEW_WALL', x: 5.8765, z: 4.8765, width: 0.2, depth: 0.1, rotationY: 0 }] } as unknown as SceneDocument;
    const w = makeWorld('open');
    w.designs.design = { ...w.designs.design, scene: off };
    const view = await w.service.create(USER, DESIGN_ID, { preset: 'free' });
    const row = w.prisma.rows[0] as Record<string, any>;
    expect(row.baselineScene.designZones[0].x).toBe(5.8765);
    expect(row.baselineSceneDigest).toBe(sceneDigestOf(off));
    await w.service.approve(USER, DESIGN_ID, view.proposalId!, view.alternatives[0]!.candidateId);
    const undone = await w.service.undo(USER, DESIGN_ID, view.proposalId!);
    expect((undone.design.scene as any).designZones[0].x).toBe(5.8765);
        expect(JSON.stringify((w.designs.design.scene as any).designZones)).toBe(JSON.stringify((off as any).designZones));
    // when the save path would snap it, undo refuses instead of writing a different scene
    const w2 = makeWorld('open');
    w2.designs.design = { ...w2.designs.design, scene: off };
    const v2 = await w2.service.create(USER, DESIGN_ID, { preset: 'free' });
    await w2.service.approve(USER, DESIGN_ID, v2.proposalId!, v2.alternatives[0]!.candidateId);
    const prepare = w2.designs.prepareSave;
    w2.designs.prepareSave = (async (...a: Parameters<typeof prepare>) => {
      const p = (await prepare(...a)) as unknown as { scene: any };
      return { scene: { ...p.scene, designZones: p.scene.designZones?.map((z: any) => ({ ...z, x: 5.88 })) } } as never;
    }) as never;
    const writes = w2.designs.writes;
    expect(codeOf(await rejection(w2.service.undo(USER, DESIGN_ID, v2.proposalId!)))).toBe('ALT_UNDO_BLOCKED');
    expect(w2.designs.writes).toBe(writes);
  }, 90_000);

  it('reject also checks design ownership first', async () => {
    const w = makeWorld('open');
    const view = await w.service.create(USER, DESIGN_ID, { preset: 'free' });
    const owned = w.designs.owned;
    let calls = 0;
    w.designs.owned = (async (...a: Parameters<typeof owned>) => { calls += 1; return owned(...a); }) as never;
    await w.service.reject(USER, DESIGN_ID, view.proposalId!);
    expect(calls).toBe(1);
  }, 60_000);
});

describe('S4.5 policy: hard / advisory summary, applicability and approve', () => {
  it('exposes hard, advisory, contradictions and routes for every candidate and for the read-only reference, and lists only hard-pass candidates as applicable', async () => {
    const { view } = await proposed('open');
    for (const x of [view.reference, ...view.alternatives]) {
      expect(['pass', 'fail', 'uncertain', 'contradictory']).toContain(x.hard.status);
      expect(x.advisory).toMatchObject({ preexisting: expect.any(Array), resolved: expect.any(Array), introduced: expect.any(Array), worsened: expect.any(Array), unmeasured: expect.any(Array) });
      expect(x.advisory).toHaveProperty('tradeOff');
      expect(Array.isArray(x.contradictions)).toBe(true);
      expect(Array.isArray(x.routes)).toBe(true);
      expect(x.routes.length).toBeLessThanOrEqual(48);
      // the nested verification no longer repeats the policy blocks
      expect(x.verification).not.toHaveProperty('routes');
      expect(x.verification).not.toHaveProperty('advisory');
      for (const r of x.routes) expect(r).toMatchObject({ verdict: expect.stringMatching(/^(pass|fail|uncertain)$/), widthM: expect.any(Number), door: expect.any(String), item: expect.any(String) });
    }
    expect(view.reference).toMatchObject({ label: 'current', applicable: false, verification: { policy: 's4.5' } });
    expect(view.alternatives.length).toBeGreaterThan(0);
    for (const a of view.alternatives) {
      expect(a.hard.status).toBe('pass');
      expect(a.applicable).toBe(true);
      expect(a.verification.policy).toBe('s4.5');
      expect(a.advisory.introduced).toEqual([]);
      expect(a.advisory.worsened).toEqual([]);
    }
  }, 60_000);

  it('a candidate whose stored hard status is not a pass is never listed as applicable, whatever the gate', async () => {
    for (const status of ['uncertain', 'contradictory', 'fail'] as const) {
      const w = await proposed('open');
      const row = w.prisma.rows[0] as Record<string, any>;
      row.candidatesJson.list[0].verification.hard.status = status;
      const view = await w.service.get(USER, DESIGN_ID, w.view.proposalId!);
      expect(view.alternatives[0]!.hard.status, status).toBe(status);
      expect(view.alternatives[0]!.applicable, status).toBe(false);
    }
  }, 120_000);

  it('a candidate stored under the s4.4 policy (no hard block) is not applicable, and approve rejects it (verification hash mismatch, ALT_UNSAFE) without a write', async () => {
    const inline = new PooledLayoutRunner({ workers: 0, timeoutMs: 20_000 });
    const legacy = { workers: 1, alternatives: async (i: Parameters<typeof inline.alternatives>[0]) => ({ ...(await inline.alternatives({ ...i, verifyOptions: {} })), inline: false }),
      verify: async (i: Parameters<typeof runVerifyTask>[0]) => ({ result: runVerifyTask(i), inline: false }) };
    const w = makeWorld('open', legacy);
    const view = await w.service.create(USER, DESIGN_ID, { preset: 'free' });
    await inline.onModuleDestroy();
    expect(view.alternatives.length).toBeGreaterThan(0);
    for (const a of view.alternatives) { expect(a.verification.policy).toBeUndefined(); expect(a.applicable).toBe(false); }
    const e = await rejection(w.service.approve(USER, DESIGN_ID, view.proposalId!, view.alternatives[0]!.candidateId));
    expect(e.status).toBe(422);
    expect(codeOf(e)).toBe('ALT_UNSAFE');
    expect(w.designs.writes).toBe(0);
  }, 90_000);

  it.each(['uncertain', 'contradictory', 'fail'] as const)('approve is ALT_UNSAFE and writes nothing when the fresh verification is hard-%s, even if it reports verified with matching hashes', async (hardStatus) => {
    const base = poolStandIn();
    const w = makeWorld('open', { ...base, verify: async (i) => ({ result: { ...runVerifyTask(i), hardStatus, contradictions: hardStatus === 'contradictory' ? [{ itemId: 'sofa', regionId: 'r1' }] : [] }, inline: false }) });
    const view = await w.service.create(USER, DESIGN_ID, { preset: 'free' });
    const e = await rejection(w.service.approve(USER, DESIGN_ID, view.proposalId!, view.alternatives[0]!.candidateId));
    expect(e.status).toBe(422);
    expect(codeOf(e)).toBe('ALT_UNSAFE');
    expect(e.response?.details).toMatchObject({ hardStatus });
    expect(w.designs.writes).toBe(0);
    expect(w.prisma.rows[0]!.status).toBe('open');
  }, 90_000);

  it('approve re-verifies under s4.5: hard pass, a matching verification hash and the advisory counts of the stored alternative', async () => {
    const base = poolStandIn();
    const seen: ReturnType<typeof runVerifyTask>[] = [];
    const w = makeWorld('open', { ...base, verify: async (i) => { const result = runVerifyTask(i); seen.push(result); return { result, inline: false }; } });
    const view = await w.service.create(USER, DESIGN_ID, { preset: 'free' });
    const alt = view.alternatives[0]!;
    await w.service.approve(USER, DESIGN_ID, view.proposalId!, alt.candidateId);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ verified: true, hardStatus: 'pass', verificationHash: alt.verification.verificationHash, contradictions: [], advisory: { status: 'pass', introduced: 0, worsened: 0 } });
    expect(seen[0]!.advisory.preexisting).toBe(alt.advisory.counts.preexisting);
  }, 60_000);

  it('policyViewOf bounds its output and reads a verification without a hard block as uncertain, never as a pass', () => {
    const empty = policyViewOf({ checks: [] } as never);
    expect(empty.hard.status).toBe('uncertain');
    expect(empty.advisory.status).toBe('unmeasured');
    const routes = Array.from({ length: 80 }, (_, i) => ({ key: `k${i}`, doorId: 'd', itemId: `i${i}`, widthM: 0.9, verdict: 'pass' as const }));
    const v = policyViewOf({ hard: { status: 'pass', failed: [], uncertain: [], contradictory: [] }, routes } as never);
    expect(v.routes).toHaveLength(48);
    expect(v.routesTruncated).toBe(true);
  });

  it('policyViewOf puts failing and undecided routes first before the cut, reports untruncated totals, and bounds the hard id lists', () => {
    const routes = Array.from({ length: 80 }, (_, i) => ({ key: `k${i}`, doorId: 'd', itemId: `i${i}`, widthM: 0.9, verdict: i >= 70 ? 'fail' as const : i >= 60 ? 'uncertain' as const : 'pass' as const }));
    const ids = Array.from({ length: 40 }, (_, i) => `c${i}`);
    const v = policyViewOf({ hard: { status: 'fail', failed: ids, uncertain: ids, contradictory: ids }, routes } as never);
    expect(v.routes).toHaveLength(48);
    expect(v.routes.slice(0, 10).every((r) => r.verdict === 'fail')).toBe(true);
    expect(v.routes.slice(10, 20).every((r) => r.verdict === 'uncertain')).toBe(true);
    expect(v).toMatchObject({ routesTotal: 80, routesFailing: 10, routesUncertain: 10, routesTruncated: true });
    expect(v.hard.failed).toHaveLength(16);
    expect(v.hard.uncertain).toHaveLength(16);
    expect(v.hard.contradictory).toHaveLength(16);
  });
});

describe('PRO-V1-8: a design with an off-platform item', () => {
  const BOX = {
    id: 'box', productId: 'external:0a8f3f0e-6a0b-7c1d-8e2f-000000000001', variantId: null, assetVersion: 1, position: { x: 0.6, y: 0, z: 2.4 }, rotationY: 0,
    anchor: 'FLOOR' as const, origin: 'MANUAL' as const, external: { kind: 'GENERAL' as const, width: 0.4, depth: 0.4, height: 0.5 },
  };

  it('the engine sees its box, with the saved size and no name', async () => {
    const w = makeWorld('open');
    w.designs.design = { ...w.designs.design, scene: { ...BASE_SCENE, items: [...BASE_SCENE.items, BOX] } };
    const { products } = await (w.service as any).context(w.designs.design);
    expect(products.get(BOX.productId)).toMatchObject({ width: 0.4, depth: 0.4, height: 0.5 });
    expect(products.get(BOX.productId)).not.toHaveProperty('name');
    expect(products.get('sofa')).toBeDefined();
  });

  it('approve and undo pass on that one capability of the client, and nothing without it', async () => {
    const { service, designs, view } = await proposed('open');
    const seen: unknown[] = [];
    const prepare = designs.prepareSave;
    designs.prepareSave = (async (...a: unknown[]) => { seen.push(a[3]); return prepare(...(a as Parameters<typeof prepare>)); }) as never;
    const client = new Set(['external-products-v1', 'saved-cameras-v1']);
    await service.approve(USER, DESIGN_ID, view.proposalId!, view.alternatives[0]!.candidateId, client);
    await service.undo(USER, DESIGN_ID, view.proposalId!);
    expect(seen).toEqual([new Set(['external-products-v1']), new Set()]);
  }, 90_000);
});
