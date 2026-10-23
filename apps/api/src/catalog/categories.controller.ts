import { RoomType } from '../generated/prisma/client';
import { Controller, Get } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { CategoryResponse } from './dto/category.response';
import { PrismaService } from '../prisma/prisma.service';

export interface CategoryNode {
  id: string;
  name: string;
  /** English name; null when the team has not given one (show `name`). */
  nameEn: string | null;
  slug: string;
  depth: number;
  productCount: number;
  roomTypes: RoomType[];
  children: CategoryNode[];
}

/** FR-CAT-01: three-level category tree, public. Counts include descendants' active products. */
@ApiTags('catalog')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('categories')
export class CategoriesController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Category tree with active product counts' })
  @ApiOkResponse({ type: CategoryResponse, isArray: true })
  async tree(): Promise<CategoryNode[]> {
    const [allRows, counts] = await Promise.all([
      this.prisma.category.findMany({ orderBy: [{ depth: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.product.groupBy({
        by: ['categoryId'],
        where: { kind: 'OBJECT', status: 'ACTIVE', deletedAt: null, takenDownAt: null, vendor: { status: 'APPROVED' } },
        _count: { _all: true },
      }),
    ]);
    const byId = new Map(allRows.map((r) => [r.id, r]));
    const children = new Map<string, string[]>();
    for (const r of allRows) {
      if (r.parentId) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r.id]);
    }
    // Walk actual parent/child links: visibility and roll-up do not depend on depth/order.
    const hidden = new Set<string>();
    const hideSubtree = (id: string): void => {
      if (hidden.has(id)) return;
      hidden.add(id);
      for (const childId of children.get(id) ?? []) hideSubtree(childId);
    };
    for (const r of allRows) if (r.status === 'HIDDEN') hideSubtree(r.id);
    const rows = allRows.filter((r) => !hidden.has(r.id));
    const descendants = new Map<string, Set<RoomType>>();
    const descendantTags = (id: string): Set<RoomType> => {
      const cached = descendants.get(id);
      if (cached) return cached;
      const tags = new Set(byId.get(id)?.roomTypes);
      descendants.set(id, tags);
      for (const childId of children.get(id) ?? []) {
        if (!hidden.has(childId)) for (const tag of descendantTags(childId)) tags.add(tag);
      }
      return tags;
    };
    // Inherit only ancestors' own tags, so siblings never leak through their parent.
    const effective = (id: string): RoomType[] => {
      const tags = new Set(descendantTags(id));
      let parentId = byId.get(id)?.parentId;
      while (parentId) {
        for (const tag of byId.get(parentId)?.roomTypes ?? []) tags.add(tag);
        parentId = byId.get(parentId)?.parentId;
      }
      return Object.values(RoomType).filter((tag) => tags.has(tag));
    };
    const countBy = new Map(counts.map((c) => [c.categoryId, c._count._all]));
    const nodes = new Map<string, CategoryNode>();
    for (const r of rows) {
      nodes.set(r.id, { id: r.id, name: r.name, nameEn: r.nameEn, slug: r.slug, depth: r.depth, productCount: countBy.get(r.id) ?? 0, roomTypes: effective(r.id), children: [] });
    }
    const roots: CategoryNode[] = [];
    for (const r of rows) {
      const node = nodes.get(r.id)!;
      if (r.parentId && nodes.has(r.parentId)) nodes.get(r.parentId)!.children.push(node);
      else roots.push(node);
    }
    // Roll counts up so a parent chip shows everything beneath it.
    const rollUp = (n: CategoryNode): number => {
      n.productCount += n.children.reduce((sum, c) => sum + rollUp(c), 0);
      return n.productCount;
    };
    roots.forEach(rollUp);
    return roots;
  }
}
