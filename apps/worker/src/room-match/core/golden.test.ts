import { readFileSync } from 'node:fs';
import { effectiveAnchor } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { Lab } from './colour.js';
import type { Dims } from './group.js';
import { buildPlan, type PlanGroup } from './plan.js';
import { compatFor, WALL_PREFIXES, type MatchObject } from './objects.js';
import type { AppSims, Product, SwapPolicy } from './score.js';

/**
 * Golden test against a trial `plan.json` of an owner scan (room 01a1c1dc, scan "salon2", 72 objects; the offline reference tools/m9-match produced
 * it). The fixture holds derived numbers only: boxes, classes, sizes, colours, the pair cosines the reference measured, catalogue ids with their
 * recorded appearance cosines and scores. No photo, crop, vector or pose. Expected values come from the reference's plan.json, never from this code.
 * The fixture's sizes are rounded to 3 decimals, which makes six identical chairs tie on volume; the reference's unrounded sizes ordered 777d5e76 first (its partition
 * proves it), so that one box carries a 1e-6 m nudge. What cannot be replayed from plan.json is listed in docs/tasks/mobile/M9-4-scan-to-editor-matcher-worker.md "P1b implementation notes".
 */
interface Fx {
  threshold: number; tau: number;
  objects: Array<{ id: string; nudge: number; category: string; dims: Dims; colorHex: string | null; photo: boolean; path: string; pathReason: string }>;
  pairSims: Array<{ a: string; b: string; sim: number }>;
  products: Array<{ id: string; slug: string; familyId: string | null; dims: Dims; anchor: string; lab: Lab | null }>;
  groups: Array<{
    id: string; category: string; members: string[]; basis: string; decision: 'benzer' | 'keep-box'; reason: string; thresholdUsed: number; compat: Record<string, number>; candidateCount: number;
    candidates: Array<{ productId: string; score: number; scoreRaw: number; scoreTinted: number; cos: Record<string, number>; imageId: string | null; material: number | null; colour: number | null; sizeRaw: number; sizeScaled: number; scale: number; fitsScaled: boolean; heightOff: boolean; appearance: number | null }>;
  }>;
}
const fx = JSON.parse(readFileSync(new URL('./__fixtures__/golden-salon2-plan.json', import.meta.url), 'utf8')) as Fx;

const objects: MatchObject[] = fx.objects.map((o) => ({
  id: o.id, category: o.category, source: '', w: o.dims[0], h: o.dims[1] + o.nudge * 1e-6, d: o.dims[2], colorHex: o.colorHex, x: 0, y: 0, z: 0, rotationY: 0,
  replaceable: true, skipReason: null, wallType: WALL_PREFIXES.some((p) => o.category.startsWith(p)), anchor: effectiveAnchor({ category: o.category }),
}));
const sims = new Map(fx.pairSims.flatMap((p) => [[`${p.a}|${p.b}`, p.sim], [`${p.b}|${p.a}`, p.sim]] as const));
const products: Product[] = fx.products.map((p) => ({ productId: p.id, slug: p.slug, familyId: p.familyId, dims: p.dims, anchor: p.anchor, boundsOk: true }));
const colours = new Map(fx.products.filter((p) => p.lab).map((p) => [p.id, p.lab as Lab]));
const photo = new Set(fx.objects.filter((o) => o.photo).map((o) => o.id));
const near = (got: number, want: number, tol: number, msg: string) => expect(Math.abs(got - want), `${msg}: ${got} vs ${want}`).toBeLessThanOrEqual(tol);
const groupOf = (ids: readonly string[]) => fx.groups.find((g) => g.members.join() === [...ids].sort().join())!;

