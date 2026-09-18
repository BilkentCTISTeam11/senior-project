import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { type PricedProduct, summarizeCost } from '@keyif/scene-engine';
import { formatPrice } from '../../catalog/catalog.api';
import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { Sheet } from './Sheet';

/** Client-side mirror of the server summary (same engine); the server figure is authoritative at save/inquiry time. */
export function useCostSummary() {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return useMemo(() => {
    if (!scene) return null;
    const priced = new Map<string, PricedProduct>();
    for (const p of Object.values(products)) {
      priced.set(p.id, { productId: p.id, name: p.name, price: p.price, currency: p.currency, vendor: p.vendor, variants: p.variants.map((v) => ({ id: v.id, name: v.name, priceDelta: v.priceDelta })) });
    }
    return summarizeCost(scene, priced);
  }, [scene, products]);
}

/** Screen 13 — Cost summary [FR-DSN-15/16 · FR-SCAN-10 · NFR-LEG-05]. */
export function CostSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const cost = useCostSummary();
  const products = useEditorStore((s) => s.products);
  const designId = useEditorStore((s) => s.designId);
  const dirty = useEditorStore((s) => s.dirty);
  const navigate = useNavigate();
  if (!cost) return null;
  return (
    <Sheet title={t('editor.costTitle')} onClose={onClose}>
      {cost.vendors.length === 0 && <p className="text-ink-500">{t('editor.costEmpty')}</p>}
      {cost.vendors.map((v) => (
        <section key={v.vendorId} className="mb-4">
          <h3 className="mb-2 text-sm font-semibold">
            <Link to={`/v/${v.vendorSlug}`} className="hover:underline">{v.companyName}</Link>
          </h3>
          <div className="space-y-2">
            {cost.lines.filter((l) => l.vendorId === v.vendorId).map((l) => {
              const p = products[l.productId];
              return (
                <Link key={l.itemId} to={p ? `/p/${p.slug}` : '#'} className="flex items-center gap-3 rounded-card border border-ink-200 bg-white p-3">
                  <div className="size-12 shrink-0 overflow-hidden rounded-lg bg-ink-100">{p?.thumbnailUrl && <img src={p.thumbnailUrl} alt="" className="size-full object-cover" />}</div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {l.name}
                      {l.variantName && <span className="text-ink-500"> · {l.variantName}</span>}
                    </p>
                    <p className="text-sm text-ink-700">{formatPrice(l.unitPrice, cost.currency)}</p>
                  </div>
                </Link>
              );
            })}
          </div>
          <p className="mt-2 text-right text-sm">
            {t('editor.subtotal')} <strong>{formatPrice(v.subtotal, cost.currency)}</strong>
          </p>
        </section>
      ))}
      <p className="mt-6 text-right text-lg font-semibold">
        {t('editor.grandTotal')} {formatPrice(cost.total, cost.currency)}
      </p>
      {cost.unpriced.length > 0 && <p className="mt-1 text-xs text-warning-600">{t('editor.unpriced', { count: cost.unpriced.length })}</p>}
      <p className="mt-3 text-xs text-ink-500">{t('editor.capturedNotPriced')}</p>
      <p className="text-xs text-ink-500">{t('app.notASeller')}</p>
      <Button block className="mt-4" disabled={cost.vendors.length === 0 || dirty} onClick={() => navigate(`/messages/new?design=${designId}`)}>
        {t('editor.askVendors')}
      </Button>
      {dirty && <p className="mt-1 text-center text-xs text-ink-500">{t('editor.saveFirst')}</p>}
    </Sheet>
  );
}
