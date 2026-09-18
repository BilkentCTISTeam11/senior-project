import { Box } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatPrice, type ProductCard as ProductCardData } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';

/**
 * Figma symbol "ProductCard" (165×224 @390): image, dot indicator, name, vendor, price + [3D] badge.
 * Swiping between photographs in-card (FR-CAT-12) is Second Increment; v1 cycles on dot tap.
 */
export function ProductCardView({ product, className }: { product: ProductCardData; className?: string }) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const image = product.images[index] ?? product.images[0];
  return (
    <Link
      to={`/p/${product.slug}`}
      className={cn('group flex flex-col overflow-hidden rounded-card border border-ink-200 bg-white', className)}
    >
      <div className="relative aspect-[4/3] bg-ink-100">
        {image ? (
          <img src={image.url} alt={product.name} loading="lazy" className="size-full object-cover" />
        ) : (
          <div className="flex size-full items-center justify-center text-xs text-ink-500">{t('catalog.noPhoto')}</div>
        )}
        {product.has3d && (
          <span className="absolute right-2 top-2 flex items-center gap-1 rounded-md bg-ink-950/80 px-1.5 py-0.5 text-[11px] font-semibold text-ink-50">
            <Box className="size-3" aria-hidden /> 3D
          </span>
        )}
      </div>
      {product.images.length > 1 && (
        <div className="flex justify-center gap-1 pt-2" aria-hidden>
          {product.images.slice(0, 5).map((_, i) => (
            <button
              key={i}
              type="button"
              onClick={(e) => {
                e.preventDefault();
                setIndex(i);
              }}
              className={cn('size-1.5 rounded-full', i === index ? 'bg-ink-950' : 'bg-ink-300')}
            />
          ))}
        </div>
      )}
      <div className="flex flex-1 flex-col p-3">
        <p className="line-clamp-2 text-[15px] font-medium leading-snug">{product.name}</p>
        <p className="mt-0.5 text-xs text-ink-500">{product.vendor.companyName}</p>
        <p className="mt-auto pt-2 text-sm font-semibold">{formatPrice(product.price, product.currency)}</p>
      </div>
    </Link>
  );
}

export function ProductGrid({ products, className }: { products: ProductCardData[]; className?: string }) {
  return (
    <div className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4', className)}>
      {products.map((p) => (
        <ProductCardView key={p.id} product={p} />
      ))}
    </div>
  );
}
