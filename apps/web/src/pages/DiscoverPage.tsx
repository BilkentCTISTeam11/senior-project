import { MapPin } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useIsAuthenticated } from '../auth/auth.store';
import { useProducts } from '../catalog/catalog.api';
import { useCategoryTree } from '../catalog/categories.api';
import { ProductGrid } from '../components/catalog/ProductCard';
import { SearchBar } from '../components/catalog/SearchBar';
import { Chip, ChipRow } from '../components/ui/Chip';
import { Card } from '../components/ui/Card';

/**
 * Screens 03 / 03b — Discover. First launch lands here as a guest with no login screen
 * (FR-ACC-07); the inline sign-in card disappears once authenticated. Sponsored campaign
 * strip (FR-REC-05) is Second Increment and therefore absent, not disabled (NFR-USE-07).
 */
export function DiscoverPage() {
  const { t } = useTranslation();
  const authed = useIsAuthenticated();
  const [category, setCategory] = useState<string | undefined>();
  const categories = useCategoryTree();
  const products = useProducts({ category, pageSize: 24 });

  return (
    <section className="space-y-5">
      <h1 className="sr-only">{t('app.name')}</h1>
      {/* Search now lives in the desktop header (Yön A); kept here only for mobile quick access. */}
      <SearchBar className="md:hidden" />

      {!authed && (
        <Card className="flex items-center justify-between gap-3 p-4">
          <div>
            <p className="font-semibold">{t('discover.signInTitle')}</p>
            <p className="text-sm text-ink-500">{t('discover.signInBody')}</p>
          </div>
          <Link
            to="/login"
            className="flex h-10 shrink-0 items-center rounded-xl bg-ink-950 px-4 text-sm font-semibold text-ink-50"
          >
            {t('auth.signIn')}
          </Link>
        </Card>
      )}

      <ChipRow>
        <Chip active={!category} onClick={() => setCategory(undefined)}>
          {t('catalog.all')}
        </Chip>
        {categories.data?.map((c) => (
          <Chip key={c.id} active={category === c.slug} onClick={() => setCategory(c.slug)}>
            {c.name}
          </Chip>
        ))}
        <Link
          to="/map"
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-ink-300 bg-white px-3 text-sm text-ink-700"
        >
          <MapPin className="size-3.5" aria-hidden /> {t('map.title')}
        </Link>
      </ChipRow>

      {products.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {products.isError && <p className="text-danger-600">{t('common.error')}</p>}
      {products.data && products.data.items.length === 0 && (
        <p className="text-ink-500">{t('catalog.empty')}</p>
      )}
      {products.data && <ProductGrid products={products.data.items} />}

      <p className="text-xs text-ink-500">{t('app.notASeller')}</p>
    </section>
  );
}
