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
        where: { status: 'ACTIVE', deletedAt: null, takenDownAt: null, vendor: { status: 'APPROVED' } },
        _count: { _all: true },
      }),
    ]);
    const countBy = new Map(counts.map((c) => [c.categoryId, c._count._all]));
    const nodes = new Map<string, CategoryNode>();
    // A12: a hidden category takes its whole subtree out of the public tree (rows come parents first).
    const hidden = new Set<string>();
    for (const r of allRows) if (r.status === 'HIDDEN' || (r.parentId && hidden.has(r.parentId))) hidden.add(r.id);
    const rows = allRows.filter((r) => !hidden.has(r.id));
    for (const r of rows) {
      nodes.set(r.id, { id: r.id, name: r.name, nameEn: r.nameEn, slug: r.slug, depth: r.depth, productCount: countBy.get(r.id) ?? 0, children: [] });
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
