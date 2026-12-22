import { describe, expect, it, vi } from 'vitest';
import { AiChatCreditsError, AiError } from '../ai.errors';
import { AiHttpException } from '../ai-http';
import { ChatError } from './chat.events';
import type { PlanProposal } from '../propose/plan-proposal';
import type { Placement } from './chat.events';
import {
  buildSemanticExtractionRequest, compareSemanticIntent, extractSemanticIntent, observedIntentFromPlacement,
  semanticExtractionProvider, validateSemanticExtraction, type ScopedSemanticProhibition, type SemanticExtraction,
  type SemanticSceneIdentity,
} from './semantic-verifier';

type Rearrange = Extract<Placement, { kind: 'rearrange' }>;
type Destination = PlanProposal['actions'][number]['destination'][number];
const items = [
  { itemId: 'table-1', category: 'sehpa', name: 'Coffee table', atM: { x: 1, z: 2 } },
  { itemId: 'chair-1', category: 'berjer', name: 'Armchair', atM: { x: 2, z: 3 } },
  { itemId: 'sofa-1', category: 'kanepe' },
  { itemId: 'tv-1', category: 'tv-unitesi' },
  { itemId: 'lamp-1', category: 'lamba', parentItemId: 'table-1' },
];
const scene: SemanticSceneIdentity = { designId: 'design-1', designVersion: 4, items };
const empty = (): SemanticExtraction => ({ moves: [], keep: [], prohibitions: [], residuals: [], unknowns: [] });
const move = (targetId: string, quote: string, destination: Destination, mode: 'move' | 'achieve' | 'maintain' = 'move') => ({
  targetId, mode, quote, clauses: [{ destination, quote }],
});
const north = { kind: 'displacement', direction: 'north', distanceM: 0.3 } as const;
const south = { kind: 'displacement', direction: 'south', distanceM: 0.5 } as const;
const legacy = (changes: Partial<Rearrange> = {}): Rearrange => ({
  designId: 'design-1', designVersion: 4, kind: 'rearrange', products: [], moveItemIds: ['table-1'], canonicalDestination: [north], ...changes,
});
const card = (userRequest: string, actions: PlanProposal['actions'], extra: Partial<PlanProposal> = {}): Rearrange => ({
  designId: 'design-1', designVersion: 4, kind: 'rearrange', products: [],
  planProposal: { designId: 'design-1', designVersion: 4, userRequest, actions, ...extra },
});
const action = (id: string, targetId: string, destination: Destination[], mode: 'move' | 'achieve' | 'maintain' = 'move') => ({ id, targetId, mode, destination });
const expected = (userText: string, intent: Partial<SemanticExtraction>) => validateSemanticExtraction({ userText, scene }, { ...empty(), ...intent });
const codeList = (result: ReturnType<typeof compareSemanticIntent>) => result.issues.map(({ code }) => code);

