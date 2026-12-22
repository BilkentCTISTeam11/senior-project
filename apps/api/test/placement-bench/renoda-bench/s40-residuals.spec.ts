import 'reflect-metadata';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assessCard, semanticSceneOf } from '../../../src/ai/chat/semantic-chat';
import { correctionIntegrity } from '../../../src/ai/chat/semantic-correction';
import { compareSemanticIntent, observedIntentFromPlacement, validateSemanticExtraction, type SemanticExtraction, type SemanticSceneIdentity } from '../../../src/ai/chat/semantic-verifier';
import type { Placement } from '../../../src/ai/chat/chat.events';
import { canonicalResidualLists, canonicalResiduals, droppedResiduals, matchResiduals, sameResidual } from '../../../src/ai/propose/residuals';
import { S34_CASES } from '../../live/renoda-s34-cases';
import { DESIGN_ID, sceneOf } from './plan-cases';
import { samePoseExactly } from './geometry';
import { OWNER, chatTools, planOf, proposeCard, restoreEnv, setEnv, ON } from './s31-wiring';

/*
 * S4.0 W2 (A): one canonical residual. Evidence labels:
 *   [archived-response replay]  the model's first reply recorded by the S3.4 live run (docs/evals-plans/S3_4_results/first-attempts-s34.jsonl, keys S09:en,
 *                               S10:tr) or by S3.3 (s33-recorded-first-attempts.json C14:tr = anchor A2) is fed to the REAL ChatDesignTools and the REAL
 *                               service plan path. No provider call.
 *   [constructed]               hand-written inputs. The verifier's own extraction of the user message (a model call in production) is CONSTRUCTED here
 *                               from the user's literal words, because its real output on these cases was not archived (only its verdict codes were).
 */
afterEach(restoreEnv);
const OUT = '/tmp/renoda-s4-0';
const record = (key: string, value: unknown) => { mkdirSync(OUT, { recursive: true }); appendFileSync(`${OUT}/w2-residuals-evidence.jsonl`, JSON.stringify({ key, value }) + '\n'); };

const ATTEMPTS = resolve(__dirname, '../../../../../docs/evals-plans/S3_4_results/first-attempts-s34.jsonl');
const s34 = Object.fromEntries(readFileSync(ATTEMPTS, 'utf8').split('\n').filter(Boolean).map(l => { const r = JSON.parse(l) as { key: string; reply: { calls: { input: Record<string, unknown> }[]; text: string } }; return [r.key, r.reply]; }));
const S33 = resolve(__dirname, 's33-recorded-first-attempts.json');
const c14tr = (JSON.parse(readFileSync(S33, 'utf8')) as { records: { key: string; rawInput: Record<string, unknown>; text: string }[] }).records.find(r => r.key === 'C14:tr')!;

interface Replay { label: string; caseId: string; lang: 'en' | 'tr'; input: Record<string, unknown>; target: string; dx: number; dz: number; quotes: { movement: string; residual: string }[]; residualText: string }
const REPLAYS: Replay[] = [
  { label: 'S09:en', caseId: 'S09', lang: 'en', input: s34['S09:en']!.calls[0]!.input, target: 'shelf-1', dx: -0.3, dz: 0, residualText: 'Repaint the wall behind the bookcase green',
    quotes: [{ movement: 'Slide the bookcase 30 cm west', residual: 'repaint the wall behind it green' }, { movement: 'Slide the bookcase 30 cm west', residual: 'repaint the wall' }] },
  { label: 'S10:tr', caseId: 'S10', lang: 'tr', input: s34['S10:tr']!.calls[0]!.input, target: 'tv-1', dx: 0, dz: 0.2, residualText: 'Duvarlara desenli duvar kâğıdı yapıştırma',
    quotes: [{ movement: 'TV ünitesini 20 cm güneye indir', residual: 'duvarlara desenli duvar kâğıdı yapıştır' }, { movement: 'TV ünitesini 20 cm güneye indir', residual: 'desenli duvar kâğıdı yapıştır' }] },
  { label: 'A2 (C14:tr)', caseId: 'A2', lang: 'tr', input: c14tr.rawInput, target: 'table-1', dx: 0, dz: -0.3, residualText: 'Duvarı maviye boyama',
    quotes: [{ movement: 'Sehpayı 30 cm kuzeye al', residual: 'duvarı maviye boya' }] },
];
const caseOf = (id: string) => S34_CASES.find(c => c.id === id)!;
const withRecovery = async <T>(fn: () => Promise<T>): Promise<T> => { const saved = process.env.AI_TOOL_RECOVERY; process.env.AI_TOOL_RECOVERY = 'on'; try { return await fn(); } finally { if (saved === undefined) delete process.env.AI_TOOL_RECOVERY; else process.env.AI_TOOL_RECOVERY = saved; } };
type Rearrange = Extract<Placement, { kind: 'rearrange' }>;
type Dest = NonNullable<SemanticExtraction['moves'][number]['clauses'][number]['destination']>;

