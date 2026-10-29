import { Box, BrickWall } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatPrice, type ProductCard as ProductCardData } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';
import { FavoriteIconButton } from './FavoriteButton';

/**
 * Figma "ProductCard" (Web Screens 03/04): flat card — rounded image, name, vendor, price, [3D] badge.
 * Swiping between photographs in-card (FR-CAT-12) is Second Increment; v1 cycles on dot tap.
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
  const image = product.images[index] ?? product.images[0];
  return (
    <div className={cn('group relative flex flex-col', className)}>
      {/* `contents` keeps this a single real <a> around the card's navigable content without an
          extra box in the flex layout — the favorite button below stays a sibling, not nested
          inside the link, since a <button> is not valid content for an <a> (invalid HTML, and
          ambiguous keyboard/screen-reader activation). */}
      <Link to={`/p/${product.slug}`} className="contents">
        <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-ink-100">
          {image ? (
            <img
              src={image.url}
              alt={product.name}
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
          </div>
          {product.bundleItemCount > 0 && (
            <span className="absolute bottom-2 left-2 rounded-md bg-emerald-600/90 px-1.5 py-0.5 text-[11px] font-semibold text-white">
              {t('catalog.bundleBadge', { count: product.bundleItemCount })}
            </span>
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
        <div className="flex flex-1 flex-col pt-2.5">
          <p className="line-clamp-2 text-[15px] font-semibold leading-snug">{product.name}</p>
          <p className="mt-0.5 text-xs text-ink-500">{product.vendor.companyName}</p>
          <p className="mt-1 text-sm font-semibold">{formatPrice(product.price, product.currency)}</p>
        </div>
      </Link>
      <FavoriteIconButton productId={product.id} className="absolute left-2 top-2" />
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
