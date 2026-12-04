import { afterEach, describe, expect, it, vi } from 'vitest';
import { type SceneDocument } from '@keyif/scene-schema';
import { BRIEF_MAX, buildProposeBody, formProblems, EMPTY_FORM, newRequestKey, normaliseBrief, parseProposal, sameBody, submitBlockers } from './ai.api';
import { clone, fixture, proposalOf } from './aiTestKit';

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
