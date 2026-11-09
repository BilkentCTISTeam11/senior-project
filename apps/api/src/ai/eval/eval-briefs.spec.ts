import { describe, expect, it } from 'vitest';
import { CATEGORY_SLUGS } from '../propose/vocabulary';
import { briefsHash, cellSpecs, loadBriefsFile, parseBriefs, TEMPLATE_KEYS } from '../../../test/live/eval/briefs';
import { EMPTY_CATEGORIES } from '../../../test/live/eval/fixture-spec';

const file = loadBriefsFile();
const briefs = file.briefs;
const count = (pick: (b: (typeof briefs)[number]) => boolean) => briefs.filter(pick).length;

/** Pinned on purpose: the split is frozen. Changing a brief or its split is a re-baseline, never a quiet edit. */
const FROZEN_BRIEFS_HASH = '3bcbf7b4081cdfa8bdd5307a1f43b24123f08d91126a5c9761b23c62a559d3a1';

describe('brief corpus', () => {
  it('has 24 Turkish briefs of at most 400 characters with the coverage matrix of the spec', () => {
    expect(briefs).toHaveLength(24);
    expect(new Set(briefs.map((b) => b.id)).size).toBe(24);
    for (const b of briefs) { expect(b.text.length).toBeLessThanOrEqual(400); expect(b.text).not.toMatch(/@|https?:\/\//); }
    expect(count((b) => b.roomHint === 'salon')).toBe(6);
    expect(count((b) => b.roomHint === 'yatak')).toBe(4);
    expect(count((b) => b.roomHint === 'yemek')).toBe(3);
    expect(count((b) => b.roomHint === 'ofis')).toBe(3);
    expect(count((b) => b.roomHint === 'studyo')).toBe(3);
    expect(count((b) => b.roomHint === 'genc')).toBe(1);
    expect(count((b) => b.roomHint === 'belirsiz')).toBe(2);
    expect(count((b) => b.roomHint === 'english')).toBe(1);
    expect(count((b) => b.roomHint === 'missing')).toBe(1);
    for (const style of ['sandinavyan', 'japandi', 'modern', 'endüstriyel', 'klasik', 'rustik', 'bohem', 'minimalist', 'belli değil']) expect(count((b) => b.styleHint === style), style).toBeGreaterThan(0);
  });

  it('has the budget tiers of the spec: tight 6 (25 000 - 45 000, two BUDGET_TOO_LOW), mid 10, generous 8', () => {
    const tier = (t: string) => briefs.filter((b) => b.bandTier === t);
    expect(tier('tight')).toHaveLength(6);
    expect(tier('mid')).toHaveLength(10);
    expect(tier('generous')).toHaveLength(8);
    for (const b of tier('tight')) { expect(b.band.max).toBeGreaterThanOrEqual(25_000); expect(b.band.max).toBeLessThanOrEqual(45_000); }
    for (const b of tier('mid')) { expect(b.band.max).toBeGreaterThanOrEqual(90_000); expect(b.band.max).toBeLessThanOrEqual(200_000); }
    for (const b of tier('generous')) { expect(b.band.max).toBeGreaterThanOrEqual(400_000); expect(b.band.max).toBeLessThanOrEqual(900_000); }
    for (const b of briefs) expect(b.band.min).toBe(b.band.max * 0.25);
    expect(tier('tight').filter((b) => b.expect === 'BUDGET_TOO_LOW')).toHaveLength(2);
    expect(count((b) => b.expect === 'PARTIAL_OK')).toBe(2);
  });

  it('essentials are 2 - 4 real object categories; an empty category is an essential only in a PARTIAL_OK brief', () => {
    for (const b of briefs) {
      expect(b.essentials.length).toBeGreaterThanOrEqual(2);
      expect(b.essentials.length).toBeLessThanOrEqual(4);
      for (const e of b.essentials) {
        expect(CATEGORY_SLUGS.includes(e), e).toBe(true);
        if ((EMPTY_CATEGORIES as readonly string[]).includes(e)) expect(b.expect).toBe('PARTIAL_OK');
      }
    }
    for (const b of briefs.filter((x) => x.expect === 'PARTIAL_OK')) expect(b.essentials.some((e) => (EMPTY_CATEGORIES as readonly string[]).includes(e))).toBe(true);
  });

  it('freezes the split: 16 train and 8 validation, validation stratified by tier and by room', () => {
    const validation = briefs.filter((b) => b.split === 'validation');
    expect(briefs.filter((b) => b.split === 'train')).toHaveLength(16);
    expect(validation).toHaveLength(8);
    const tierOf = (t: string) => validation.filter((b) => b.bandTier === t);
    expect(tierOf('tight')).toHaveLength(2);
    expect(tierOf('tight').filter((b) => b.expect === 'BUDGET_TOO_LOW')).toHaveLength(1);
    expect(tierOf('mid')).toHaveLength(3);
    expect(tierOf('generous')).toHaveLength(3);
    const room = (r: string) => validation.filter((b) => b.roomHint === r).length;
    expect(room('salon')).toBeGreaterThanOrEqual(2);
    expect(room('yatak')).toBeGreaterThanOrEqual(1);
    expect(room('ofis') + room('studyo')).toBeGreaterThanOrEqual(1);
    expect(room('belirsiz')).toBeGreaterThanOrEqual(1);
  });

  it('pins the briefs.json hash so the frozen split cannot change quietly', () => {
    expect(briefsHash(file)).toBe(FROZEN_BRIEFS_HASH);
    const moved = parseBriefs({ ...file, briefs: file.briefs.map((b, i) => (i === 0 ? { ...b, split: b.split === 'train' ? 'validation' : 'train' } : b)) });
    expect(briefsHash(moved)).not.toBe(FROZEN_BRIEFS_HASH);
  });

  it('builds the core matrix (48 cells: 32 train, 16 validation) and the full matrix (144)', () => {
    const core = cellSpecs(file, 'core', 'all', 1);
    expect(core).toHaveLength(48);
    expect(cellSpecs(file, 'core', 'train', 1)).toHaveLength(32);
    expect(cellSpecs(file, 'core', 'validation', 1)).toHaveLength(16);
    expect(cellSpecs(file, 'core', 'train', 2)).toHaveLength(64);
    expect(cellSpecs(file, 'full', 'all', 1)).toHaveLength(144);
    for (const c of core) expect(TEMPLATE_KEYS).toContain(c.templateKey);
    for (const b of briefs) expect(new Set(core.filter((c) => c.brief.id === b.id).map((c) => c.templateKey)).size).toBe(2);
  });

  it('rejects a malformed file', () => {
    expect(() => parseBriefs({ ...file, briefs: [...file.briefs, file.briefs[0]!] })).toThrow(/duplicate/);
    expect(() => parseBriefs({ ...file, briefs: [{ ...file.briefs[0]!, roomHint: 'nope' }] })).toThrow(/roomHint/);
    expect(() => parseBriefs({ ...file, briefs: [{ ...file.briefs[0]!, essentials: ['kanepe'] }] })).toThrow();
  });
});