describe('semantic extraction', () => {
  it('makes a single structured request from verbatim user text and projected scene identity', async () => {
    const userText = '  Sehpayı 30 cm kuzeye al.\n';
    const quote = 'Sehpayı 30 cm kuzeye al.';
    const data = { ...empty(), moves: [move('table-1', quote, north)] };
    const contaminated = {
      ...scene, candidate: 'HIDDEN_CARD', items: [{ ...items[0]!, candidate: 'HIDDEN_ITEM', atM: { x: 1, z: 2, proposal: 'HIDDEN_COORD' } }],
    };
    const generate = vi.fn(async (request: ReturnType<typeof buildSemanticExtractionRequest>) => request.parse(data));
    const result = await extractSemanticIntent({ userText, scene: contaminated, generate });
    expect(result).toMatchObject({ ok: true, attribution: 'model_attributed', intent: data });
    expect(generate).toHaveBeenCalledTimes(1);
    const request = generate.mock.calls[0]![0];
    expect(request.schema).toBe(semanticExtractionProvider.schema);
    expect(semanticExtractionProvider.optionalParams).toBeLessThanOrEqual(10);
    expect(request.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: JSON.stringify({
      userText, scene: { items: [items[0]] },
    }) }] }]);
    expect(JSON.stringify(request)).not.toContain('HIDDEN_');
  });

  it.each(['SEHPAYI', 'Sehpayi', 'Sehpayı  30 cm', ' '])('rejects altered or blank evidence %j', (quote) => {
    const extraction = expected('Sehpayı 30 cm kuzeye al ve duvarı maviye boya.', {
      moves: [move('table-1', quote, north)], residuals: [{ status: 'deferred', quote: 'duvarı maviye boya' }],
    });
    expect(extraction).toMatchObject({ ok: false, attribution: 'model_attributed', issues: [
      { code: 'SEMANTIC_QUOTE_INVALID', requirementId: 'moves.0' },
      { code: 'SEMANTIC_QUOTE_INVALID', requirementId: 'moves.0.clauses.0' },
    ] });
    expect(extraction.residuals).toEqual([{ status: 'deferred', text: 'duvarı maviye boya' }]);
  });

  it('rejects a fake clause quote, unknown scene ids and undeclared output fields', () => {
    const userText = 'Move the table closer to the chair.';
    const extraction = expected(userText, { moves: [{
      ...move('table-1', userText, { kind: 'closer', referenceId: 'unknown' }),
      clauses: [{ destination: { kind: 'closer', referenceId: 'unknown' }, quote: 'towards the chair' }],
    }] });
    expect(extraction).toMatchObject({ ok: false, issues: [
      { code: 'SEMANTIC_QUOTE_INVALID', requirementId: 'moves.0.clauses.0' },
      { code: 'SEMANTIC_EXTRACTION_ID_UNKNOWN', category: 'wrong_reference', requirementId: 'moves.0.clauses.0' },
    ] });
    expect(validateSemanticExtraction({ userText, scene }, { ...empty(), candidate: [] })).toMatchObject({
      ok: false, issues: [{ code: 'SEMANTIC_EXTRACTION_INVALID' }],
    });
  });

  it('fails closed for empty output, ambiguous obligations, and provider failure', async () => {
    const observed = observedIntentFromPlacement(undefined);
    const userText = 'Move one of those.';
    expect(compareSemanticIntent(expected(userText, {}), observed)).toMatchObject({ status: 'terminal', issues: [{ code: 'SEMANTIC_EXTRACTION_EMPTY' }] });
    expect(compareSemanticIntent(expected(userText, { unknowns: [{ reason: 'ambiguous_target', quote: 'one of those' }] }), observed)).toMatchObject({
      status: 'terminal', issues: [{ code: 'SEMANTIC_REQUIREMENT_UNKNOWN', detail: 'ambiguous_target' }],
    });
    const generate = vi.fn().mockRejectedValue(new AiError('AI_PROVIDER_ERROR'));
    expect(await extractSemanticIntent({ scene, userText, generate })).toMatchObject({ ok: false, issues: [{
      code: 'SEMANTIC_EXTRACTION_UNAVAILABLE', disposition: 'terminal', detail: 'AI_PROVIDER_ERROR',
    }] });
    // A timeout is still an unavailable check (the caller asks one clarification question).
    generate.mockRejectedValueOnce(new AiError('AI_TIMEOUT'));
    expect(await extractSemanticIntent({ scene, userText, generate })).toMatchObject({ ok: false, issues: [{ code: 'SEMANTIC_EXTRACTION_UNAVAILABLE', detail: 'AI_TIMEOUT' }] });
    generate.mockClear();
    expect(await extractSemanticIntent({ scene, userText: ' ', generate })).toMatchObject({ ok: false });
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([
    ['CHAT_TURN_LIMIT', new ChatError('CHAT_TURN_LIMIT')],
    ['the client refusal against the turn ceiling', new AiChatCreditsError()],
    ['AI_USER_BUDGET_EXCEEDED', new AiHttpException(429, 'AI_USER_BUDGET_EXCEEDED', 'budget')],
    ['AI_BUDGET_EXCEEDED', new AiError('AI_BUDGET_EXCEEDED')],
    ['AI_ABORTED', new AiError('AI_ABORTED')],
  ])('rethrows a fatal budget / abort error (%s) instead of masking it as an unavailable extraction', async (_name, error) => {
    const generate = vi.fn().mockRejectedValue(error);
    await expect(extractSemanticIntent({ scene, userText: 'Move the chair 20 cm west.', generate })).rejects.toBe(error);
  });
});

