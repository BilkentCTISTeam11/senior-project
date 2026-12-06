import { describe, expect, it } from 'vitest';
import { effectivePreferences, profileFixture, profileHash, resolveSourced, updateProfile, usableTagPreferences, validateDesignPreferenceProfile } from './index';

const AT = '2026-01-01T00:00:00Z';
const explicit = <T>(value: T) => ({ provenance: 'explicit' as const, value, source: 'msg-1', at: AT });
const inferred = <T>(value: T) => ({ provenance: 'inferred' as const, value, source: 'observed-layout', at: AT });
const base = () => JSON.parse(JSON.stringify(profileFixture()));
const codes = (raw: unknown) => { const r = validateDesignPreferenceProfile(raw); return r.ok ? [] : r.issues.map((i) => `${i.path}:${i.code}`); };

describe('preference profile validator', () => {
  it('accepts the fixture and returns it immutable', () => {
    const p = profileFixture();
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.balance)).toBe(true);
    expect(() => { (p as { revision: number }).revision = 9; }).toThrow();
  });
  it('rejects unknown fields, out-of-range weights, and protected-object data', () => {
    expect(codes({ ...base(), protectedObjectIds: ['bed'] })).toContain('protectedObjectIds:unknown_field');
    expect(codes({ ...base(), activityPriorities: { dining: explicit(1.5) } })).toContain('activityPriorities.dining.value:out_of_range');
    expect(codes({ ...base(), activityPriorities: { gardening: explicit(0.5) } })).toContain('activityPriorities.gardening:unknown_field');
    expect(codes({ ...base(), openness: { ...explicit(0.5), extra: 1 } })).toContain('openness.extra:unknown_field');
    expect(codes({ ...base(), balance: explicit('lopsided') })).toContain('balance.value:bad_enum');
    expect(codes({ ...base(), version: 'v2' })).toContain('version:bad_version');
  });
  it('requires a source for any specified value and no value for unspecified', () => {
    expect(codes({ ...base(), rhythm: { provenance: 'explicit', value: 'regular' } })).toContain('rhythm.source:missing_source');
    expect(codes({ ...base(), rhythm: { provenance: 'unspecified', value: 'regular' } })).toContain('rhythm.value:value_on_unspecified');
    expect(codes({ ...base(), rhythm: { provenance: 'inferred', source: 'x' } })).toContain('rhythm.value:missing_value');
    expect(codes({ ...base(), rhythm: { ...explicit('regular'), at: 'yesterday' } })).toContain('rhythm.at:bad_timestamp');
  });
  it('rejects an inferred override of an explicit or accepted value but allows it over unspecified', () => {
    const raw = { ...base(), groupOverrides: { 'g:seating:1': { balance: inferred('asymmetric') } } };
    expect(codes(raw)).toContain('groupOverrides.g:seating:1.balance:inferred_overrides_stronger');
    expect(codes({ ...raw, balance: { provenance: 'unspecified' } })).toEqual([]);
    expect(codes({ ...base(), roomOverrides: { r1: { balance: explicit('asymmetric') } } })).toEqual([]);
    const p = profileFixture();
    expect(updateProfile(p, { balance: inferred('asymmetric') })).toMatchObject({ ok: false });
    const ok = updateProfile(p, { rhythm: inferred('varied') });
    expect(ok.ok && ok.profile.revision).toBe(p.revision + 1);
  });
  it('hashes deterministically and independently of key order, and changes with content or revision', () => {
    const p = profileFixture();
    const shuffled = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(p).reverse())));
    const v = validateDesignPreferenceProfile(shuffled);
    expect(v.ok && profileHash(v.profile)).toBe(profileHash(p));
    expect(profileHash(profileFixture({ revision: 2 }))).not.toBe(profileHash(p));
  });
});

describe('resolution', () => {
  it('prefers explicit over accepted over inferred and never lets unspecified become a value', () => {
    expect(resolveSourced([inferred(1), { provenance: 'accepted_suggestion', value: 2, source: 's' }, explicit(3)])?.value).toBe(3);
    expect(resolveSourced([inferred(1), { provenance: 'accepted_suggestion', value: 2, source: 's' }])?.value).toBe(2);
    expect(resolveSourced([{ provenance: 'unspecified' }, undefined])).toBeUndefined();
  });
  it('resolves overrides by scope with provenance not weakened and withholds tag preferences without catalogue tags', () => {
    const p = profileFixture({ groupOverrides: { g1: { balance: { provenance: 'explicit', value: 'asymmetric', source: 'm', at: AT } } },
      styleTags: { provenance: 'explicit', value: ['modern'], source: 'm', at: AT } });
    expect(effectivePreferences(p).balance).toMatchObject({ value: 'symmetric', scope: 'profile' });
    expect(effectivePreferences(p, { groupId: 'g1' }).balance).toMatchObject({ value: 'asymmetric', scope: 'group' });
    expect(effectivePreferences(p).rhythm).toBeUndefined();
    expect(usableTagPreferences(effectivePreferences(p), false)).toEqual({});
    expect(usableTagPreferences(effectivePreferences(p), true).styleTags?.value).toEqual(['modern']);
  });
});
