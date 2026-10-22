import { describe, expect, it, vi } from 'vitest';
import { CategoriesController } from './categories.controller';
import { RoomType } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

const row = (id: string, parentId: string | null, depth: number, roomTypes: RoomType[], status = 'ACTIVE') => ({
  id, name: id, nameEn: null, slug: id, parentId, depth, roomTypes, status,
});

describe('category effective room types', () => {
  it('unions own, ancestor own and descendant own tags in enum order without siblings', async () => {
    const prisma = {
      category: { findMany: vi.fn().mockResolvedValue([
        row('leaf', 'branch', 2, ['BEDROOM']),
        row('branch', 'root', 1, ['LIVING']),
        row('root', null, 0, ['OFFICE']),
        row('sibling', 'root', 1, ['KITCHEN']),
      ]) },
      product: { groupBy: vi.fn().mockResolvedValue([]) },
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
      product: { groupBy: vi.fn().mockResolvedValue([{ categoryId: 'hidden-leaf', _count: { _all: 3 } }]) },
    };
    const root = (await new CategoriesController(prisma as unknown as PrismaService).tree())[0]!;
    expect(root.roomTypes).toEqual([]);
    expect(root.children).toEqual([]);
    expect(root.productCount).toBe(0);
  });
});
