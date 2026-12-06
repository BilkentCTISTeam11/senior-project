// Freeze of the S4.4 round-2 mappings (written before any evaluation result). Pins the mapping source bytes and every mapped output.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BENCHMARK_V2_CONSTRAINTS, BENCHMARK_V2_POOL_SEEDS, BENCHMARK_V2_PROFILES } from '../benchmark-v2/corpus';
import { validateConstraints } from '../../alternatives';
import { effectivePreferences, usableTagPreferences } from '../../preferences';
import { CHECK_MAP, mapConstraints, mapProfile, WB_ONLY_CHECKS } from './mappings';
import { ELIGIBILITY_CHECKS } from '../benchmark-v2/oracle.testkit';
import { CHECK_IDS } from '../../alternatives';

const MAPPING_SRC_SHA = '8d6285c33776f31374efaeaf8bfdb6b97e45c18d8f2c28e74435a38310269be9';
const MAPPED_OUTPUT_SHA = '03407da036722b58be6e0fd696d4776abe3be33f4d08e996fb12281c14ca7346';
const sha = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex');
const seedOf = new Map(BENCHMARK_V2_POOL_SEEDS.map((s) => [s.id, s]));

describe('S4.4 round-2 mappings (frozen before results)', () => {
  const outputs = () => ({
    profiles: BENCHMARK_V2_PROFILES.map((p) => mapProfile(p)),
    constraints: BENCHMARK_V2_CONSTRAINTS.map((fx) => mapConstraints(seedOf.get(fx.poolId)!, fx)),
  });
  it('pins the mapping source and the mapped outputs', () => {
    const src = sha(readFileSync(new URL('./mappings.ts', import.meta.url).pathname));
    const out = sha(JSON.stringify(outputs()));
    console.log(`S4.4 MAPPINGS src=${src} outputs=${out}`);
    expect(src).toBe(MAPPING_SRC_SHA);
    expect(out).toBe(MAPPED_OUTPUT_SHA);
  });
  it('maps every profile to a valid DesignPreferenceProfile and keeps explicit above inferred', () => {
    const mapped = new Map(BENCHMARK_V2_PROFILES.map((p) => [p.id, mapProfile(p)]));
    expect(mapped.size).toBe(8);
    expect(Object.keys(mapped.get('unspecified')!.profile).sort()).toEqual(['ownerId', 'revision', 'version']);
    const conflict = mapped.get('conflict-explicit-conversation-inferred-tv')!.profile;
    expect(conflict.activityPriorities?.conversation?.provenance).toBe('explicit');
    expect(conflict.balance?.provenance).toBe('inferred');
    expect(mapped.get('style-oak-no-tags')!.catalogueTagsAvailable).toBe(false);
    const noTags = mapped.get('style-oak-no-tags')!;
    expect(usableTagPreferences(effectivePreferences(noTags.profile), noTags.catalogueTagsAvailable)).toEqual({});
    const tags = mapped.get('style-oak-tags')!;
    expect(Object.keys(usableTagPreferences(effectivePreferences(tags.profile), tags.catalogueTagsAvailable)).sort()).toEqual(['materials', 'styleTags']);
  });
  it('maps every constraint fixture to valid CandidateConstraints (88) with no preference data', () => {
    const mapped = outputs().constraints;
    expect(mapped.length).toBe(88);
    for (const c of mapped) expect(validateConstraints(c).ok).toBe(true);
  });
  it('maps the 10 oracle checks into the 14 WB checks without gaps', () => {
    expect(Object.keys(CHECK_MAP).sort()).toEqual([...ELIGIBILITY_CHECKS].sort());
    const covered = new Set([...Object.values(CHECK_MAP).flat(), ...WB_ONLY_CHECKS]);
    expect([...covered].sort()).toEqual([...CHECK_IDS].sort());
  });
});
