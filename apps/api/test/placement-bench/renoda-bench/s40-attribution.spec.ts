import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { S34_CASES } from '../../live/renoda-s34-cases';
import type { Geo } from '../../live/renoda-plan-cases';
import { BETWEEN_LATERAL, NEAR_MAX_GAP, TOL, posesOf, sceneOf, sizesOf } from './plan-cases';
import { betweenProjection, footprintGap, samePoseExactly } from './geometry';
import { OWNER, ON, chatTools, planOf, proposeCard, restoreEnv, setEnv } from './s31-wiring';

/*
 * S4.0 attribution friction (S3.4 defect group 2: S05, S13, S27). [archived-response replay]: the LIVE first responses recorded by S3.4
 * (docs/evals-plans/S3_4_results/first-attempts-s34.jsonl, committed) are fed unchanged to the real ChatDesignTools and the real service plan path.
 * With AI_SEMANTIC_CORRECTION=on, S3.4 stored every card as model-assessed (chat.service: Boolean(semantic?.verify)), so these correct plans became
 * approval-gated. S4.0 stores a first-attempt card that the verifier PASSED without the model-assessed mark (only corrected cards carry it:
 * chat.service.spec "S4.0: a verifier PASS ..."), i.e. exactly the card replayed here. Geometry is measured independently from the poses.
 */
const FIRST = resolve(__dirname, '../../../../../docs/evals-plans/S3_4_results/first-attempts-s34.jsonl');
const firsts = readFileSync(FIRST, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { key: string; reply: { calls: { name: string; input: Record<string, unknown> }[] } });
const caseOf = (id: string) => S34_CASES.find(c => c.id === id)!;

function measure(c: ReturnType<typeof caseOf>, geo: readonly Geo[], finalScene: { items: { id: string; position: { x: number; z: number }; rotationY: number }[] }) {
  const startScene = sceneOf(c), start = posesOf(startScene), final = posesOf(finalScene as never), sizes = sizesOf(c);
  return geo.map((g) => {
    switch (g.k) {
      case 'delta': { const dx = final[g.id]!.x - start[g.id]!.x, dz = final[g.id]!.z - start[g.id]!.z, tol = g.tol ?? 0.02; return { g, ok: Math.abs(dx - g.dx) <= tol && Math.abs(dz - g.dz) <= tol, v: [dx, dz] }; }
      case 'exact': return { g, ok: samePoseExactly(finalScene.items.find(i => i.id === g.id) as never, startScene.items.find(i => i.id === g.id) as never), v: 'pose' };
      case 'near': { const gap = footprintGap(final[g.a]!, sizes[g.a]!, final[g.b]!, sizes[g.b]!); return { g, ok: gap <= NEAR_MAX_GAP + TOL, v: gap }; }
      case 'between': { const b = betweenProjection(final[g.id]!, final[g.a]!, final[g.b]!); return { g, ok: b.t > 0 && b.t < 1 && Math.abs(b.lateral) <= BETWEEN_LATERAL + TOL, v: [b.t, b.lateral] }; }
      case 'travelled': { const t = Math.hypot(final[g.id]!.x - start[g.id]!.x, final[g.id]!.z - start[g.id]!.z); return { g, ok: t >= g.min, v: t }; }
      default: return { g, ok: false, v: 'unmeasured kind' };
    }
  });
}
afterEach(restoreEnv);

describe('[archived-response replay] S4.0: verified first-attempt plans are not downgraded by verification (S05, S13, S27)', () => {
  it.each(['S05:en', 'S13:tr', 'S27:en'])('%s: the recorded live card is satisfied and auto-applicable; every requirement measured independently', async (key) => {
    const c = caseOf(key.split(':')[0]!), lang = key.split(':')[1] as 'en' | 'tr';
    const call = firsts.find(f => f.key === key)!.reply.calls.find(x => x.name === 'propose_rearrange')!;
    setEnv(ON);
    const tool = await chatTools({ room: c.room, items: c.items }).execute('propose_rearrange', call.input, OWNER, undefined, { userRequest: c.brief[lang]! });
    expect(tool.is_error, tool.content).toBeFalsy();
    const r = await proposeCard({ room: c.room, items: c.items }, planOf(tool));
    expect(r.error, JSON.stringify(r.details)).toBeUndefined();
    expect(r.out!.plan).toMatchObject({ outcome: 'satisfied', applicable: true, requiresApproval: false });
    const m = measure(c, c.expect.geo, r.out!.scene as never);
    expect(m.filter(x => !x.ok), JSON.stringify(m)).toEqual([]);
  });
});
