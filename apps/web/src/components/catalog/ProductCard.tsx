import { Box, BrickWall, ChevronLeft, ChevronRight, Sofa } from 'lucide-react';
import { useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  formatPrice,
  priceUnitSuffix,
  type ProductCard as ProductCardData,
  type ProductModularSeries,
  type ProductModularSeriesFinish,
} from '../../catalog/catalog.api';
import { type FamilySwatch, familyPickerHidden, isPickerMember, trAblativeSuffix } from '../../catalog/family';
import { labelOf } from '../../configurator/labelOf';
import { cn } from '../../lib/cn';
import { FavoriteIconButton } from './FavoriteButton';
import { DisplayOnlyBadge } from './DisplayOnlyBadge';
import { IndicativeBadge } from './IndicativeBadge';
import { SetSavingBadge } from './SetSaving';

/** Visible swatch size (px) is 24; the touch/click target around it is 44 (`size-11`). */
const SWATCH_LIMIT = 6;

/**
 * CV2-05v-3a: the family swatches of a card (colour dots, text chips, photo thumbnails by the API's `chip`). A swatch
 * opens that member's own page; the card itself keeps opening the card's product. A swatch that does not match the
 * current listing filter is dimmed and not actionable. Rendered outside the card's link (no interactive content
 * inside an anchor).
 */
function FamilySwatches({ product }: { product: ProductCardData }) {
  const { t } = useTranslation();
  const family = product.family;
  // CV2-04g S4: a spot family's size is chosen in the editor; the card shows the family "from" price and no swatches.
  if (!family || familyPickerHidden(family)) return null;
  const swatches = family.swatches.filter((s) => isPickerMember(s.axis)).slice(0, SWATCH_LIMIT);
  if (swatches.length === 0) return null;
  const more = Math.max(0, family.memberCount - swatches.length);
  return (
    <ul className="mt-1 flex flex-wrap items-center" data-testid="card-swatches" aria-label={t('catalog.family.options')}>
      {swatches.map((swatch) => (
        <li key={swatch.productId}>
          <SwatchLink swatch={swatch} current={swatch.productId === product.id} name={product.name} />
        </li>
      ))}
      {more > 0 && (
        <li className="px-1 text-xs font-medium text-ink-500" aria-label={t('catalog.family.moreOptions', { count: more })}>
          {t('catalog.family.more', { count: more })}
        </li>
      )}
    </ul>
  );
}

function SwatchLink({ swatch, current, name }: { swatch: FamilySwatch; current: boolean; name: string }) {
  const { t } = useTranslation();
  const label = t('catalog.family.openOption', { name, label: swatch.label });
  const face = (
    <span
      className={cn(
        'flex items-center justify-center rounded-full ring-1',
        swatch.chip === 'text' ? 'h-6 max-w-[88px] px-2 text-[11px] font-medium' : 'size-6',
        current ? 'ring-2 ring-emerald-500' : 'ring-ink-500',
        swatch.chip === 'text' && 'bg-white text-ink-700',
      )}
      style={swatch.chip === 'colour' && swatch.colourHex ? { background: swatch.colourHex } : undefined}
    >
      {swatch.chip === 'photo' && swatch.thumbnailUrl && (
        <img src={swatch.thumbnailUrl} alt="" loading="lazy" className="size-full rounded-full object-cover" />
      )}
      {swatch.chip === 'text' && <span className="truncate">{swatch.label}</span>}
    </span>
  );
  const box = cn('flex h-11 min-w-11 items-center justify-center', swatch.chip === 'text' && 'px-0.5');
  if (!swatch.matches)
    return (
      <span
        role="img"
        aria-label={`${label} · ${t('catalog.family.notMatching')}`}
        data-matches="false"
        className={cn(box, 'opacity-35')}
      >
        {face}
      </span>
    );
  return (
    <Link
      to={`/p/${swatch.slug}`}
      aria-label={label}
      aria-current={current ? 'true' : undefined}
      title={swatch.label}
      data-testid={`card-swatch-${swatch.slug}`}
      className={box}
    >
      {face}
    </Link>
  );
}

/** MOD-8: the configurator of a series, optionally in one of its finishes. */
export const seriesConfigureHref = (slug: string, finish?: string): string =>
  `/configure/${encodeURIComponent(slug)}${finish ? `?finish=${encodeURIComponent(finish)}` : ''}`;

