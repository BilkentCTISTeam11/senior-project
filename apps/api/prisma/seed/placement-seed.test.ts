import { describe, expect, it, vi } from 'vitest';
import { seedPlacementRules } from './catalog';

const category = (slug: string, parentSlug: string | null = null) => ({
  slug,
  parentSlug,
  name: slug,
  nameEn: slug,
  sortOrder: 0,
  roomTypes: [],
});
const role = (carriesItems?: boolean) => ({
  role: 'object',
  mounts: ['floor', 'wall'],
  defaultMount: 'floor',
  originRules: {},
  ...(carriesItems === undefined ? {} : { carriesItems }),
});

describe('create-only placement seed support metadata (mock delegate, no database)', () => {
  it('propagates true/false, defaults legacy omission to false and skips material/parent/unmapped rows', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 3 });
    const prisma = { categoryPlacementRule: { createMany } } as unknown as Parameters<
      typeof seedPlacementRules
    >[0];
    const categories = [
      category('host', 'parent'),
      category('disabled'),
      category('legacy'),
      category('material'),
      category('parent'),
      category('unmapped'),
    ];
    const ids = new Map(
      categories.filter((c) => c.slug !== 'unmapped').map((c) => [c.slug, c.slug]),
    );
    await seedPlacementRules(prisma, categories, ids, {
      host: role(true),
      disabled: role(false),
      legacy: role(),
      material: { ...role(false), role: 'material' },
    });
    expect(createMany).toHaveBeenCalledExactlyOnceWith({
      skipDuplicates: true,
      data: ['host', 'disabled', 'legacy'].map((categoryId) => ({
        categoryId,
        defaultAnchor: 'FLOOR',
        defaultFixture: 'NONE',
        allowedAnchors: ['FLOOR', 'WALL'],
        carriesItems: categoryId === 'host',
      })),
    });
  });

  it('preserves an admin-disabled existing host on repeated seed calls', async () => {
    type Row = { categoryId: string; carriesItems: boolean };
    const existing = { categoryId: 'host', carriesItems: false, defaultAnchor: 'WALL' };
    const stored = new Map<string, Row>([['host', existing]]);
    const createMany = vi.fn(
      async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates: boolean }) => {
        expect(skipDuplicates).toBe(true);
        for (const row of data) if (!stored.has(row.categoryId)) stored.set(row.categoryId, row);
        return { count: 0 };
      },
    );
    const prisma = { categoryPlacementRule: { createMany } } as unknown as Parameters<
      typeof seedPlacementRules
    >[0];
    for (let i = 0; i < 2; i++)
      await seedPlacementRules(prisma, [category('host')], new Map([['host', 'host']]), {
        host: role(true),
      });
    expect(createMany).toHaveBeenCalledTimes(2);
    expect(stored.get('host')).toBe(existing);
    expect(existing).toEqual({ categoryId: 'host', carriesItems: false, defaultAnchor: 'WALL' });
  });
});
