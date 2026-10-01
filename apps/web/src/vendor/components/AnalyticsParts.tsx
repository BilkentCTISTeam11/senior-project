import { useTranslation } from 'react-i18next';
import { Chip } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import { type AnalyticsDays, type TrendPoint } from '../analytics.api';

const RANGES: AnalyticsDays[] = [7, 30, 90];

/** Period chips, a product filter and the date range of the data on screen. */
export function AnalyticsFilters({
  days,
  onDays,
  productId,
  onProduct,
  products,
  range,
  extra,
}: {
  days: AnalyticsDays;
  onDays: (value: AnalyticsDays) => void;
  productId: string;
  onProduct: (value: string) => void;
  products: { id: string; name: string }[];
  range?: { from: string; to: string };
  extra?: React.ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });
  return (
    <div className="flex flex-wrap items-center gap-2.5 rounded-[10px] border border-ink-200 bg-white px-3 py-2.5">
      {RANGES.map((value) => (
        <Chip
          key={value}
          active={days === value}
          onClick={() => onDays(value)}
          className="h-[26px] px-3 text-xs"
        >
          {t('vendorAnalytics.lastDays', { count: value })}
        </Chip>
      ))}
      <select
        value={productId}
        onChange={(event) => onProduct(event.target.value)}
        aria-label={t('vendorAnalytics.product')}
        className="h-8 max-w-[220px] rounded-lg border border-ink-200 bg-white px-2 text-xs"
      >
        <option value="">{t('vendorAnalytics.allProducts')}</option>
        {products.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {extra}
      {range && (
        <span className="ml-auto text-xs font-medium text-ink-500">
          {day(range.from)} – {day(range.to)}
        </span>
      )}
    </div>
  );
}

export type Series = 'views' | 'favourites' | 'placements' | 'inquiries';

/** Bar chart of one series over time; the latest bucket is the strong colour (Figma "Etkileşim trendi"). */
export function TrendBars({ points, series }: { points: TrendPoint[]; series: Series }) {
  const { t, i18n } = useTranslation();
  const max = Math.max(1, ...points.map((p) => p[series]));
  const label = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });
  return (
    <div>
      <div
        className="flex h-[300px] items-end gap-1 overflow-x-auto rounded-lg bg-ink-50 px-3 pb-3 pt-6"
        role="img"
        aria-label={t(`vendorAnalytics.series.${series}`)}
      >
        {points.map((point, index) => (
          <div
            key={point.start}
            className="flex h-full min-w-2 flex-1 flex-col justify-end"
            title={`${label(point.start)} · ${point[series].toLocaleString(i18n.language)}`}
          >
            <div
              className={cn(
                'rounded-t-md',
                index === points.length - 1 ? 'bg-emerald-500' : 'bg-emerald-100',
              )}
              style={{
                height: `${Math.max(point[series] === 0 ? 0 : 2, (point[series] / max) * 100)}%`,
              }}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs font-medium text-ink-500">
        <span>{points[0] ? label(points[0].start) : ''}</span>
        <span>{t('vendorAnalytics.peak', { value: max.toLocaleString(i18n.language) })}</span>
        <span>{points.length ? label(points[points.length - 1]!.start) : ''}</span>
      </div>
    </div>
  );
}

const LINE_COLOURS: Record<Series, string> = {
  views: '#5c7f60',
  favourites: '#b7791f',
  placements: '#1f2a24',
  inquiries: '#b4532a',
};

/** Line chart of several series at once, each scaled to its own maximum so small series stay readable. */
export function TrendLines({ points, series }: { points: TrendPoint[]; series: Series[] }) {
  const { t, i18n } = useTranslation();
  const width = 800;
  const height = 240;
  const x = (index: number) =>
    points.length <= 1 ? width / 2 : (index / (points.length - 1)) * width;
  const label = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-4 text-xs font-medium text-ink-700">
        {series.map((s) => {
          const total = points.reduce((sum, p) => sum + p[s], 0);
          return (
            <span key={s} className="inline-flex items-center gap-1.5">
              <span
                className="size-2.5 rounded-full"
                style={{ background: LINE_COLOURS[s] }}
                aria-hidden
              />
              {t(`vendorAnalytics.series.${s}`)} · {total.toLocaleString(i18n.language)}
            </span>
          );
        })}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-[260px] w-full rounded-lg bg-ink-50"
        role="img"
        aria-label={t('vendorAnalytics.trendAria')}
        preserveAspectRatio="none"
      >
        {[0.25, 0.5, 0.75].map((f) => (
          <line
            key={f}
            x1={0}
            x2={width}
            y1={height * f}
            y2={height * f}
            stroke="#e4ddd2"
            strokeWidth={1}
          />
        ))}
        {series.map((s) => {
          const max = Math.max(1, ...points.map((p) => p[s]));
          const path = points
            .map(
              (p, i) =>
                `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${(height - 12 - (p[s] / max) * (height - 28)).toFixed(1)}`,
            )
            .join(' ');
          return (
            <path
              key={s}
              d={path}
              fill="none"
              stroke={LINE_COLOURS[s]}
              strokeWidth={2.5}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      </svg>
      <div className="mt-2 flex justify-between text-xs font-medium text-ink-500">
        <span>{points[0] ? label(points[0].start) : ''}</span>
        <span>{points.length ? label(points[points.length - 1]!.start) : ''}</span>
      </div>
    </div>
  );
}

/** Horizontal funnel: each step as a bar relative to the first step, with its share of it. */
export function FunnelBars({ steps }: { steps: { key: string; label: string; count: number }[] }) {
  const { i18n } = useTranslation();
  // The steps are independent event counts, so a step can exceed the first one; bars scale to the largest and the
  // share of the first step is only shown where it is a real share (never above 100%).
  const top = Math.max(1, ...steps.map((s) => s.count));
  const first = steps[0]?.count ?? 0;
  return (
    <ul className="space-y-4">
      {steps.map((step, index) => (
        <li key={step.key} data-testid={`funnel-${step.key}`}>
          <div className="mb-1 flex items-baseline justify-between text-sm">
            <span className="font-medium text-ink-950">{step.label}</span>
            <span className="font-semibold text-ink-950">
              {step.count.toLocaleString(i18n.language)}
              {index > 0 && first > 0 && step.count <= first && (
                <span className="ml-2 text-xs font-normal text-ink-500">
                  %{((step.count / first) * 100).toFixed(1).replace('.', ',')}
                </span>
              )}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-ink-100">
            <div
              className="h-full rounded-full bg-emerald-500"
              style={{ width: `${Math.min(100, (step.count / top) * 100)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The CSV a vendor can download: one row per trend bucket, Excel-friendly (BOM, semicolons). */
export function downloadCsv(filename: string, header: string[], rows: (string | number)[][]) {
  const cell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + [header, ...rows].map((row) => row.map(cell).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
