import { Box, ExternalLink, MapPin, Star } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { formatDims, formatPrice, useProduct } from '../catalog/catalog.api';
import { ProductGrid } from '../components/catalog/ProductCard';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Chip, ChipRow } from '../components/ui/Chip';
import { PageHeader } from '../components/ui/PageHeader';
import { cn } from '../lib/cn';

/**
 * Screen 05 — Product detail [FR-CAT-03/10 · FR-VND-05/06 · FR-MSG-01 · FR-MAP-03].
 * AR placement (FR-MOB-08) is mobile-only and therefore absent on web (NFR-USE-07).
 */
export function ProductPage() {
  const { t } = useTranslation();
  const { slug } = useParams();
  const navigate = useNavigate();
  const product = useProduct(slug);
  const [imageIndex, setImageIndex] = useState(0);
  const [variantId, setVariantId] = useState<string | null>(null);

  if (product.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (product.isError || !product.data) return <p className="text-danger-600">{t('catalog.notFound')}</p>;
  const p = product.data;
  const variant = p.variants.find((v) => v.id === variantId) ?? null;
  const price = p.price + (variant?.priceDelta ?? 0);
  const image = p.images[imageIndex] ?? p.images[0];
  const primaryLocation = p.vendor.locations[0];

  return (
    <article className="pb-28 md:pb-8">
      <PageHeader title={p.category.name} back />
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <div className="relative aspect-[4/3] overflow-hidden rounded-card bg-ink-100">
            {image ? <img src={image.url} alt={p.name} className="size-full object-cover" /> : <div className="flex size-full items-center justify-center text-ink-500">{t('catalog.noPhoto')}</div>}
            {p.asset && (
              <span className="absolute right-3 top-3 flex items-center gap-1 rounded-md bg-ink-950/80 px-2 py-1 text-xs font-semibold text-ink-50">
                <Box className="size-3.5" aria-hidden /> {t('catalog.has3d')}
              </span>
            )}
          </div>
          {p.images.length > 1 && (
            <div className="mt-2 flex gap-2 overflow-x-auto">
              {p.images.map((img, i) => (
                <button key={img.id} type="button" onClick={() => setImageIndex(i)} className={cn('size-16 shrink-0 overflow-hidden rounded-lg border-2', i === imageIndex ? 'border-ink-950' : 'border-transparent')}>
                  <img src={img.url} alt="" className="size-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{p.name}</h1>
            <p className="mt-1 text-xl font-semibold">{formatPrice(price, p.currency)}</p>
            <p className="mt-1 text-sm text-ink-500">
              {formatDims(p)} · {t('catalog.anchor')}: {t(`catalog.anchors.${p.anchorType}`)}
            </p>
          </div>

          {p.variants.length > 0 && (
            <div>
              <p className="mb-2 text-sm font-semibold">{t('catalog.variants')}</p>
              <ChipRow className="mx-0 flex-wrap px-0">
                <Chip active={variantId === null} onClick={() => setVariantId(null)}>
                  {t('catalog.standard')}
                </Chip>
                {p.variants.map((v) => (
                  <Chip key={v.id} active={variantId === v.id} onClick={() => setVariantId(v.id)}>
                    {v.type === 'COLOUR' && <span className="mr-1.5 inline-block size-3 rounded-full border border-ink-300" style={{ background: v.value }} aria-hidden />}
                    {v.name}
                    {v.priceDelta !== 0 && <span className="ml-1 text-xs text-ink-500">{v.priceDelta > 0 ? '+' : ''}{formatPrice(v.priceDelta, p.currency)}</span>}
                  </Chip>
                ))}
              </ChipRow>
              <p className="mt-1 text-xs text-ink-500">{t('catalog.variantsNote')}</p>
            </div>
          )}

          <Card className="flex items-center gap-3 p-4">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-ink-100 text-lg font-semibold text-ink-700">{p.vendor.companyName.slice(0, 1)}</div>
            <div className="min-w-0 flex-1">
              <Link to={`/v/${p.vendor.slug}`} className="block truncate font-semibold hover:underline">
                {p.vendor.companyName}
              </Link>
              <p className="truncate text-sm text-ink-500">
                {primaryLocation?.city}
                {p.vendor.ratingCount > 0 && (
                  <>
                    {' · '}
                    <Star className="inline size-3.5 -translate-y-px" aria-hidden /> {p.vendor.averageRating.toFixed(1)} ({p.vendor.ratingCount})
                  </>
                )}
              </p>
            </div>
            <Link to={`/map?vendor=${p.vendor.slug}`} aria-label={t('map.title')} className="flex size-10 items-center justify-center rounded-lg border border-ink-300">
              <MapPin className="size-4" />
            </Link>
          </Card>

          <div>
            <h2 className="mb-1 font-semibold">{t('catalog.description')}</h2>
            <p className="whitespace-pre-line text-ink-700">{p.description || '—'}</p>
          </div>

          {(p.materials.length > 0 || p.colours.length > 0) && (
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {p.materials.length > 0 && (
                <div>
                  <dt className="text-ink-500">{t('catalog.materials')}</dt>
                  <dd>{p.materials.join(', ')}</dd>
                </div>
              )}
              {p.colours.length > 0 && (
                <div>
                  <dt className="text-ink-500">{t('catalog.colours')}</dt>
                  <dd>{p.colours.join(', ')}</dd>
                </div>
              )}
            </dl>
          )}

          {p.externalUrl && (
            <a href={p.externalUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-accent-600 underline-offset-2 hover:underline">
              <ExternalLink className="size-4" aria-hidden /> {t('catalog.vendorSite')}
            </a>
          )}
          <p className="text-xs text-ink-500">{t('app.notASeller')}</p>
        </div>
      </div>

      {p.otherFromVendor.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-3 font-semibold">{t('catalog.otherFromVendor', { vendor: p.vendor.companyName })}</h2>
          <ProductGrid products={p.otherFromVendor} />
        </section>
      )}

      <div className="fixed inset-x-0 bottom-16 z-10 border-t border-ink-200 bg-ink-50/95 p-3 backdrop-blur md:static md:mt-6 md:border-0 md:bg-transparent md:p-0">
        <div className="mx-auto flex max-w-6xl gap-3">
          <Button block onClick={() => navigate('/rooms', { state: { placeProductId: p.id } })}>
            {t('catalog.placeInRoom')}
          </Button>
          <Button block variant="secondary" onClick={() => navigate(`/messages/new?product=${p.slug}`)}>
            {t('catalog.askVendor')}
          </Button>
        </div>
      </div>
    </article>
  );
}