/** The replayed first reply through the real tool (flag AI_TOOL_RECOVERY on, as in arm B). */
async function cardOf(r: Replay, over: Record<string, unknown> = {}) {
  const c = caseOf(r.caseId);
  setEnv(ON);
  const result = await withRecovery(() => chatTools({ room: c.room, items: c.items }).execute('propose_rearrange', { ...r.input, ...over }, OWNER, undefined, { userRequest: c.brief[r.lang]! }));
  expect(result.is_error, result.content).toBeUndefined();
  return { c, result, plan: planOf(result), placement: result.placement as Rearrange };
}
const sceneIdentityOf = async (r: Replay): Promise<SemanticSceneIdentity> => {
  const c = caseOf(r.caseId);
  const view = await chatTools({ room: c.room, items: c.items }).execute('get_my_design', { designId: DESIGN_ID }, OWNER, undefined, { semanticRead: true });
  const scene = semanticSceneOf(view.content);
  expect(scene).toBeDefined();
  return scene!;
};
const destinationOf = (r: Replay): Dest => ({ kind: 'displacement', direction: r.dx < 0 ? 'west' : r.dz > 0 ? 'south' : 'north', distanceM: Math.abs(r.dx || r.dz) }) as Dest;
/** The extraction a verifier model would return for the user's words (constructed): the move, plus the residual quoted from the user's own text. */
function extractionOf(r: Replay, userText: string, residual: { status: 'deferred' | 'unsupported'; quote: string }, movement: string, scene: SemanticSceneIdentity) {
  expect(userText).toContain(residual.quote);
  expect(userText).toContain(movement);
  return validateSemanticExtraction({ userText, scene }, {
    moves: [{ targetId: r.target, mode: 'move', quote: movement, clauses: [{ destination: destinationOf(r), quote: movement }] }],
    keep: [], prohibitions: [], residuals: [residual], unknowns: [],
  });
}

