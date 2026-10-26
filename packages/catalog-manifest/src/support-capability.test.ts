import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CategoryRolesSchema } from './schema';

const HOSTS = [
  'tezgah',
  'mutfak-dolabi',
  'yemek-masasi',
  'sehpa',
  'yan-sehpa',
  'calisma-masasi',
  'toplanti-masasi',
  'konsol-dresuar',
  'makyaj-masasi',
  'bar-arabasi',
  'komodin',
  'sifonyer',
  'tv-unitesi',
  'dolap',
  'vitrin',
  'kitaplik',
  'duvar-rafi',
  'ayakkabilik-portmanto',
  'lavabo-dolabi',
].sort();
const legacy = { role: 'object', mounts: ['floor'], defaultMount: 'floor', originRules: {} };

describe('support capability role metadata (CV2-08a1)', () => {
  it('preserves legacy input shape and accepts literal booleans', () => {
    expect(CategoryRolesSchema.parse({ legacy })).toEqual({ legacy });
    for (const carriesItems of [true, false])
      expect(
        CategoryRolesSchema.parse({ host: { ...legacy, carriesItems } }).host!.carriesItems,
      ).toBe(carriesItems);
  });

  it.each([null, 'true', 'false', 0, 1, [], {}])(
    'rejects non-boolean capability %j',
    (carriesItems) => {
      expect(CategoryRolesSchema.safeParse({ host: { ...legacy, carriesItems } }).success).toBe(
        false,
      );
    },
  );

  it('explicitly flags exactly the 19 approved object hosts; every remaining row is false', () => {
    const roles = CategoryRolesSchema.parse(
      JSON.parse(readFileSync(new URL('../data/category-roles.json', import.meta.url), 'utf8')),
    );
    expect(
      Object.entries(roles)
        .filter(([, role]) => role.carriesItems === true)
        .map(([slug]) => slug)
        .sort(),
    ).toEqual(HOSTS);
    for (const [slug, role] of Object.entries(roles)) {
      expect(role.carriesItems, slug).toBe(HOSTS.includes(slug));
      if (role.carriesItems) expect(role.role, slug).toBe('object');
    }
  });
});