// The offline reference lets every non-wall product swap w and d; production (M9-7a S5) lets only a front-less one. The reference replay passes 'all'.
function run(rankBy: 'scaled' | 'raw', production = false, swap: SwapPolicy = production ? 'frontless' : 'all'): Promise<PlanGroup[]> {
  return buildPlan(objects, {
    products, productColours: colours, rankBy, threshold: fx.threshold, tau: fx.tau, swap,
    hasPhoto: (id) => photo.has(id),
    // plan.json has no box positions, so curtain runs cannot be rebuilt; this plan merged none (no `place` rows), so every box is its own run.
    runDims: (ids) => ids.map((id) => { const o = objects.find((x) => x.id === id)!; return [o.w, o.h, o.d] as Dims; }),
    similarity: (a, b) => sims.get(`${a.id}|${b.id}`) ?? null,
    // The recorded appearance cosines and material overlaps of the group's own top candidates stand in for the crop and gallery vectors.
    appearance: (ids): AppSims => {
      const g = groupOf(ids);
      const out: AppSims = {};
      for (const c of g.candidates) for (const [model, cos] of Object.entries(c.cos)) if (!production || model === 'siglip2') (out[model] ??= new Map()).set(c.productId, [cos, c.imageId ?? '']);
      return out;
    },
    // Production has no text tower (no material) and no DINOv2: only the SigLIP 2 cosines count.
    materialFor: production ? undefined : (ids, pid) => groupOf(ids).candidates.find((c) => c.productId === pid)?.material ?? null,
  });
}

