import { describe, expect, it, vi } from 'vitest';
import { CategoriesController } from './categories.controller';
import { RoomType } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

const row = (id: string, parentId: string | null, depth: number, roomTypes: RoomType[], status = 'ACTIVE') => ({
  id, name: id, nameEn: null, slug: id, parentId, depth, roomTypes, status,
});

/** The two count queries of `categoryGroupCounts` in call order: standalone products per category, then (category, family) pairs. */
const counts = (singles: { categoryId: string; count: bigint }[], families: { categoryId: string; familyId: string }[]) =>
  vi.fn().mockResolvedValueOnce(singles).mockResolvedValueOnce(families);

describe('category effective room types', () => {
  it('unions own, ancestor own and descendant own tags in enum order without siblings', async () => {
    const prisma = {
      category: { findMany: vi.fn().mockResolvedValue([
        row('leaf', 'branch', 2, ['BEDROOM']),
        row('branch', 'root', 1, ['LIVING']),
        row('root', null, 0, ['OFFICE']),
        row('sibling', 'root', 1, ['KITCHEN']),
      ]) },
      $queryRaw: counts([], []),
    };
    const root = (await new CategoriesController(prisma as unknown as PrismaService).tree())[0]!;
    expect(root.roomTypes).toEqual(['LIVING', 'KITCHEN', 'BEDROOM', 'OFFICE']);
    expect(root.children[0]!.roomTypes).toEqual(['LIVING', 'BEDROOM', 'OFFICE']);
    expect(root.children[0]!.children[0]!.roomTypes).toEqual(['LIVING', 'BEDROOM', 'OFFICE']);
    expect(root.children[1]!.roomTypes).toEqual(['KITCHEN', 'OFFICE']);
  });

  it('excludes hidden subtrees from tags and counts regardless of row order', async () => {
    const prisma = {
      category: { findMany: vi.fn().mockResolvedValue([
        row('hidden-leaf', 'hidden', 2, ['LAUNDRY']),
        row('root', null, 0, []),
        row('hidden', 'root', 1, ['KITCHEN'], 'HIDDEN'),
      ]) },
      $queryRaw: counts([{ categoryId: 'hidden-leaf', count: 3n }], [{ categoryId: 'hidden-leaf', familyId: 'f' }]),
    };
    const root = (await new CategoriesController(prisma as unknown as PrismaService).tree())[0]!;
    expect(root.roomTypes).toEqual([]);
    expect(root.children).toEqual([]);
    expect(root.productCount).toBe(0);
  });
});

describe('category counts are distinct cards (CV2-05v-2b)', () => {
  const tree = async (singles: { categoryId: string; count: bigint }[], families: { categoryId: string; familyId: string }[]) => {
    const prisma = {
      category: { findMany: vi.fn().mockResolvedValue([row('root', null, 0, []), row('a', 'root', 1, []), row('b', 'root', 1, []), row('c', 'a', 2, [])]) },
      $queryRaw: counts(singles, families),
    };
    return (await new CategoriesController(prisma as unknown as PrismaService).tree())[0]!;
  };
  const by = (root: Awaited<ReturnType<typeof tree>>) => ({
    root: root.productCount,
    a: root.children.find((n) => n.id === 'a')!.productCount,
    b: root.children.find((n) => n.id === 'b')!.productCount,
    c: root.children.find((n) => n.id === 'a')!.children[0]!.productCount,
  });

  it('adds standalone products up the tree exactly like before', async () => {
    expect(by(await tree([{ categoryId: 'root', count: 1n }, { categoryId: 'a', count: 2n }, { categoryId: 'c', count: 4n }, { categoryId: 'b', count: 8n }], []))).toEqual({ root: 15, a: 6, b: 8, c: 4 });
  });

  it('counts a family split across leaves once at every ancestor and never as the sum of the children', async () => {
    const root = await tree(
      [{ categoryId: 'a', count: 1n }],
      [{ categoryId: 'c', familyId: 'f1' }, { categoryId: 'b', familyId: 'f1' }, { categoryId: 'b', familyId: 'f2' }, { categoryId: 'a', familyId: 'f1' }],
    );
    // a: 1 standalone + {f1} (own and via c) = 2; c: {f1} = 1; b: {f1, f2} = 2; root: 1 + {f1, f2} = 3 (not 2 + 2)
    expect(by(root)).toEqual({ root: 3, a: 2, b: 2, c: 1 });
  });
});