/**
 * MOD-8: the colours of a series card (only finishes that build at least one preset, at most six, "+N" for the rest). A dot
 * opens the configurator in that colour; a finish without a colour is a text chip. Rendered outside the card's link, like
 * the family swatches.
 */
function SeriesSwatches({ name, slug, series }: { name: string; slug: string; series: ProductModularSeries }) {
  const { t } = useTranslation();
  const swatches = series.finishes.slice(0, SWATCH_LIMIT);
  if (swatches.length === 0) return null;
  const more = Math.max(0, series.finishCount - swatches.length);
  return (
    <ul className="mt-1 flex flex-wrap items-center" data-testid="card-series-swatches" aria-label={t('catalog.series.colours')}>
      {swatches.map((finish) => (
        <li key={finish.key}>
          <SeriesSwatchLink finish={finish} name={name} slug={slug} />
        </li>
      ))}
      {more > 0 && (
        <li className="px-1 text-xs font-medium text-ink-500">
          <span aria-hidden="true">{t('catalog.series.more', { count: more })}</span>
          <span className="sr-only">{t('catalog.series.moreColours', { count: more })}</span>
        </li>
      )}
    </ul>
  );
}

function SeriesSwatchLink({ finish, name, slug }: { finish: ProductModularSeriesFinish; name: string; slug: string }) {
  const { t, i18n } = useTranslation();
  const label = labelOf(finish, i18n.language);
  const chip = finish.colourHex === null;
  return (
    <Link
      to={seriesConfigureHref(slug, finish.key)}
      aria-label={t('catalog.series.configureIn', { name, label })}
      title={label}
      data-testid={`card-series-finish-${finish.key}`}
      className={cn('flex h-11 min-w-11 items-center justify-center', chip && 'px-0.5')}
    >
      <span
        className={cn(
          'flex items-center justify-center rounded-full ring-1 ring-ink-500',
          chip ? 'h-6 max-w-[88px] bg-white px-2 text-[11px] font-medium text-ink-700' : 'size-6',
        )}
        style={chip ? undefined : { background: finish.colourHex! }}
      >
        {chip && <span className="truncate">{label}</span>}
      </span>
    </Link>
  );
}

/**
 * Figma "ProductCard" (Web Screens 03/04): flat card — rounded image, name, vendor, price, [3D] badge.
 * Swiping between photographs in-card (FR-CAT-12) is Second Increment; v1 cycles on dot tap and on the
 * previous/next arrows (shown on hover, always on touch screens), wrapping around the dotted photos.
 */
