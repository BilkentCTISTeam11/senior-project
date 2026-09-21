import { Heart } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useFavorites } from '../catalog/favorites.api';
import { ProductGrid } from '../components/catalog/ProductCard';

/** Saved products (heart icon in the header / on each card). */
export function FavoritesPage() {
  const { t } = useTranslation();
  const favorites = useFavorites();

  return (
    <div>
      <h1 className="mb-4 text-xl font-semibold tracking-tight">{t('favorites.title')}</h1>
      {favorites.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {favorites.data && favorites.data.length === 0 && (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <Heart className="size-8 text-ink-300" aria-hidden />
          <p className="text-ink-500">{t('favorites.empty')}</p>
          <Link
            to="/"
            className="text-sm font-semibold text-emerald-600 underline-offset-2 hover:underline"
          >
            {t('favorites.browse')}
          </Link>
        </div>
      )}
      {favorites.data && favorites.data.length > 0 && <ProductGrid products={favorites.data} />}
    </div>
  );
}
