import { describe, expect, it } from 'vitest';
import { DEFAULT_FLOOR_SURFACE, FLOOR_ANSWER_MEMBERS, floorAnswerMember } from '@keyif/scene-engine';
import { surfaceProductIdOf } from '@keyif/catalog-manifest/new-room-defaults';
import { loadNamedSurfaceSet, surfaceIds } from '@keyif/catalog-manifest/surface-import';

/**
 * M9-9 (spec docs/tasks/mobile/M9-9-floor-question-spec.md §4.1): the "Zemin ne?" answer members are scene-engine literals (the web cannot
 * import `@keyif/catalog-manifest`). The API depends on both, so it pins each literal to its derivation and to its w1b record, as
 * `new-room-defaults.spec.ts` does for the CV2-19 defaults.
 */
describe('floor answer members (M9-9)', () => {
  const w1b = loadNamedSurfaceSet('w1b').set.records;

  it.each(FLOOR_ANSWER_MEMBERS.map((m) => [m.type, m] as const))('%s: id = uuid5("surface:<productKey>:product") and surfaceIds of its w1b record', (_type, member) => {
    expect(member.productId).toBe(surfaceProductIdOf(member.productKey));
    const record = w1b.find((r) => r.productKey === member.productKey);
    expect(record).toBeDefined();
    expect(surfaceIds(record!).productId).toBe(member.productId);
  });

  it.each(FLOOR_ANSWER_MEMBERS.map((m) => [m.type, m] as const))('%s: the record is in its leaf category and targets FLOOR', (_type, member) => {
    const record = w1b.find((r) => r.productKey === member.productKey)!;
    expect(record.categorySlug).toBe(member.categorySlug);
    expect(record.spec.targets).toContain('FLOOR');
  });

  it('Parke is the CV2-19 default floor (owner answer O1 b′), with its built-in key', () => {
    expect(floorAnswerMember('PARQUET').productId).toBe(DEFAULT_FLOOR_SURFACE.productId);
    expect(floorAnswerMember('PARQUET').productKey).toBe(DEFAULT_FLOOR_SURFACE.productKey);
    expect(floorAnswerMember('PARQUET').key).toBe(DEFAULT_FLOOR_SURFACE.key);
  });

  it('Halıfleks is a wall-to-wall carpet, not the long-pile rug look', () => {
    const record = w1b.find((r) => r.productKey === floorAnswerMember('CARPET').productKey)!;
    expect(record.nameTr).not.toMatch(/Uzun Tüylü/);
  });
});