describe('semantic comparison', () => {
  it('binds each metric amount and direction to its own target regardless of action order', () => {
    const a = 'Move the coffee table 30 cm north';
    const b = 'move the TV unit 50 cm south';
    const userText = `${a} and ${b}.`;
    const extraction = expected(userText, { moves: [move('table-1', a, north), move('tv-1', b, south)] });
    const correct = observedIntentFromPlacement(card(userText, [action('a2', 'tv-1', [south]), action('a1', 'table-1', [{ ...north, frame: 'world' }])]));
    expect(compareSemanticIntent(extraction, correct)).toEqual({ status: 'match', issues: [], residuals: [], attribution: 'model_attributed' });
    const swapped = observedIntentFromPlacement(card(userText, [action('a2', 'tv-1', [north]), action('a1', 'table-1', [south])]));
    const verdict = compareSemanticIntent(extraction, swapped);
    expect(verdict.status).toBe('recoverable');
    expect(verdict.issues).toEqual(expect.arrayContaining(['a1', 'a2'].flatMap(actionId => [
      expect.objectContaining({ code: 'SEMANTIC_DIRECTION_MISMATCH', actionId }),
      expect.objectContaining({ code: 'SEMANTIC_DISTANCE_MISMATCH', actionId }),
    ])));
  });

  it('matches unordered between references and compound clauses, and checks mode, qualitative amount and the comparative reference', () => {
    const userText = 'The armchair should be between the sofa and table, a little closer to the table.';
    const between = { kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'table-1' } as const;
    const closer = { kind: 'closer', referenceId: 'table-1', amount: 'little' } as const;
    const extraction = expected(userText, { moves: [{ ...move('chair-1', userText, between, 'achieve'), clauses: [
      { destination: between, quote: 'between the sofa and table' }, { destination: closer, quote: 'a little closer to the table' },
    ] }] });
    const reordered = { ...between, referenceId: 'table-1', otherReferenceId: 'sofa-1' };
    const correct = card(userText, [action('a1', 'chair-1', [closer, reordered], 'achieve')]);
    expect(compareSemanticIntent(extraction, observedIntentFromPlacement(correct)).status).toBe('match');
    const differing = card(userText, [action('a1', 'chair-1', [{ ...closer, referenceId: 'sofa-1', amount: 'significant' }, reordered])]);
    expect(codeList(compareSemanticIntent(extraction, observedIntentFromPlacement(differing)))).toEqual([
      'SEMANTIC_MODE_MISMATCH', 'SEMANTIC_REFERENCE_MISMATCH', 'SEMANTIC_AMOUNT_MISMATCH',
    ]);
  });

  it('detects a change from view-relative to cardinal directions and flags novel moves and clauses', () => {
    const userText = 'Move the table 30 cm to the left.';
    const extraction = expected(userText, { moves: [move('table-1', userText, { ...north, direction: 'left' })] });
    const candidate = card(userText, [action('a1', 'table-1', [north, { kind: 'near', referenceId: 'chair-1' }]), action('a2', 'new-id', [south])]);
    expect(codeList(compareSemanticIntent(extraction, observedIntentFromPlacement(candidate)))).toEqual(expect.arrayContaining([
      'SEMANTIC_DIRECTION_MISMATCH', 'SEMANTIC_FRAME_MISMATCH', 'SEMANTIC_NOVEL_CLAUSE', 'SEMANTIC_NOVEL_MOVE', 'SEMANTIC_CANDIDATE_TARGET_UNKNOWN',
    ]));
  });

  it('checks a scoped prohibition, explicit keep coverage, and a move that would carry a kept item', () => {
    const userText = 'Move the chair 30 cm north, never south. Leave the lamp where it is.';
    const prohibition: ScopedSemanticProhibition = { targetId: 'chair-1', constraint: { kind: 'notDirection', direction: 'south' } };
    const extraction = expected(userText, { moves: [move('chair-1', 'Move the chair 30 cm north', north)],
      prohibitions: [{ ...prohibition, quote: 'never south' }], keep: [{ targetId: 'lamp-1', quote: 'Leave the lamp where it is' }],
    });
    const correct = legacy({ moveItemIds: ['chair-1'], keepItemIds: ['lamp-1'] });
    expect(compareSemanticIntent(extraction, observedIntentFromPlacement(correct, [prohibition])).status).toBe('match');
    const violating = card(userText, [action('a1', 'chair-1', [south]), action('a2', 'table-1', [north])]);
    const verdict = compareSemanticIntent(extraction, observedIntentFromPlacement(violating));
    expect(verdict).toMatchObject({ status: 'recoverable', issues: expect.arrayContaining([
      expect.objectContaining({ code: 'SEMANTIC_PROHIBITION_BREACH', actionId: 'a1' }),
      expect.objectContaining({ code: 'SEMANTIC_PROHIBITION_BREACH', actionId: 'a2' }),
      expect.objectContaining({ code: 'SEMANTIC_KEEP_MISSING' }),
      expect.objectContaining({ code: 'SEMANTIC_PROHIBITION_MISSING' }),
    ]) });
  });

  it('preserves a positive achieve requirement alongside a hold without making the extraction contradictory', () => {
    const userText = 'Slide the table 30 cm north so that the armchair ends up next to it. Do not move the armchair.';
    const extraction = expected(userText, { moves: [
      move('table-1', 'Slide the table 30 cm north', north),
      move('chair-1', 'the armchair ends up next to it', { kind: 'near', referenceId: 'table-1' }, 'achieve'),
    ], keep: [{ targetId: 'chair-1', quote: 'Do not move the armchair' }] });
    const verdict = compareSemanticIntent(extraction, observedIntentFromPlacement(legacy({ keepItemIds: ['chair-1'] })));
    expect(verdict).toMatchObject({ status: 'recoverable', issues: [{ code: 'SEMANTIC_MOVE_MISSING', requirementId: 'moves.1' }] });
  });

  it('compares both saved original poses of a swap and spots missing requirements', () => {
    const userText = 'Sehpayla berjer yer değiştirsin.';
    const table = { kind: 'original_pose_of', referenceId: 'chair-1' } as const;
    const chair = { kind: 'original_pose_of', referenceId: 'table-1' } as const;
    const extraction = expected(userText, { moves: [move('table-1', userText, table), move('chair-1', userText, chair)] });
    expect(compareSemanticIntent(extraction, observedIntentFromPlacement(card(userText, [action('a1', 'table-1', [table]), action('a2', 'chair-1', [chair])]))).status).toBe('match');
    expect(codeList(compareSemanticIntent(extraction, observedIntentFromPlacement(legacy())))).toContain('SEMANTIC_MOVE_MISSING');
  });

  it.each([
    ['Sehpayı 30 cm kuzeye al', 'duvarı maviye boya', ' ve '],
    ['Move the coffee table 30 cm north', 'paint the wall blue', ' and '],
  ])('retains the C14 residual when the legacy card omits it (%s)', (movement, painting, join) => {
    const userText = `${movement}${join}${painting}.`;
    const extraction = expected(userText, { moves: [move('table-1', movement, north)], residuals: [{ status: 'deferred', quote: painting }] });
    const first = compareSemanticIntent(extraction, observedIntentFromPlacement(legacy({ note: userText })));
    expect(first).toMatchObject({ status: 'recoverable', residuals: [{ status: 'deferred', text: painting }], issues: [{ code: 'SEMANTIC_RESIDUAL_MISSING' }] });
    const corrected = card(userText, [action('a1', 'table-1', [north])], { deferred: [painting] });
    expect(compareSemanticIntent(extraction, observedIntentFromPlacement(corrected), first)).toMatchObject({ status: 'partial', residuals: first.residuals, issues: [] });
    const reducedExtraction = expected(userText, { moves: [move('table-1', movement, north)] });
    expect(compareSemanticIntent(reducedExtraction, observedIntentFromPlacement(legacy()), first)).toMatchObject({
      status: 'recoverable', residuals: first.residuals, issues: [{ code: 'SEMANTIC_RESIDUAL_MISSING' }],
    });
  });

  it('rejects conflicting card views, stale identity and contradictory extraction', () => {
    const userText = 'Move the table 30 cm north and leave it where it is.';
    const basic = { moves: [move('table-1', 'Move the table 30 cm north', north)] };
    const extraction = expected(userText, basic);
    const plan = card(userText, [action('a1', 'table-1', [north])]);
    const conflict = { ...plan, moveItemIds: ['chair-1'], canonicalDestination: [south] };
    expect(compareSemanticIntent(extraction, observedIntentFromPlacement(conflict))).toMatchObject({ status: 'terminal', issues: [
      { code: 'SEMANTIC_PLACEMENT_VIEW_CONFLICT', detail: 'moveItemIds' }, { code: 'SEMANTIC_PLACEMENT_VIEW_CONFLICT', detail: 'destination' },
    ] });
    expect(codeList(compareSemanticIntent(extraction, observedIntentFromPlacement(legacy({ designVersion: 3 }))))).toContain('SEMANTIC_SCENE_STALE');
    const inconsistent = expected(userText, { ...basic, keep: [{ targetId: 'table-1', quote: 'leave it where it is' }] });
    expect(compareSemanticIntent(inconsistent, observedIntentFromPlacement(plan))).toMatchObject({ status: 'terminal', issues: expect.arrayContaining([
      expect.objectContaining({ code: 'SEMANTIC_EXTRACTION_CONFLICT' }),
    ]) });
  });

  // S4.0: this test used to expect a terminal conflict when the extraction said `deferred` and the card said `unsupported` for the SAME words.
  // That encoded the S3.4 S09 / S10 / A2 defect (one requirement, two categories => terminal => unnecessary clarification). The category is now
  // reconciled (the stronger claim, `unsupported`, wins), nothing is dropped, and only a card that contradicts ITSELF is a conflict.
  it('one requirement under two categories is retained once with the stronger status; a card contradicting itself is still a conflict', () => {
    const text = 'paint the wall blue';
    const userText = `Move north and ${text}.`;
    const extraction = expected(userText, { moves: [move('table-1', 'Move north', north)], residuals: [{ status: 'deferred', quote: text }] });
    const candidate = card(userText, [action('a1', 'table-1', [north])], { unsupported: [text] });
    const verdict = compareSemanticIntent(extraction, observedIntentFromPlacement(candidate));
    expect(verdict).toMatchObject({ status: 'partial', issues: [], residuals: [{ text, status: 'unsupported' }] });
    const selfContradicting = { ...observedIntentFromPlacement(candidate), residuals: [{ text, status: 'deferred' as const }, { text, status: 'unsupported' as const }] };
    const bad = compareSemanticIntent(extraction, selfContradicting);
    expect(bad.status).toBe('terminal');
    expect(codeList(bad)).toContain('SEMANTIC_RESIDUAL_STATUS_CONFLICT');
  });
});