export function ProductCardView({
  product,
  className,
}: {
  product: ProductCardData;
  className?: string;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  // MOD-8: a collapsed modular series stands for the whole system: its name, the configurator, its colours; no family swatches.
  const system = product.modular?.series ? product.modular : null;
  const series = system?.series ?? null;
  const title = system ? system.name : product.name;
  const image = product.images[index] ?? product.images[0];
  // The arrows step through the same photos as the dots (at most five).
  const photoCount = Math.min(product.images.length, 5);
  // Only the first photo loads with the card; the others are fetched once the pointer reaches the card (or a touch
  // lands on it), so an arrow press shows a photo that is already in the browser cache instead of starting a download.
  const preloaded = useRef(false);
  const preloadPhotos = () => {
    if (preloaded.current || photoCount < 2) return;
    preloaded.current = true;
    for (const img of product.images.slice(1, photoCount)) new Image().src = img.url;
  };
  const step = (e: MouseEvent, delta: number) => {
    // Inside the card's link: change the photo without opening the product.
    e.preventDefault();
    e.stopPropagation();
    preloadPhotos();
    setIndex((i) => (i + delta + photoCount) % photoCount);
  };
  const arrow =
    'absolute top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-ink-950 shadow-sm opacity-0 transition-opacity hover:bg-white focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100';
  return (
    <div className={cn('group relative flex flex-col', className)} onPointerEnter={preloadPhotos}>
      {/* `contents` keeps this a single real <a> around the card's navigable content without an
          extra box in the flex layout — the favorite button below stays a sibling, not nested
          inside the link, since a <button> is not valid content for an <a> (invalid HTML, and
          ambiguous keyboard/screen-reader activation). */}
      <Link to={system ? seriesConfigureHref(system.slug) : `/p/${product.slug}`} className="contents" data-testid="card-link">
        <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-ink-100">
          {image ? (
            <img
              src={image.url}
              alt={title}
              loading="lazy"
              className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-xs text-ink-500">
              {t('catalog.noPhoto')}
            </div>
          )}
          <div className="absolute right-2 top-2 flex flex-col items-end gap-1">
            {product.has3d && (
              <span className="flex items-center gap-1 rounded-md bg-ink-950/80 px-1.5 py-0.5 text-[11px] font-semibold text-ink-50">
                <Box className="size-3" aria-hidden /> 3D
              </span>
            )}
            {product.anchorType === 'SURFACE' && (
              <span className="rounded-md bg-white/90 px-1.5 py-0.5 text-[11px]">
                {t('catalog.surfaceBadge')}
              </span>
            )}
            {product.mountable && (
              <span className="flex items-center gap-1 rounded-md bg-white/90 px-1.5 py-0.5 text-[11px] font-semibold text-ink-700">
                <BrickWall className="size-3" aria-hidden /> {t('catalog.mountableBadge')}
              </span>
            )}
            {product.modular && (
              <span data-testid="card-modular-badge" className="flex items-center gap-1 rounded-md bg-white/90 px-1.5 py-0.5 text-[11px] font-semibold text-ink-700">
                <Sofa className="size-3" aria-hidden /> {t('catalog.modularBadge')}
              </span>
            )}
          </div>
          {product.bundleItemCount > 0 && (
            <span className="absolute bottom-2 left-2 rounded-md bg-emerald-600/90 px-1.5 py-0.5 text-[11px] font-semibold text-white">
              {t('catalog.bundleBadge', { count: product.bundleItemCount })}
            </span>
          )}
          {photoCount > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => step(e, -1)}
                aria-label={t('common.previous')}
                data-testid="card-photo-prev"
                className={cn(arrow, 'left-2')}
              >
                <ChevronLeft className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                onClick={(e) => step(e, 1)}
                aria-label={t('common.nextItem')}
                data-testid="card-photo-next"
                className={cn(arrow, 'right-2')}
              >
                <ChevronRight className="size-4" aria-hidden />
              </button>
            </>
          )}
          {product.images.length > 1 && (
            <div className="absolute inset-x-0 bottom-2 flex justify-center gap-1" aria-hidden>
              {product.images.slice(0, 5).map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    setIndex(i);
                  }}
                  className={cn('size-1.5 rounded-full', i === index ? 'bg-ink-950' : 'bg-white/80')}
                />
              ))}
            </div>
          )}
        </div>
        <div className={cn('flex flex-col pt-2.5', !product.family && !series && 'flex-1')}>
          <p className="line-clamp-2 text-[15px] font-semibold leading-snug" data-testid="card-title">{title}</p>
          <p className="mt-0.5 text-xs text-ink-500" data-testid="card-subtitle">
            {series
              ? [
                  product.vendor.companyName,
                  t('catalog.series.label'),
                  t('catalog.series.modules', { count: series.moduleCount }),
                ].join(' · ')
              : product.vendor.companyName}
          </p>
          <p className="mt-1 text-sm font-semibold" data-testid="card-price">
            {series
              ? t('catalog.series.modulesFrom', {
                  price: formatPrice(series.priceMin, series.currency),
                  suffix: trAblativeSuffix(series.priceMin),
                })
              : product.family && product.family.priceMin < product.family.priceMax
              ? t('catalog.family.priceFrom', {
                  price: formatPrice(product.family.priceMin, product.currency),
                  suffix: trAblativeSuffix(product.family.priceMin),
                })
              : formatPrice(product.price, product.currency)}
            {!series && priceUnitSuffix(product.priceUnit)}
            {product.displayOnly ? <DisplayOnlyBadge /> : product.priceIndicative && <IndicativeBadge />}
          </p>
          {!series && <SetSavingBadge offer={product.setOffer} currency={product.currency} className="mt-0.5" />}
        </div>
      </Link>
      {system && series ? (
        <SeriesSwatches name={system.name} slug={system.slug} series={series} />
      ) : (
        <FamilySwatches product={product} />
      )}
      {/* MOD-8 review: a favourite is per product, so on a series card it would save one module, not the series. Hidden there. */}
      {!series && <FavoriteIconButton productId={product.id} className="absolute left-2 top-2" />}
    </div>
  );
}

export function ProductGrid({
  products,
  className,
}: {
  products: ProductCardData[];
  className?: string;
}) {
  return (
    <div
      className={cn(
        'grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5',
        className,
      )}
    >
      {products.map((p) => (
        <ProductCardView key={p.id} product={p} />
      ))}
    </div>
  );
}
