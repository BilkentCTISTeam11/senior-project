import { useTranslation } from 'react-i18next';
import { type SurfaceCostLine } from '@keyif/scene-engine';
import { formatPrice } from '../../catalog/catalog.api';
import { IndicativeBadge } from '../../components/catalog/IndicativeBadge';

/** Unit suffix of a surface price ("m²" or "L"). */
export const surfaceUnitLabel = (unit: SurfaceCostLine['unit']): string => (unit === 'M2' ? 'm²' : 'L');

/** A surface quantity as the cost sheet shows it: m² with two decimals, litres with one (tr-TR). */
export const formatSurfaceQuantity = (quantity: number, unit: SurfaceCostLine['unit']): string =>
  new Intl.NumberFormat('tr-TR', {
    minimumFractionDigits: unit === 'M2' ? 2 : 1,
    maximumFractionDigits: unit === 'M2' ? 2 : 1,
  }).format(quantity);

/** "₺180/m² × 50,60 m²": the unit price and quantity of one surface line (AI-14 F11 reuses it in the AI review). */
export const formatSurfaceRate = (line: Pick<SurfaceCostLine, 'unit' | 'unitPrice' | 'quantity'>, currency?: string): string => {
  const unit = surfaceUnitLabel(line.unit);
  return `${formatPrice(line.unitPrice, currency)}/${unit} × ${formatSurfaceQuantity(line.quantity, line.unit)} ${unit}`;
};

export function SurfaceCostLines({
  lines,
  currency,
  indicative,
}: {
  lines: SurfaceCostLine[];
  currency: string;
  /** CV2-16b1a: the product's price is an importer's estimate ("Tahmini"). */
  indicative?: (productId: string) => boolean;
}) {
  const { t } = useTranslation();
  if (!lines.length) return null;
  return (
    <section
      className="mt-3 border-t border-ink-100 pt-3"
      aria-label={t('editor.surfaceProducts.costGroup')}
    >
      <h4 className="mb-2 text-xs font-semibold text-ink-600">
        {t('editor.surfaceProducts.costGroup')}
      </h4>
      <ul className="space-y-3">
        {lines.map((line) => {
          // 51-B: a wall line can also cover columns and interior walls painted the same.
          const parts = [
            ...(line.target === 'WALL' && line.wallIndexes.length
              ? [t('editor.wallN', { n: line.wallIndexes.map((index) => index + 1).join(', ') })]
              : []),
            ...(line.structureIds?.length
              ? [t('editor.surfaceProducts.structureCount', { count: line.structureIds.length })]
              : []),
          ];
          const target = parts.length ? parts.join(' · ') : t(`editor.${line.target.toLowerCase()}`);
          const quantity = formatSurfaceQuantity(line.quantity, line.unit);
          const unit = surfaceUnitLabel(line.unit);
          return (
            <li
              key={`${line.productId}:${line.variantName ?? ''}:${line.target}:${line.wallIndexes.join(',')}:${line.structureIds?.join(',') ?? ''}`}
              className="text-[13px]"
              data-testid="surface-cost-line"
            >
              <p className="font-medium">{target}</p>
              <p>
                {line.name}
                {line.variantName && <span className="text-ink-500"> · {line.variantName}</span>}
              </p>
              <div className="mt-1 flex flex-wrap justify-between gap-2">
                <span className="text-xs text-ink-500">
                  {quantity} {unit} × {formatPrice(line.unitPrice, currency)}/{unit}
                </span>
                <strong>
                  {formatPrice(line.total, currency)}
                  {indicative?.(line.productId) && <IndicativeBadge />}
                </strong>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