describe('[constructed] one canonical residual (propose/residuals.ts)', () => {
  // sameResidual(required, observed) is directional: the user's requirement must be wholly inside the card row.
  it.each([
    ['EN paraphrase (extra qualifier on the card side)', 'repaint the wall green', 'Repaint the wall behind the bookcase green'],
    ['EN inflection and punctuation', 'paint the wall blue', 'Paint the walls blue.'],
    ['TR suffix (-ma / bare stem)', 'duvarı maviye boya', 'Duvarı maviye boyama'],
    ['TR diacritics (kâğıdı / kağıdı), suffixes and word order', 'desenli duvar kağıdı yapıştır', 'Duvarlara desenli duvar kâğıdı yapıştırma'],
    ['the card row also covers more', 'paint the wall blue', 'paint the wall blue and hang a picture'],
  ])('%s names the same requirement', (_label, required, observed) => { expect(sameResidual(required, observed)).toBe(true); });
  it.each([
    ['a different requirement on the same object', 'paint the wall blue', 'hang a picture on the wall'],
    ['a lone shared noun', 'wall', 'paint the wall blue'],
    ['a different TR requirement', 'duvarı maviye boya', 'perdeyi değiştir'],
    ['stop-word overlap only', 'move the sofa', 'tidy the shelf'],
    ['different surface (reviewer H1)', 'paint the wall green', 'paint the ceiling green'],
    ['different colour (reviewer H1)', 'paint the wall green', 'paint the wall blue'],
    ['different object, short token (reviewer H1)', 'move the TV to the corner', 'move the sofa to the corner'],
    ['different object under the same relation (reviewer H1)', 'put the rug under the table', 'put the lamp under the table'],
    ['different operation, same surface (reviewer H1)', 'wallpaper the wall', 'paint the wall'],
    ['half of a merged requirement (round 2)', 'paint the wall and the ceiling', 'paint the wall'],
    ['negation (round 2)', 'paint the wall', 'do not paint the wall'],
    ['prefix merge (round 2)', 'paint the bed', 'paint the bedroom'],
  ])('%s is NOT the same requirement', (_label, a, b) => { expect(sameResidual(a, b)).toBe(false); });

  it('matching is ONE-TO-ONE and reports both directions: a omitted requirement and an invented residual', () => {
    const required = [{ text: 'paint the wall blue', status: 'deferred' as const }, { text: 'hang a picture', status: 'unsupported' as const }];
    const observed = [{ text: 'Paint the wall blue.', status: 'unsupported' as const }, { text: 'tidy the shelf', status: 'deferred' as const }];
    const match = matchResiduals(required, observed);
    expect(match.missing).toEqual([1]);
    expect(match.unmatched).toEqual([1]);
    expect(match.paired.get(0)).toEqual([0]);
  });
  it('two required residuals cannot both pair with one card row (the second is reported missing)', () => {
    const match = matchResiduals([{ text: 'paint the wall green', status: 'deferred' }, { text: 'paint the wall green please', status: 'deferred' }], [{ text: 'Paint the wall green', status: 'deferred' }]);
    expect(match.missing).toHaveLength(1);
    expect(match.unmatched).toEqual([]);
  });
  it('canonicalResiduals: ledger order, exact duplicates (either category) collapse to the stronger status, paraphrases are never dropped', () => {
    expect(canonicalResiduals({ unsupported: ['in the corner', ' Paint the wall. '], deferred: ['paint the wall', 'Paint the wall blue', ''] })).toEqual([
      { text: 'in the corner', status: 'unsupported' }, { text: 'Paint the wall.', status: 'unsupported' }, { text: 'Paint the wall blue', status: 'deferred' }]);
    expect(canonicalResidualLists({ unsupported: ['a thing'], deferred: ['A thing!', 'other'] })).toEqual({ unsupported: ['a thing'], deferred: ['other'] });
  });
  it('droppedResiduals counts repeats and (for a correction) the category', () => {
    const before = [{ text: 'a b c d', status: 'deferred' as const }, { text: 'a b c d', status: 'deferred' as const }];
    expect(droppedResiduals(before, [{ text: 'A b c d.', status: 'deferred' }])).toHaveLength(1);
    expect(droppedResiduals(before.slice(0, 1), [{ text: 'a b c d', status: 'unsupported' }], { sameStatus: true })).toHaveLength(1);
    expect(droppedResiduals(before.slice(0, 1), [{ text: 'a b c d', status: 'unsupported' }])).toHaveLength(0);
  });
});

