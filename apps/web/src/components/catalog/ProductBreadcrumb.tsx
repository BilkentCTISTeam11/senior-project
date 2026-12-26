import { ChevronRight, House } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { type CategoryNode, useCategoryName, useCategoryTree } from '../../catalog/categories.api';
import type { ProductDetail } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';

function pathTo(nodes: CategoryNode[], id: string): CategoryNode[] | null {
  for (const node of nodes) {
    if (node.id === id) return [node];
    const below = pathTo(node.children ?? [], id);
    if (below) return [node, ...below];
  }
  return null;
}

const link =
  'inline-flex min-h-11 min-w-0 items-center rounded hover:text-ink-950 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 md:min-h-0';

/** Home > category > subcategory > product, in the order and with the addresses of the API's SEO page. */
export function ProductBreadcrumb({
  name,
  category,
}: {
  name: string;
  category: ProductDetail['category'] | undefined;
}) {
  const { t } = useTranslation();
  const tree = useCategoryTree();
  const categoryName = useCategoryName();
  // A still-thin category is not in the public tree: the product's own two levels stand in.
  const fromTree = category && Array.isArray(tree.data) ? pathTo(tree.data, category.id) : null;
  const crumbs: { slug: string; name: string }[] =
    fromTree ??
    (category
      ? [category.parent, category]
          .filter((c) => c !== null && c !== undefined)
          .map((c) => ({ slug: c.slug, name: categoryName(c) }))
      : []);
  const separator = <ChevronRight className="size-3.5 shrink-0 text-ink-300" aria-hidden />;
  return (
    <nav aria-label={t('catalog.breadcrumb')} className="mb-3 text-sm text-ink-500">
      <ol className="flex min-w-0 items-center gap-1">
        <li className="flex shrink-0 items-center gap-1">
          {/* Phones: an icon, so the category names get the width. */}
          <Link to="/" className={cn(link, 'min-w-11 justify-center md:min-w-0')}>
            <House className="size-4 md:hidden" aria-hidden />
            <span className="sr-only md:not-sr-only">{t('catalog.home')}</span>
          </Link>
          {separator}
        </li>
        {crumbs.map((c, i) => (
          // The product's own category keeps its name; the ones above it give way first.
          <li
            key={c.slug}
            className={cn('flex items-center gap-1', i === crumbs.length - 1 ? 'max-w-[45%] shrink-0' : 'min-w-0')}
          >
            <Link to={`/search?category=${encodeURIComponent(c.slug)}`} className={link}>
              <span className="truncate">{c.name}</span>
            </Link>
            {separator}
          </li>
        ))}
        <li className="min-w-16 flex-1 truncate text-ink-950" aria-current="page">
          {name}
        </li>
      </ol>
    </nav>
  );
}
