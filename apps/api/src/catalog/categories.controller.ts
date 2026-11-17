import { RoomType } from '../generated/prisma/client';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CATALOG_GATED_SLUGS, CATALOG_MIN_VISIBLE } from '@keyif/catalog-manifest/catalog-gated';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { CategoryResponse } from './dto/category.response';
import { PrismaService } from '../prisma/prisma.service';
import { categoryGroupCounts } from './product-families.query';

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
  @ApiQuery({
    name: 'sparse',
    required: false,
    enum: ['1'],
    description:
      'CV2-16a / CV2-22: `1` also returns the new categories that are still thin (fewer than 2 cards). Used by the vendor/admin pickers and name lookups.',
  })
  @ApiOkResponse({ type: CategoryResponse, isArray: true })
  async tree(@Query('sparse') sparse?: string): Promise<CategoryNode[]> {
    const [allRows, counts] = await Promise.all([
      this.prisma.category.findMany({ orderBy: [{ depth: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }] }),
      // CV2-05v-2b: standalone products per category plus the distinct families present in each (a node counts cards, not rows).
      categoryGroupCounts(this.prisma),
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
    const nodes = new Map<string, CategoryNode>();
    for (const r of rows) {
      nodes.set(r.id, { id: r.id, name: r.name, nameEn: r.nameEn, slug: r.slug, depth: r.depth, productCount: counts.singles.get(r.id) ?? 0, roomTypes: effective(r.id), children: [] });
    }
    const roots: CategoryNode[] = [];
    for (const r of rows) {
      const node = nodes.get(r.id)!;
      if (r.parentId && nodes.has(r.parentId)) nodes.get(r.parentId)!.children.push(node);
      else roots.push(node);
    }
    // Roll counts up so a parent chip shows everything beneath it: standalone products add up, families are a set union so a
    // family split across leaves counts once at the parent (never the sum of the children).
    const rollUp = (n: CategoryNode): { singles: number; families: Set<string> } => {
      let singles = n.productCount;
      const families = new Set(counts.families.get(n.id));
      for (const child of n.children) {
        const below = rollUp(child);
        singles += below.singles;
        for (const familyId of below.families) families.add(familyId);
      }
      n.productCount = singles + families.size;
      return { singles, families };
    };
    roots.forEach(rollUp);
    return sparse === '1' ? roots : withoutThinGated(roots);
  }
}

/**
 * CV2-16a (owner 2026-11-02) and CV2-22: the 15 CV2-16a, 28 CV2-22 and 1 CV2-24 (`carsaf`) categories (`CATALOG_GATED_SLUGS`, 44) stay out of the public
 * tree until they hold `CATALOG_MIN_VISIBLE` cards (the rolled-up `productCount`: standalone products plus distinct families). A gated parent with no visible child left is
 * dropped too. Counts are not recomputed (the ancestors keep the cards of a hidden leaf, like a product reached by search or URL).
 * Other categories are unchanged; HIDDEN (A12) is applied before and always wins.
 */
export function withoutThinGated(nodes: CategoryNode[]): CategoryNode[] {
  const out: CategoryNode[] = [];
  for (const node of nodes) {
    const hadChildren = node.children.length > 0;
    node.children = withoutThinGated(node.children);
    if (CATALOG_GATED_SLUGS.has(node.slug)) {
      if (node.productCount < CATALOG_MIN_VISIBLE) continue;
      if (hadChildren && node.children.length === 0) continue;
    }
    out.push(node);
  }
  return out;
}