describe.each(REPLAYS)('[archived-response replay] $label: movement + a surface finish in `deferred`', (r) => {
  it('the replayed call becomes ONE valid plan card whose residual is kept verbatim (tool boundary)', async () => {
    const { plan, result } = await cardOf(r);
    expect(JSON.parse(result.content.split('\n')[1]!).normalized).toEqual(['LEGACY_MOVE_TO_ACTION']);
    expect(plan.actions).toHaveLength(1);
    expect(plan.actions[0]!.targetId).toBe(r.target);
    expect(plan.deferred).toEqual([r.residualText]);
    expect(plan.unsupported).toBeUndefined();
  });

  it('the service plan path gives a PARTIAL, approval-gated preview; the residual is in the response; an independent measurement agrees (ledger + response boundary)', async () => {
    const { c, plan } = await cardOf(r);
    const out = await proposeCard({ room: c.room, items: c.items }, plan);
    expect(out.error, JSON.stringify(out.details)).toBeUndefined();
    const report = out.out!.plan!;
    expect(report).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    expect(report.residual).toEqual([{ text: r.residualText, status: 'deferred' }]);
    expect(report.failures).toEqual(expect.arrayContaining([{ category: 'missing_requirement', code: 'RESIDUAL_DEFERRED', detail: r.residualText.slice(0, 80) }]));
    // Independent geometry (geometry.ts, not the executor's measures): the target moved as asked (tolerance 2 cm), everything else is pose-exact.
    const start = sceneOf(c), final = out.out!.scene;
    const moved = final.items.find(i => i.id === r.target)!, before = start.items.find(i => i.id === r.target)!;
    expect(moved.position.x - before.position.x).toBeCloseTo(r.dx, 1);
    expect(moved.position.z - before.position.z).toBeCloseTo(r.dz, 1);
    expect(Math.abs(moved.position.x - before.position.x - r.dx)).toBeLessThanOrEqual(0.02);
    expect(Math.abs(moved.position.z - before.position.z - r.dz)).toBeLessThanOrEqual(0.02);
    for (const item of start.items.filter(i => i.id !== r.target && i.parentItemId !== r.target)) {
      expect(samePoseExactly(item as never, final.items.find(i => i.id === item.id) as never), item.id).toBe(true);
    }
    record(`${r.label}:preview`, { outcome: report.outcome, requiresApproval: report.requiresApproval, residual: report.residual, movedDelta: [moved.position.x - before.position.x, moved.position.z - before.position.z] });
  });

  it('verifier: an extraction of the user\'s own words (status deferred) matches the card, no false positive (SEMANTIC_RESIDUAL_MISSING / UNMATCHED gone)', async () => {
    const { c, placement } = await cardOf(r);
    const userText = c.brief[r.lang]!;
    const scene = await sceneIdentityOf(r);
    for (const q of r.quotes) {
      const extraction = extractionOf(r, userText, { status: 'deferred', quote: q.residual }, q.movement, scene);
      expect(extraction.ok, JSON.stringify((extraction as { issues?: unknown }).issues)).toBe(true);
      const verdict = compareSemanticIntent(extraction, observedIntentFromPlacement(placement));
      expect(verdict.issues, JSON.stringify(verdict.issues)).toEqual([]);
      expect(verdict.status).toBe('partial');
      expect(verdict.residuals).toEqual([{ text: q.residual, status: 'deferred' }]);
      record(`${r.label}:verifier-deferred`, { quote: q.residual, status: verdict.status, residuals: verdict.residuals });
    }
  });

  it('category mismatch is not silent: the extraction says unsupported, the card promises a separate step (deferred) = recoverable overclaim, residual kept as unsupported', async () => {
    const { c, placement } = await cardOf(r);
    const scene = await sceneIdentityOf(r);
    const q = r.quotes[0]!;
    const verdict = compareSemanticIntent(extractionOf(r, c.brief[r.lang]!, { status: 'unsupported', quote: q.residual }, q.movement, scene), observedIntentFromPlacement(placement));
    expect(verdict.status).toBe('recoverable');
    expect(verdict.issues.map(i => i.code)).toEqual(['SEMANTIC_RESIDUAL_STATUS_MISMATCH']);
    expect(verdict.residuals).toEqual([{ text: q.residual, status: 'unsupported' }]);
    // the conservative direction (card unsupported, extraction deferred) is accepted and stays unsupported
    const conservative = cardOf(r, { deferred: undefined, unsupported: [r.residualText] });
    const card2 = (await conservative).placement;
    const ok = compareSemanticIntent(extractionOf(r, c.brief[r.lang]!, { status: 'deferred', quote: q.residual }, q.movement, scene), observedIntentFromPlacement(card2));
    expect(ok).toMatchObject({ status: 'partial', issues: [], residuals: [{ status: 'unsupported' }] });
  });

  it('assessCard (the production comparison, scripted extraction, no provider): verified, nothing to retry, no failures', async () => {
    const { c, placement } = await cardOf(r);
    const userText = c.brief[r.lang]!, scene = await sceneIdentityOf(r);
    const q = r.quotes[0]!;
    const extraction = { moves: [{ targetId: r.target, mode: 'move', quote: q.movement, clauses: [{ destination: destinationOf(r), quote: q.movement }] }],
      keep: [], prohibitions: [], residuals: [{ status: 'deferred', quote: q.residual }], unknowns: [] };
    const generate = async () => ({ message: { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(extraction) }] } }) as never;
    const check = await assessCard(userText, placement, scene, generate);
    expect(check).toEqual({ verified: true, retryable: false, failures: [] });
  });

  it('GENUINE omission is still caught: a card that dropped the residual is RESIDUAL_MISSING (recoverable)', async () => {
    const { c, placement } = await cardOf(r, { deferred: undefined });
    expect(placement.planProposal?.deferred).toBeUndefined();
    const scene = await sceneIdentityOf(r);
    const q = r.quotes[0]!;
    const verdict = compareSemanticIntent(extractionOf(r, c.brief[r.lang]!, { status: 'deferred', quote: q.residual }, q.movement, scene), observedIntentFromPlacement(placement));
    expect(verdict.status).toBe('recoverable');
    expect(verdict.issues.map(i => i.code)).toEqual(['SEMANTIC_RESIDUAL_MISSING']);
  });

  it('a residual the user never asked for is still RESIDUAL_UNMATCHED', async () => {
    const { c, placement } = await cardOf(r, { deferred: ['Rearrange the kitchen cupboards completely'] });
    const scene = await sceneIdentityOf(r);
    const q = r.quotes[0]!;
    const verdict = compareSemanticIntent(extractionOf(r, c.brief[r.lang]!, { status: 'deferred', quote: q.residual }, q.movement, scene), observedIntentFromPlacement(placement));
    expect(verdict.issues.map(i => i.code).sort()).toEqual(['SEMANTIC_RESIDUAL_MISSING', 'SEMANTIC_RESIDUAL_UNMATCHED']);
  });

  it('a correction may not remove, re-categorise or replace the residual; keeping it (even re-cased) is fine', async () => {
    const { placement: first } = await cardOf(r);
    const variant = (patch: { deferred?: string[]; unsupported?: string[] }) => ({ ...first, planProposal: { ...first.planProposal!, deferred: undefined, unsupported: undefined, ...patch } }) as Rearrange;
    const codes = (next: Rearrange) => correctionIntegrity(first, next).map(f => f.code);
    expect(codes(first)).toEqual([]);
    expect(codes(variant({ deferred: [r.residualText.toUpperCase()] }))).toEqual([]);
    expect(codes(variant({}))).toEqual(['CORRECTION_RESIDUAL_DROPPED']);
    expect(codes(variant({ unsupported: [r.residualText] }))).toEqual(['CORRECTION_RESIDUAL_DROPPED']);
    expect(codes(variant({ deferred: ['wall'] }))).toEqual(['CORRECTION_RESIDUAL_DROPPED']);
    expect(codes(variant({ deferred: [r.residualText, 'one more residual'] }))).toEqual([]);
  });
});

describe('[constructed] the defect before S4.0, kept as documentation', () => {
  it('the old comparison key was the exact [text, status] pair, so every replayed pair above differed on text or on status', () => {
    const oldKey = (text: string, status: string) => JSON.stringify([text.trim(), status]);
    for (const r of REPLAYS) for (const q of r.quotes) {
      expect(oldKey(r.residualText, 'deferred')).not.toBe(oldKey(q.residual, 'deferred'));
      expect(oldKey(r.residualText, 'deferred')).not.toBe(oldKey(r.residualText, 'unsupported'));
    }
  });
});
