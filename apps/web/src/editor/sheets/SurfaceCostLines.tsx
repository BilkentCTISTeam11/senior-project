import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { type SurfaceCostLine } from '@keyif/scene-engine';
import { formatPrice } from '../../catalog/catalog.api';
import { DisplayOnlyBadge } from '../../components/catalog/DisplayOnlyBadge';
import { IndicativeBadge } from '../../components/catalog/IndicativeBadge';
import { designZonesEditEnabled } from '../designZones/designZonesGate';
import { ZoneCostLabel } from '../designZones/ZoneCostLabel';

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

/** Where a surface line is: the numbered walls and columns, else "Zemin" / "Duvar" / "Tavan". */
export function surfaceTargetLabel(line: SurfaceCostLine, t: TFunction): string {
  // 51-B: a wall line can also cover columns and interior walls painted the same.
  const parts = [
    ...(line.target === 'WALL' && line.wallIndexes.length
      ? [t('editor.wallN', { n: line.wallIndexes.map((index) => index + 1).join(', ') })]
      : []),
    ...(line.structureIds?.length
      ? [t('editor.surfaceProducts.structureCount', { count: line.structureIds.length })]
      : []),
  ];
  return parts.length ? parts.join(' · ') : t(`editor.${line.target.toLowerCase()}`);
}

export function SurfaceCostLines({
  lines,
  currency,
  indicative,
  displayOnly,
}: {
  lines: SurfaceCostLine[];
  currency: string;
  /** CV2-16b1a: the product's price is an importer's estimate ("Tahmini"). */
  indicative?: (productId: string) => boolean;
  /** S5: a display product (not for sale); its badge replaces "Tahmini". */
  displayOnly?: (productId: string) => boolean;
}) {
  const { t } = useTranslation();
  if (!lines.length) return null;
  // CV2-18: the percent is read-only; legacy stored lines have no wastePct and render as before.
  const wasteLines = lines.filter((line) => line.unit === 'M2' && (line.wastePct ?? 0) > 0);
  const m2 = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 });
  return (
    <section
      className="mt-3 border-t border-ink-100 pt-3"
      aria-label={t('editor.surfaceProducts.costGroup')}
    >
      <h4 className="mb-2 text-xs font-semibold text-ink-600">
        {t('editor.surfaceProducts.costGroup')}
      </h4>
      {wasteLines.length > 0 && (
        <p className="mb-2 text-xs text-ink-500">{t('editor.surfaceProducts.wasteInfo')}</p>
      )}
      <ul className="space-y-3">
        {lines.map((line) => {
          const target = surfaceTargetLabel(line, t);
          const quantity = formatSurfaceQuantity(line.quantity, line.unit);
          const unit = surfaceUnitLabel(line.unit);
          const waste =
            line.unit === 'M2' && (line.wastePct ?? 0) > 0
              ? line.packs
                ? t('editor.surfaceProducts.wastePacks', {
                    count: line.packs,
                    net: m2.format(line.area),
                    pct: pct.format(line.wastePct ?? 0),
                    gross: quantity,
                  })
                : t('editor.surfaceProducts.wasteNet', {
                    net: m2.format(line.area),
                    pct: pct.format(line.wastePct ?? 0),
                    gross: quantity,
                  })
              : null;
          const sourceText = line.wasteSource
            ? t(
                line.wasteSource === 'vendor'
                  ? 'editor.surfaceProducts.wasteSourceVendor'
                  : 'editor.surfaceProducts.wasteSourceCategory',
              )
            : undefined;
          return (
            <li
              key={`${line.productId}:${line.variantName ?? ''}:${line.target}:${line.wallIndexes.join(',')}:${line.structureIds?.join(',') ?? ''}`}
              className="text-[13px]"
              data-testid="surface-cost-line"
            >
              <p className="font-medium">{target}</p>
              {line.zoneIds?.length && designZonesEditEnabled() ? <ZoneCostLabel zoneIds={line.zoneIds} /> : null}
              <p>
                {line.name}
                {line.variantName && <span className="text-ink-500"> · {line.variantName}</span>}
              </p>
              {waste && (
                <p
                  className="mt-1 text-xs text-ink-500"
                  data-testid="surface-cost-waste"
                  title={sourceText}
                >
                  {waste}
                  {/* Touch devices and screen readers have no hover: the source is also read out. */}
                  {sourceText && <span className="sr-only"> ({sourceText})</span>}
                </p>
              )}
              <div className="mt-1 flex flex-wrap justify-between gap-2">
                <span className="text-xs text-ink-500">
                  {quantity} {unit} × {formatPrice(line.unitPrice, currency)}/{unit}
                </span>
                <strong>
                  {formatPrice(line.total, currency)}
                  {displayOnly?.(line.productId) ? (
                    <DisplayOnlyBadge />
                  ) : (
                    indicative?.(line.productId) && <IndicativeBadge />
                  )}
                </strong>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
