import { afterEach, describe, expect, it, vi } from 'vitest';
import { type SceneDocument } from '@keyif/scene-schema';
import { planProposalSchema } from './planView';
import { BRIEF_MAX, buildProposeBody, planWire, formProblems, EMPTY_FORM, newRequestKey, newVariation, normaliseBrief, parseProposal, sameBody, submitBlockers } from './ai.api';
import { clone, fixture, proposalOf } from './aiTestKit';
import { reportedPlanView, requestedPlanView } from './planView';

const KEY = /^[\x21-\x7e]{1,128}$/;
const form = { ...EMPTY_FORM, brief: '  Sade   bir oda  ', max: 50_000, min: 10_000 };
const scene = fixture.request.scene;

afterEach(() => vi.unstubAllGlobals());

describe('normaliseBrief (AI-12 F6)', () => {
  it('collapses whitespace and caps at 2000 characters', () => {
    expect(BRIEF_MAX).toBe(2000);
    expect(normaliseBrief('  a \n\t b  ')).toBe('a b');
    expect(normaliseBrief('x'.repeat(2000))).toHaveLength(2000);
    expect(normaliseBrief('x'.repeat(5000))).toHaveLength(2000);
  });
});

describe('newRequestKey', () => {
  it('matches the server pattern with and without crypto.randomUUID', () => {
    expect(newRequestKey()).toMatch(KEY);
    vi.stubGlobal('crypto', {});
    const key = newRequestKey();
    expect(key).toMatch(KEY);
    expect(key.startsWith('ai-')).toBe(true);
  });
});

