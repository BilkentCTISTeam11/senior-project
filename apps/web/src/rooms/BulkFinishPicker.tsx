import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice, useInfiniteProducts } from '../catalog/catalog.api';
import { cn } from '../lib/cn';
import { surfaceTargetOfOp } from './bulkFinishOps';
import type { HomeDesignApplyOp } from './homeDesigns.api';

/**
 * P3-7 S6: the material choice of the bulk finish — the catalogue's surface products for the op's target (floor, wall, ceiling; a baseboard
 * takes wall products). The editor's `SurfacePicker` lives in `editor/sheets` and is bound to the editor store (`useEditorStore`), which the
 * set page does not have; this is the same catalogue query and the same pick (a product id; variants are chosen in the editor) without it.
 */
export function BulkFinishPicker({ op, selectedId, onPick }: { op: HomeDesignApplyOp; selectedId: string | null; onPick: (product: { id: string; name: string }) => void }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const listing = useInfiniteProducts({ kind: 'SURFACE', surfaceTarget: surfaceTargetOfOp(op), q: search.trim() || undefined, pageSize: 24 });
  const items = (listing.data?.pages ?? []).flatMap((page) => page.items).filter((card, i, all) => all.findIndex((c) => c.id === card.id) === i);
  return (
    <div data-testid="bulk-picker" className="space-y-2">
      <input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={t('catalog.searchPlaceholder')}
        aria-label={t('homeDesigns.bulk.search')}
        className="h-11 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm"
      />
      {listing.isPending && <p role="status" className="text-sm text-ink-500">{t('common.loading')}</p>}
      {listing.isError && <p role="alert" className="text-sm text-warning-600">{t('common.error')}</p>}
      {listing.data && items.length === 0 && <p className="text-sm text-ink-500">{t('homeDesigns.bulk.empty')}</p>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {items.map((card) => {
          const selected = selectedId === card.id;
          const unit = card.priceUnit === 'M2' ? 'm²' : card.priceUnit === 'LITRE' ? 'L' : '';
          return (
            <button
              key={card.id}
              type="button"
              data-testid={`bulk-material-${card.id}`}
              aria-pressed={selected}
              onClick={() => onPick({ id: card.id, name: card.name })}
              className={cn('min-w-0 overflow-hidden rounded-xl bg-white text-left ring-2', selected ? 'ring-emerald-500' : 'ring-ink-200')}
            >
              {card.thumbnailUrl ? <img src={card.thumbnailUrl} alt="" loading="lazy" className="aspect-square w-full object-cover" /> : <div aria-hidden className="aspect-square w-full bg-ink-100" />}
              <span className="block p-2">
                <span className="block text-[13px] font-medium">{card.name}</span>
                <span className="block text-xs text-ink-500">{card.vendor.companyName}</span>
                <span className="mt-1 block text-[13px] font-semibold">{formatPrice(card.price, card.currency)}{unit ? `/${unit}` : ''}</span>
              </span>
            </button>
          );
        })}
      </div>
      {listing.hasNextPage && (
        <button type="button" data-testid="bulk-more" disabled={listing.isFetchingNextPage} onClick={() => void listing.fetchNextPage()} className="min-h-9 rounded-lg border border-ink-200 px-3 text-sm">
          {t('homeDesigns.bulk.more')}
        </button>
      )}
    </div>
  );
}
