import { useTranslation } from 'react-i18next';
import type { ExternalCostGroup as ExternalCost, ExternalCostLine } from '@keyif/scene-engine';
import { formatPrice } from '../../catalog/catalog.api';

/**
 * PRO-V1-8: what the design holds from outside Renoda, as its own group of a cost sheet. A product without a price says so and is not
 * counted as 0. The group carries no supplier (the client may get this sheet).
 */
export function ExternalCostGroup<L extends ExternalCostLine>({ external, currency, note }: {
  external: Omit<ExternalCost, 'lines'> & { lines: L[] };
  currency: string;
  /** A second line under a product (the home sheet: its rooms). */
  note?: (line: L) => string;
}) {
  const { t } = useTranslation();
  return (
    <section className="mt-3 rounded-xl bg-white p-3.5 ring-1 ring-ink-200" aria-labelledby="cost-external" data-testid="cost-external">
      <h3 id="cost-external" className="mb-2 text-sm font-semibold">{t('editor.external.costTitle')}</h3>
      <ul className="space-y-1.5">
        {external.lines.map((line) => (
          <li key={line.productId} className="text-[13px]" data-testid="cost-external-line">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="min-w-0 flex-1 basis-40 break-words text-ink-700">{line.name ?? t('editor.external.nameless')}</span>
              {line.unitPrice === null || line.total === null ? (
                <>
                  <span className="shrink-0 text-xs text-ink-500">{t('homeDesigns.cost.quantity', { count: line.quantity })}</span>
                  <span className="shrink-0 text-ink-500">{t('editor.external.noPrice')}</span>
                </>
              ) : (
                <>
                  <span className="shrink-0 text-xs text-ink-500">{t('homeDesigns.cost.quantity', { count: line.quantity })} × {formatPrice(line.unitPrice, currency)}</span>
                  <span className="shrink-0 font-medium">{formatPrice(line.total, currency)}</span>
                </>
              )}
            </div>
            {note && <p className="text-xs text-ink-500">{note(line)}</p>}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-right text-xs text-ink-500">
        {t('editor.subtotal')} <strong className="text-ink-950">{formatPrice(external.subtotal, currency)}</strong>
      </p>
      {external.unpricedCount > 0 && <p className="mt-1 text-xs text-warning-600">{t('editor.external.unpriced', { count: external.unpricedCount })}</p>}
    </section>
  );
}
