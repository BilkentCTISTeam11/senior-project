import { ExternalLink, MapPin, Star } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useVendor } from '../catalog/catalog.api';
import { ProductGrid } from '../components/catalog/ProductCard';
import { ReviewsSection } from '../components/catalog/ReviewsSection';
import { Card } from '../components/ui/Card';
import { PageHeader } from '../components/ui/PageHeader';

/** FR-CAT-08 — public vendor profile: description, locations, rating, listings. */
export function VendorPage() {
  const { t } = useTranslation();
  const { slug } = useParams();
  const vendor = useVendor(slug);
  if (vendor.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (vendor.isError || !vendor.data)
    return <p className="text-danger-600">{t('catalog.notFound')}</p>;
  const v = vendor.data;
  return (
    <section className="space-y-5">
      <PageHeader title={v.companyName} back />
      <div className="flex flex-wrap items-center gap-3 text-sm text-ink-700">
        {v.ratingCount > 0 && (
          <span className="inline-flex items-center gap-1">
            <Star className="size-4" aria-hidden /> {v.averageRating.toFixed(1)} ({v.ratingCount})
          </span>
        )}
        <span>{t('vendorPublic.listings', { count: v.productCount })}</span>
        {v.websiteUrl && (
          <a
            href={v.websiteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-emerald-600 hover:underline"
          >
            <ExternalLink className="size-4" aria-hidden /> {t('catalog.vendorSite')}
          </a>
        )}
      </div>
      {v.description && <p className="text-ink-700">{v.description}</p>}

      <div className="grid gap-2 sm:grid-cols-2">
        {v.locations.map((l) => (
          <Card key={l.id} className="flex items-start gap-3 p-4">
            <MapPin className="mt-0.5 size-4 shrink-0 text-ink-500" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">{l.name}</p>
              <p className="text-sm text-ink-700">
                {l.address}, {l.district ? `${l.district}, ` : ''}
                {l.city}
              </p>
              {l.latitude !== null && l.longitude !== null && (
                <Link
                  to={`/map?vendor=${encodeURIComponent(v.slug)}&location=${encodeURIComponent(l.id)}`}
                  aria-label={t('map.showStoreOnMap', { store: l.name })}
                  className="text-sm text-emerald-600 hover:underline"
                >
                  {t('map.showOnMap')}
                </Link>
              )}
            </div>
          </Card>
        ))}
      </div>

      <h2 className="font-semibold">{t('vendorPublic.products')}</h2>
      {v.products.length === 0 ? (
        <p className="text-ink-500">{t('catalog.empty')}</p>
      ) : (
        <ProductGrid products={v.products} />
      )}

      <ReviewsSection kind="store" refId={v.slug} average={v.averageRating} count={v.ratingCount} />
    </section>
  );
}