describe('golden: the trial plan.json of an owner scan', () => {
  it('reproduces the groups (C): members, basis and ids', async () => {
    const plan = await run('scaled');
    expect(plan.map((g) => g.id)).toEqual(fx.groups.map((g) => g.id).sort());
    for (const exp of fx.groups) {
      const got = plan.find((g) => g.id === exp.id)!;
      expect(got.category, exp.id).toBe(exp.category);
      expect(got.memberIds, exp.id).toEqual(exp.members);
      expect(got.basis, exp.id).toBe(exp.basis);
    }
  });

  it('reproduces the category compatibility of the table-driven categories', () => {
    for (const exp of fx.groups) {
      if (!Object.keys(exp.compat).length) continue;
      const got = compatFor(exp.category);
      // A category outside the COMPAT table falls back to the capture-key slug at 1.0 plus catalogue children at 0.6 (children need the catalogue).
      for (const [slug, w] of Object.entries(got)) expect(exp.compat[slug], `${exp.id} ${slug}`).toBe(w);
    }
  });

  it('reproduces every candidate score and the decision of every group (scaled mode = the reference)', async () => {
    const plan = await run('scaled');
    let compared = 0;
    for (const exp of fx.groups) {
      const got = plan.find((g) => g.id === exp.id)!;
      expect(got.scoredWithPhoto, `${exp.id} scored with photo`).toBe(exp.candidates.length > 0 && exp.candidates[0]!.appearance !== null);
      expect(got.decision, `${exp.id} ${exp.category} decision`).toBe(exp.decision);
      expect(got.thresholdUsed, `${exp.id} threshold`).toBeCloseTo(exp.thresholdUsed, 3);
      expect(got.stats.weights, exp.id).toBe(exp.candidates.length && exp.candidates[0]!.appearance !== null ? 'photo' : 'no-photo');
      // The same three products; their order may only swap where the reference's own scores are within 0.003 (sizes are rounded to 3 decimals here).
      expect(got.candidates.map((c) => c.productId).sort(), `${exp.id} top candidates`).toEqual(exp.candidates.map((c) => c.productId).sort());
      const rank = new Map(got.candidates.map((c, i) => [c.productId, i]));
      exp.candidates.forEach((a, i) => exp.candidates.slice(i + 1).forEach((b) => {
        if (a.score - b.score > 0.003) expect(rank.get(a.productId)!, `${exp.id} order`).toBeLessThan(rank.get(b.productId)!);
      }));
      exp.candidates.forEach((e) => {
        const c = got.candidates.find((x) => x.productId === e.productId)!;
        const i = rank.get(e.productId);
        // The fixture rounds sizes to 3 decimals (the reference's own rounding of what it printed), so a score can differ in the 3rd decimal.
        near(c.score, e.score, 0.01, `${exp.id}#${i} score`);
        near(c.scoreRaw, e.scoreRaw, 0.01, `${exp.id}#${i} score_raw`);
        near(c.scoreTinted, e.scoreTinted, 0.01, `${exp.id}#${i} score_tinted`);
        near(c.components.sizeRaw, e.sizeRaw, 0.02, `${exp.id}#${i} size_raw`);
        near(c.components.sizeScaled, e.sizeScaled, 0.02, `${exp.id}#${i} size_scaled`);
        // The scale grid has a 0.01 step and the error curve is flat near its optimum: a sub-millimetre size difference moves the best step by a few.
        expect(Math.abs(c.components.scale - e.scale), `${exp.id}#${i} scale`).toBeLessThanOrEqual(0.05);
        expect(c.components.fitsScaled, `${exp.id}#${i} fits_scaled`).toBe(e.fitsScaled);
        if (e.colour !== null && colours.has(e.productId)) near(c.components.colour!, e.colour, 0.002, `${exp.id}#${i} colour`);
        compared++;
      });
    }
    expect(compared).toBeGreaterThan(100);
  });

  it('production mode (scale 1, fits_raw) only differs from the reference where scaling changed the answer', async () => {
    const scaled = await run('scaled');
    const raw = await run('raw');
    let flips = 0;
    for (const g of raw) {
      const s = scaled.find((x) => x.id === g.id)!;
      if (g.decision !== s.decision) flips++;
      if (g.decision === 'benzer') expect(g.candidates[0]!.components.fitsRaw, g.id).toBe(true);
      // A curtain group that takes the family of a photographed one is `benzer` without a threshold (reference behaviour).
      if (g.decision === 'benzer' && !g.reason.startsWith('curtain family')) expect(g.candidates[0]!.score, g.id).toBeGreaterThanOrEqual(g.thresholdUsed);
    }
    // Raw can only lose matches (the +-15 % scale is a bonus the editor cannot place): never gain one.
    expect(raw.filter((g) => g.decision === 'benzer').length).toBeLessThanOrEqual(scaled.filter((g) => g.decision === 'benzer').length);
    expect(flips).toBeLessThan(fx.groups.length / 2);
  });

  it('production configuration (raw ranking, SigLIP 2 only, no material) on the same room: a regression snapshot of how far it moves from the reference', async () => {
    // Measured, not expected from the reference: dropping DINOv2 and the text-tower material term shifts every appearance score and the thresholds
    // (0.60 / 0.70) were calibrated without that. The numbers below pin today's behaviour so a change is noticed; P1d must re-derive the thresholds.
    const reference = await run('scaled');
    const production = await run('raw', true);
    const benzer = (p: PlanGroup[]) => p.filter((g) => g.decision === 'benzer').length;
    const flips = production.filter((g) => g.decision !== reference.find((r) => r.id === g.id)!.decision).length;
    // M9-7a S5 (matcher p1b.4): production scores a fronted product the way the editor places it (no w/d swap); the numbers below moved from
    // { production: 30, flips: 10 } because of the five groups listed in the next test.
    expect({ reference: benzer(reference), production: benzer(production), flips }).toEqual({ reference: 38, production: 28, flips: 12 });
  });

  it('M9-7a S5: every group of the owner scan whose production result moves when only front-less products may swap, and why', async () => {
    const before = await run('raw', true, 'all');
    const after = await run('raw', true, 'frontless');
    const sw = (c: PlanGroup['candidates'][number] | undefined) => (c ? (c.components.swapped ? 'swapped' : 'direct') : 'none');
    const moved = after.flatMap((g) => {
      const a = before.find((x) => x.id === g.id)!;
      const top = (x: PlanGroup) => x.candidates[0];
      const changed = a.decision !== g.decision || top(a)?.productId !== top(g)?.productId || sw(top(a)) !== sw(top(g)) || Math.abs((top(a)?.score ?? 0) - (top(g)?.score ?? 0)) > 1e-9;
      return changed ? [`${g.category}: ${a.decision} -> ${g.decision}, top ${sw(top(a))} -> ${sw(top(g))}`] : [];
    });
    // All five are fronted products (hob, oven, chair, two cabinets) that were scored sideways before. Reasons: hob and oven keep their keep-box decision (the
    // direct fit is as bad as the sideways one) with a slightly lower score; the chair and one cabinet used to pass `fits` only turned 90 degrees, which the
    // editor never places (the front decides, M9-7a), so they are no longer a match; the other cabinet keeps its match, scored direct.
    expect(moved).toEqual([
      'appliances.hob: keep-box -> keep-box, top swapped -> direct',
      'appliances.oven: keep-box -> keep-box, top swapped -> direct',
      'seating.chair: benzer -> keep-box, top swapped -> direct',
      'storage.cabinet: benzer -> keep-box, top swapped -> none',
      'storage.cabinet: benzer -> benzer, top swapped -> direct',
    ]);
    // No front-less group moved: the rule only touches fronted products.
    expect(after.filter((g) => ['tables.coffee', 'textiles.rug', 'lighting.chandelier', 'decor.plant'].includes(g.category)).every((g) => !moved.some((m) => m.startsWith(g.category)))).toBe(true);
  });
});