describe('buildProposeBody', () => {
  const build = (patch = {}, s: SceneDocument = scene) =>
    buildProposeBody({ requestKey: 'k1', baseVersion: 3, scene: s, form: { ...form, ...patch } });

  it('always carries the editor scene and a normalised brief', () => {
    const body = build();
    expect(body).toMatchObject({ requestKey: 'k1', baseVersion: 3, brief: 'Sade bir oda', priceBand: { min: 10_000, max: 50_000 }, mode: 'FULL_ROOM' });
    expect(body.scene).toEqual(scene);
    expect(Object.isFrozen(body)).toBe(true);
  });

  it('allowMoveManual only with PLACE_ONLY and consent; pins only when filled (max 12)', () => {
    expect(build({ mode: 'PLACE_ONLY', moveConsent: true }).allowMoveManual).toBe(true);
    expect('allowMoveManual' in build({ mode: 'PLACE_ONLY', moveConsent: false })).toBe(false);
    expect('allowMoveManual' in build({ mode: 'FULL_ROOM', moveConsent: true })).toBe(false);
    expect('pinnedProductIds' in build()).toBe(false);
    const pins = Array.from({ length: 15 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(build({ mode: 'PLACE_ONLY', pins }).pinnedProductIds).toHaveLength(12);
  });

  it('AI-29 targeted move: moveItemIds only with PLACE_ONLY and consent, and only when non-empty', () => {
    expect(build({ mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: ['a', 'b'] }).moveItemIds).toEqual(['a', 'b']);
    expect('moveItemIds' in build({ mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: [] })).toBe(false);
    expect('moveItemIds' in build({ mode: 'PLACE_ONLY', moveConsent: true })).toBe(false);
    expect('moveItemIds' in build({ mode: 'PLACE_ONLY', moveConsent: false, moveItemIds: ['a'] })).toBe(false);
    expect('moveItemIds' in build({ mode: 'FULL_ROOM', moveConsent: true, moveItemIds: ['a'] })).toBe(false);
    expect(build({ mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: ['a'], moveReferenceItemId: 'b' }).moveReferenceItemId).toBe('b');
    expect('moveReferenceItemId' in build({ mode: 'PLACE_ONLY', moveConsent: true, moveReferenceItemId: 'b' })).toBe(false);
  });
  it('S1.2.1 between: the two references go as moveReferenceItemIds (instead of the single one) and only with a targeted move', () => {
    const two = build({ mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: ['lamp'], moveReferenceItemIds: ['sofa', 'chair'], moveReferenceItemId: 'sofa' });
    expect(two.moveReferenceItemIds).toEqual(['sofa', 'chair']);
    expect('moveReferenceItemId' in two).toBe(false);
    expect('moveReferenceItemIds' in build({ mode: 'PLACE_ONLY', moveConsent: true, moveReferenceItemIds: ['sofa', 'chair'] })).toBe(false);
    expect('moveReferenceItemIds' in build({ mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: ['lamp'], moveReferenceItemId: 'sofa' })).toBe(false);
  });

  it('preserves an explicit variant only on a consented rearrangement', () => {
    expect(build({ mode: 'PLACE_ONLY', moveConsent: true, arrangeVariant: 'different' }).arrangeVariant).toBe('different');
    expect(build({ mode: 'PLACE_ONLY', moveConsent: false, arrangeVariant: 'different' }).arrangeVariant).toBeUndefined();
    expect(build({ mode: 'PLACE_ONLY', moveConsent: true }).arrangeVariant).toBeUndefined();
  });

  it('AI-29 seatingIntent: sent only for PLACE_ONLY + consent and only when set; a request without it keeps the exact body', () => {
    expect(build({ mode: 'PLACE_ONLY', moveConsent: true, seatingIntent: 'tv' }).seatingIntent).toBe('tv');
    expect(build({ mode: 'PLACE_ONLY', moveConsent: true, seatingIntent: 'conversation' }).seatingIntent).toBe('conversation');
    expect('seatingIntent' in build({ mode: 'PLACE_ONLY', moveConsent: true })).toBe(false);
    expect('seatingIntent' in build({ mode: 'PLACE_ONLY', moveConsent: false, seatingIntent: 'tv' })).toBe(false);
    expect('seatingIntent' in build({ mode: 'FULL_ROOM', moveConsent: true, seatingIntent: 'tv' })).toBe(false);
    const plain = build({ mode: 'PLACE_ONLY', moveConsent: true });
    expect(JSON.stringify(build({ mode: 'PLACE_ONLY', moveConsent: true, seatingIntent: undefined }))).toBe(JSON.stringify(plain));
  });

  it('S1.2 viewHeadingRad: sent only for PLACE_ONLY when the camera gave one; absent otherwise; the same view keeps the same body (and key)', () => {
    expect(build({ mode: 'PLACE_ONLY', viewHeadingRad: 1.571 }).viewHeadingRad).toBe(1.571);
    expect(build({ mode: 'PLACE_ONLY', viewHeadingRad: 0 }).viewHeadingRad).toBe(0);
    expect('viewHeadingRad' in build({ mode: 'PLACE_ONLY' })).toBe(false);
    expect('viewHeadingRad' in build({ mode: 'PLACE_ONLY', viewHeadingRad: Number.NaN })).toBe(false);
    expect('viewHeadingRad' in build({ mode: 'FULL_ROOM', viewHeadingRad: 1 })).toBe(false);
    const a = buildProposeBody({ requestKey: 'k1', baseVersion: 3, scene, form: { ...form, mode: 'PLACE_ONLY', viewHeadingRad: 2.5 } });
    const b = buildProposeBody({ requestKey: 'k2', baseVersion: 3, scene, form: { ...form, mode: 'PLACE_ONLY', viewHeadingRad: 2.5 } });
    const c = buildProposeBody({ requestKey: 'k3', baseVersion: 3, scene, form: { ...form, mode: 'PLACE_ONLY', viewHeadingRad: 0.5 } });
    expect(sameBody(a, b)).toBe(true);
    expect(sameBody(a, c)).toBe(false);
    expect(sameBody(a, build({ mode: 'PLACE_ONLY' }))).toBe(false);
  });

  it('S1.3 destinationHint / keepItemIds: passed through with a targeted move exactly like moveItemIds; same card, same body, same key; never without a targeted move', () => {
    const hint = { kind: 'closer', referenceId: 'tv', direction: 'toward', frame: 'reference', amount: 'a little' };
    const f = { mode: 'PLACE_ONLY' as const, moveConsent: true, moveItemIds: ['sofa'], moveReferenceItemId: 'tv', destinationHint: hint, keepItemIds: ['chair'] };
    const body = build(f);
    expect(body.destinationHint).toEqual(hint);
    expect(body.keepItemIds).toEqual(['chair']);
    expect(body.moveItemIds).toEqual(['sofa']);
    const a = buildProposeBody({ requestKey: 'k1', baseVersion: 3, scene, form: { ...form, ...f } });
    const b = buildProposeBody({ requestKey: 'k2', baseVersion: 3, scene, form: { ...form, ...f, destinationHint: { ...hint }, keepItemIds: ['chair'] } });
    expect(sameBody(a, b)).toBe(true);
    expect(JSON.stringify({ ...a, requestKey: '' })).toBe(JSON.stringify({ ...b, requestKey: '' }));
    expect(sameBody(a, buildProposeBody({ requestKey: 'k3', baseVersion: 3, scene, form: { ...form, ...f, destinationHint: { ...hint, amount: 'much' } } }))).toBe(false);
    expect(sameBody(a, buildProposeBody({ requestKey: 'k4', baseVersion: 3, scene, form: { ...form, ...f, keepItemIds: ['chair', 'lamp'] } }))).toBe(false);
    // no hint / no keep: the exact body of before; none of them without a targeted move or consent; a mutation of the form never reaches a built body
    expect(JSON.stringify(build({ ...f, destinationHint: undefined, keepItemIds: undefined }))).toBe(JSON.stringify(build({ mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: ['sofa'], moveReferenceItemId: 'tv' })));
    expect('destinationHint' in build({ ...f, moveItemIds: undefined })).toBe(false);
    expect('keepItemIds' in build({ ...f, moveItemIds: undefined })).toBe(false);
    expect('destinationHint' in build({ ...f, moveConsent: false })).toBe(false);
    expect('keepItemIds' in build({ ...f, mode: 'FULL_ROOM' })).toBe(false);
    expect('keepItemIds' in build({ ...f, keepItemIds: [] })).toBe(false);
    expect(Object.isFrozen(body.destinationHint)).toBe(true);
  });

  it('S1.4 canonicalDestination / userRequest / extraConstraints: passed through with a targeted move; same card, same body, same key; the body without them is exactly the old one', () => {
    const canonical = [{ kind: 'between', referenceId: 'sofa', otherReferenceId: 'tv' }, { kind: 'closer', referenceId: 'tv', amount: 'slight' }];
    const f = { mode: 'PLACE_ONLY' as const, moveConsent: true, moveItemIds: ['lamp'], moveReferenceItemIds: ['sofa', 'tv'] as [string, string], canonicalDestination: canonical, userRequest: 'Put the lamp between the sofa and the TV, a little closer to the TV', extraConstraints: ['in the corner'] };
    const body = build(f);
    expect(body.canonicalDestination).toEqual(canonical);
    expect(body.userRequest).toBe(f.userRequest);
    expect(body.extraConstraints).toEqual(['in the corner']);
    const a = buildProposeBody({ requestKey: 'k1', baseVersion: 3, scene, form: { ...form, ...f } });
    const b = buildProposeBody({ requestKey: 'k2', baseVersion: 3, scene, form: { ...form, ...f, canonicalDestination: canonical.map((c) => ({ ...c })), extraConstraints: ['in the corner'] } });
    expect(sameBody(a, b)).toBe(true);
    expect(JSON.stringify({ ...a, requestKey: '' })).toBe(JSON.stringify({ ...b, requestKey: '' }));
    expect(sameBody(a, buildProposeBody({ requestKey: 'k3', baseVersion: 3, scene, form: { ...form, ...f, canonicalDestination: [canonical[0]!] } }))).toBe(false);
    expect(sameBody(a, buildProposeBody({ requestKey: 'k4', baseVersion: 3, scene, form: { ...form, ...f, userRequest: 'other words' } }))).toBe(false);
    expect(sameBody(a, buildProposeBody({ requestKey: 'k5', baseVersion: 3, scene, form: { ...form, ...f, extraConstraints: undefined } }))).toBe(false);
    const plain = { mode: 'PLACE_ONLY' as const, moveConsent: true, moveItemIds: ['lamp'], moveReferenceItemIds: ['sofa', 'tv'] as [string, string] };
    expect(JSON.stringify(build({ ...f, canonicalDestination: undefined, userRequest: undefined, extraConstraints: undefined }))).toBe(JSON.stringify(build(plain)));
    // Residuals travel on their own with a targeted move and consent. The body is a copy.
    expect(build({ ...f, canonicalDestination: undefined }).extraConstraints).toEqual(['in the corner']);
    for (const gone of [{ moveItemIds: undefined }, { moveConsent: false }, { mode: 'FULL_ROOM' as const }]) {
      const none = build({ ...f, ...gone });
      expect('canonicalDestination' in none || 'userRequest' in none || 'extraConstraints' in none).toBe(false);
    }
    expect(body.canonicalDestination?.[0]).not.toBe(canonical[0]);
  });

  it('AI-14 F8: an empty price range sends no priceBand; a max alone sends min 0', () => {
    const none = build({ max: null, min: null });
    expect('priceBand' in none).toBe(false);
    expect(build({ max: 40_000, min: null }).priceBand).toEqual({ min: 0, max: 40_000 });
  });

  it('sameBody ignores only the key', () => {
    expect(sameBody(build(), buildProposeBody({ requestKey: 'k2', baseVersion: 3, scene, form }))).toBe(true);
    expect(sameBody(build(), build({ brief: 'başka' }))).toBe(false);
    expect(sameBody(build(), buildProposeBody({ requestKey: 'k1', baseVersion: 4, scene, form }))).toBe(false);
  });

  it('the largest allowed scene (200 items, 150 captured edits) stays under 90 kB', () => {
    const item = scene.items[0]!;
    const big: SceneDocument = {
      ...scene,
      items: Array.from({ length: 200 }, (_, i) => ({ ...item, id: `item-${i}-${'x'.repeat(20)}`, productId: '00000000-0000-4000-8000-000000000001' })),
      capturedEdits: Array.from({ length: 150 }, (_, i) => ({
        capturedId: `captured-${i}-${'y'.repeat(16)}`, hidden: true, colorHex: '#aabbcc', move: { dx: 0.123456, dz: 0.654321, dRotationY: 0.5 },
      })),
    };
    expect(JSON.stringify(build({}, big)).length).toBeLessThan(90_000);
  });
});

describe('form rules', () => {
  it('flags an empty brief, a zero budget, a lower bound alone and min above max; no budget at all is valid (AI-14 F8)', () => {
    expect(formProblems(EMPTY_FORM)).toEqual(['BRIEF']);
    expect(formProblems({ ...form, max: null, min: null })).toEqual([]);
    expect(formProblems({ ...form, max: null, min: 5_000 })).toEqual(['BAND_MAX']);
    expect(formProblems({ ...form, max: 0 })).toContain('BAND_MAX');
    expect(formProblems({ ...form, max: 5_000, min: 9_000 })).toEqual(['BAND_ORDER']);
    expect(formProblems(form)).toEqual([]);
  });

  it('PLACE_ONLY needs consent and 1..64 items; pins lift that; drafts block', () => {
    const place = { ...form, mode: 'PLACE_ONLY' as const };
    expect(submitBlockers(place, { itemCount: 3, hasDrafts: false })).toEqual(['CONSENT']);
    expect(submitBlockers({ ...place, moveConsent: true }, { itemCount: 3, hasDrafts: false })).toEqual([]);
    expect(submitBlockers({ ...place, moveConsent: true }, { itemCount: 0, hasDrafts: false })).toEqual(['NO_ITEMS']);
    expect(submitBlockers({ ...place, moveConsent: true }, { itemCount: 65, hasDrafts: false })).toEqual(['TOO_MANY']);
    expect(submitBlockers({ ...place, pins: ['p'] }, { itemCount: 0, hasDrafts: false })).toEqual([]);
    expect(submitBlockers(form, { itemCount: 3, hasDrafts: true })).toEqual(['DRAFTS']);
  });
});

describe('parseProposal (contract fixture)', () => {
  it('parses the response with and without slots[].target', () => {
    const full = proposalOf();
    expect(full.slots.filter((s) => s.status === 'FINISH').every((s) => s.target !== undefined)).toBe(true);
    expect(full.slots.find((s) => s.slotId === 's7')?.target).toBeUndefined();
    const old = proposalOf('withoutTarget');
    expect(old.slots.every((s) => s.target === undefined)).toBe(true);
  });

  it('AI-16 S5: keeps the server addedTotalTry; an older receipt without it or a malformed value still parses', () => {
    expect(typeof proposalOf().addedTotalTry).toBe('number');
    const raw = clone(fixture.response) as unknown as Record<string, unknown>;
    delete raw.addedTotalTry;
    expect(parseProposal(raw)?.addedTotalTry).toBeUndefined();
    expect(parseProposal({ ...clone(fixture.response), addedTotalTry: 'x' })?.addedTotalTry).toBeUndefined();
  });

  it('keeps the NO_MATCH cause of an unplaced slot and still parses an entry without one (receipts stored before it)', () => {
    const full = proposalOf();
    // AI-07 E6f: the side window's NO_FIT row carries no cause (its detail is in `openingResizes`).
    expect(full.unplaced.map((u) => [u.category, u.reason, u.cause])).toEqual([['pencere', 'NO_FIT', undefined], ['berjer', 'NO_MATCH', 'CATEGORY_EMPTY']]);
    const raw = clone(fixture.response) as unknown as { unplaced: { category: string; cause?: string }[] };
    delete raw.unplaced.find((u) => u.category === 'berjer')!.cause;
    const old = parseProposal(raw);
    expect(old?.unplaced.find((u) => u.category === 'berjer')).toMatchObject({ category: 'berjer', reason: 'NO_MATCH' });
    expect(old?.unplaced.find((u) => u.category === 'berjer')?.cause).toBeUndefined();
  });

  it('AI-07 E6d/E6e: keeps unmet and slots[].wish; a receipt without them parses; a malformed one drops only that field', () => {
    const full = proposalOf();
    expect(full.unmet).toEqual(['piyano']);
    expect(full.slots.find((s) => s.wish)?.wish).toEqual({ colours: ['gri'], matched: true });
    const raw = clone(fixture.response) as { unmet?: unknown; slots: { wish?: unknown }[] };
    delete raw.unmet;
    for (const slot of raw.slots) delete slot.wish;
    const old = parseProposal(raw);
    expect(old?.unmet).toBeUndefined();
    expect(old?.slots.every((s) => s.wish === undefined)).toBe(true);
    const bad = parseProposal({ ...clone(fixture.response), unmet: 'piyano', slots: (clone(fixture.response) as { slots: object[] }).slots.map((s) => ({ ...s, wish: { colours: 'gri' } })) });
    expect(bad).not.toBeNull();
    expect(bad?.unmet).toBeUndefined();
    expect(bad?.slots.every((s) => s.wish === undefined)).toBe(true);
  });

  it('keeps a null unit price and rejects a broken body', () => {
    const raw = clone(fixture.response) as { slots: { unitPrice: number | null }[] };
    raw.slots[0]!.unitPrice = null;
    expect(parseProposal(raw)?.slots[0]?.unitPrice).toBeNull();
    expect(parseProposal({ ...raw, scene: { nope: true } })).toBeNull();
    expect(parseProposal(null)).toBeNull();
  });
});

describe('S1.2.1 recovery_needed outcome', () => {
  it('parses unverified requirements alongside optional outcome details', () => {
    const outcome = { status: 'recovery_needed', items: [], recovery: { reason: 'UNVERIFIED_REQUIREMENTS' },
      requirements: [{ id: 'extra:1', itemId: 'i1', predicate: 'user_extra', source: 'user_extra', status: 'unverified' }] };
    expect(parseProposal({ ...clone(proposalOf()), intentOutcome: outcome })?.intentOutcome).toEqual(outcome);
  });
  it('keeps the typed recovery; an unknown reason drops only the recovery, a receipt without one still parses', () => {
    const outcome = { status: 'recovery_needed', items: [], recovery: { reason: 'MISSING_REFERENCE', detail: 'between needs two references, 1 resolved' } };
    const warnings = [{ code: 'LAYOUT_INTENT_RECOVERY_NEEDED', itemIds: ['i1'] }];
    expect(parseProposal({ ...clone(proposalOf()), warnings, intentOutcome: outcome })?.intentOutcome).toEqual(outcome);
    const unknown = parseProposal({ ...clone(proposalOf()), warnings, intentOutcome: { ...outcome, recovery: { reason: 'SOMETHING_NEW' } } });
    expect(unknown?.intentOutcome?.status).toBe('recovery_needed');
    expect(unknown?.intentOutcome?.recovery).toBeUndefined();
    expect(parseProposal({ ...clone(proposalOf()), warnings })?.intentOutcome).toBeUndefined();
  });
});

describe('S1.2 intentOutcome', () => {
  const outcome = { status: 'partial', items: [{ itemId: 'i1', operation: 'closer', frame: 'reference', direction: 'toward', requestedM: 1.5, preferredM: 1.2, achievedM: 0.08 }] };
  it('keeps a well-formed intentOutcome and the new warning codes; a receipt without it parses without one', () => {
    const raw = { ...clone(proposalOf()), warnings: [{ code: 'LAYOUT_INTENT_REDUCED', itemIds: ['i1'] }, { code: 'LAYOUT_INTENT_FALLBACK', itemIds: [] }], intentOutcome: outcome };
    const parsed = parseProposal(raw);
    expect(parsed?.intentOutcome).toEqual(outcome);
    expect(parsed?.warnings.map((w) => w.code)).toEqual(['LAYOUT_INTENT_REDUCED', 'LAYOUT_INTENT_FALLBACK']);
    expect(parseProposal(clone(proposalOf()))?.intentOutcome).toBeUndefined();
  });
  it('keeps turnedDeg of a turning request (FIX-01 Part 5) and drops a malformed one', () => {
    const turned = { status: 'satisfied', items: [{ itemId: 'i1', operation: 'rotate', achievedM: 0, turnedDeg: -90 }] };
    expect(parseProposal({ ...clone(proposalOf()), intentOutcome: turned })?.intentOutcome).toEqual(turned);
    expect(parseProposal({ ...clone(proposalOf()), intentOutcome: { ...turned, items: [{ ...turned.items[0], turnedDeg: 'much' }] } })?.intentOutcome)
      .toEqual({ status: 'satisfied', items: [{ itemId: 'i1', operation: 'rotate', achievedM: 0 }] });
  });
  it('is lenient: optional item fields may be missing or malformed; a malformed outcome is dropped, never the whole proposal', () => {
    const lenient = parseProposal({ ...clone(proposalOf()), intentOutcome: { status: 'unsupported', items: [{ itemId: 'i1', operation: 'move', frame: 'sideways', requestedM: 'far', achievedM: 0 }] } });
    expect(lenient?.intentOutcome).toEqual({ status: 'unsupported', items: [{ itemId: 'i1', operation: 'move', achievedM: 0 }] });
    expect(parseProposal({ ...clone(proposalOf()), intentOutcome: { status: 'great', items: [] } })).not.toBeNull();
    expect(parseProposal({ ...clone(proposalOf()), intentOutcome: { status: 'great', items: [] } })?.intentOutcome).toBeUndefined();
    expect(parseProposal({ ...clone(proposalOf()), intentOutcome: { status: 'satisfied', items: [{ itemId: 'i1', operation: 'closer' }] } })?.intentOutcome).toBeUndefined();
  });
});

describe('AI-15 designer notes and locale', () => {
  it('buildProposeBody carries the UI locale only when given; the locale is part of the body identity', () => {
    const scene = clone(fixture.request.scene);
    const form = { ...EMPTY_FORM, brief: 'Sade bir oda', max: 50_000 };
    const plain = buildProposeBody({ requestKey: 'k1', baseVersion: 3, scene, form });
    expect('locale' in plain).toBe(false);
    const en = buildProposeBody({ requestKey: 'k1', baseVersion: 3, scene, form, locale: 'en' });
    expect(en.locale).toBe('en');
    expect(sameBody(en, buildProposeBody({ requestKey: 'k2', baseVersion: 3, scene, form, locale: 'en' }))).toBe(true);
    expect(sameBody(en, buildProposeBody({ requestKey: 'k1', baseVersion: 3, scene, form, locale: 'tr' }))).toBe(false);
  });

  it('keeps the fixture notes; a receipt without notes parses; unknown kinds, empty texts and extras are dropped, long ones clamped', () => {
    expect(proposalOf().notes?.map((n) => n.kind)).toEqual(['COLOR_LIGHT', 'LAYOUT', 'IDEA']);
    const raw = clone(fixture.response) as { notes?: unknown };
    delete raw.notes;
    expect(parseProposal(raw)?.notes).toBeUndefined();
    const odd = parseProposal({
      ...clone(fixture.response),
      notes: [
        { kind: 'BUDGET', text: 'x' }, { kind: 'IDEA', text: '   ' }, { kind: 'LAYOUT', text: 'y'.repeat(300) },
        ...Array.from({ length: 5 }, (_, i) => ({ kind: 'IDEA', text: `n${i}` })),
      ],
    });
    expect(odd?.notes).toHaveLength(4);
    expect(odd?.notes?.[0]).toEqual({ kind: 'LAYOUT', text: 'y'.repeat(160) });
    expect(parseProposal({ ...clone(fixture.response), notes: 'nope' })?.notes).toBeUndefined();
    expect(parseProposal({ ...clone(fixture.response), notes: [{ kind: 'BUDGET', text: 'x' }] })?.notes).toBeUndefined();
  });
});

describe('S3.1: plan card source and the additive plan report fields', () => {
  const SRC = { conversationId: '00000000-0000-4000-8000-0000000000c1', messageId: '00000000-0000-4000-8000-0000000000e1' };
  const wire = { designId: 'd', designVersion: 3, userRequest: 'Move it.', source: SRC, actions: [{ id: 'a1', targetId: 't', mode: 'move' as const, destination: [{ kind: 'closer' }] }] };

  it('planWire carries the stored-turn source through unchanged and adds nothing else', () => {
    expect(planWire(wire).source).toEqual(SRC);
    expect(planWire({ ...wire, source: undefined }) as object).not.toHaveProperty('source');
    expect(Object.keys(planWire({ ...wire, source: { ...SRC, evil: 1 } as never }).source!).sort()).toEqual(['conversationId', 'messageId']);
  });

  it('round-trips issued and corrected card identities and preserves explicitly empty action links', () => {
    const source = { ...SRC, assistantMessageId: '00000000-0000-4000-8000-0000000000a1', attemptId: '00000000-0000-4000-8000-0000000000a2' };
    const corrected = { ...source, parentAttemptId: '00000000-0000-4000-8000-0000000000a3' };
    for (const identity of [source, corrected]) {
      const card = { ...wire, source: identity, actions: [{ ...wire.actions[0]!, dependsOn: [], jointWith: [] }] };
      expect(planWire(planProposalSchema.parse(card))).toEqual(card);
    }
    expect(planProposalSchema.safeParse({ ...wire, source: { ...SRC, attemptId: source.attemptId } }).success).toBe(false);
  });

  it('a card with deferred and an exchange clause parses and planWire carries both (a residual is never dropped on the way back)', () => {
    const card = { ...wire, actions: [{ id: 'a1', targetId: 't', mode: 'move' as const, destination: [{ kind: 'original_pose_of', referenceId: 'u' }], jointWith: ['a2'] },
      { id: 'a2', targetId: 'u', mode: 'move' as const, destination: [{ kind: 'original_pose_of', referenceId: 't' }], jointWith: ['a1'] }], deferred: ['paint the wall'] };
    expect(planProposalSchema.safeParse(card).success).toBe(true);
    const sent = planWire(card);
    expect(sent.deferred).toEqual(['paint the wall']);
    expect(sent.actions[0]!.destination).toEqual([{ kind: 'original_pose_of', referenceId: 'u' }]);
  });

  it('the plan report accepts residual / attribution / failures (additive); an older receipt without them still parses; malformed additions are dropped, never a crash', () => {
    const base = clone(proposalOf());
    const report = { outcome: 'partial', applicable: false, requiresApproval: true, baseVersion: base.baseVersion, sceneDigest: 'd', actions: [
      { actionId: 'a1', targetId: 't', mode: 'move', status: 'satisfied', effect: 'moved', movedM: 0.4, effects: [], requirements: [], attribution: { quantity: 'model_attributed', direction: 'source_verified' } }] };
    const rich = parseProposal({ ...base, plan: { ...report, residual: [{ text: 'in the corner', status: 'unsupported' }], failures: [{ category: 'unsupported', code: 'X', actionId: 'a1' }] } });
    expect(rich?.plan?.residual).toEqual([{ text: 'in the corner', status: 'unsupported' }]);
    expect(rich?.plan?.failures).toEqual([{ category: 'unsupported', code: 'X', actionId: 'a1' }]);
    expect(rich?.plan?.actions[0]!.attribution).toEqual({ quantity: 'model_attributed', direction: 'source_verified' });
    const old = parseProposal({ ...base, plan: report });
    expect(old?.plan).toBeDefined();
    const bad = parseProposal({ ...base, plan: { ...report, residual: 'nope', failures: 3 } });
    expect(bad?.plan).toBeDefined();
    expect(bad?.plan?.residual).toBeUndefined();
  });

  it('S4.0: the plan card lists what the plan did not do ONCE per requirement, with its category (card strings + server residual)', () => {
    const report = { outcome: 'partial', applicable: false, requiresApproval: true, baseVersion: 3, sceneDigest: 'd', actions: [],
      residual: [{ text: 'in the corner', status: 'unsupported' as const }, { text: 'tidy the shelf', status: 'deferred' as const }] };
    const view = reportedPlanView({ ...wire, unsupported: ['in the corner'] } as never, report, () => 'x');
    expect(view.residual).toEqual([{ text: 'in the corner', status: 'unsupported' }, { text: 'tidy the shelf', status: 'deferred' }]);
    // the card's own `deferred` is visible BEFORE any response (it used to be dropped from the requested view)
    expect(requestedPlanView({ ...wire, deferred: ['Duvarı maviye boyama'] } as never, () => 'x').residual).toEqual([{ text: 'Duvarı maviye boyama', status: 'deferred' }]);
    // the same wording under both categories (or only re-cased / re-punctuated by the server) is one row; unsupported wins
    expect(reportedPlanView({ ...wire, deferred: ['Paint the wall blue'] } as never, { ...report, residual: [{ text: 'paint the wall blue.', status: 'unsupported' }] }, () => 'x').residual)
      .toEqual([{ text: 'Paint the wall blue', status: 'unsupported' }]);
  });

});

describe('RD-3 newVariation', () => {
  it('is a fresh server-safe nonce each call, and sameBody ignores it', () => {
    const a = newVariation(), b = newVariation();
    expect(a).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(a).not.toBe(b);
    const body = { requestKey: 'k1', baseVersion: 1, brief: 'salon', mode: 'FULL_ROOM' } as never;
    expect(sameBody(body, { ...(body as object), requestKey: 'k2', variation: a } as never)).toBe(true);
  });
});
