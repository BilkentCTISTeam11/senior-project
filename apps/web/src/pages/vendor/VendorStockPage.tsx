import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import { toErrorText } from '../../lib/errorText';
import {
  type StockRow,
  type StockStatus,
  type StockUpdate,
  useStock,
  useUpdateStock,
} from '../../vendor/stock.api';

const FILTERS: (StockStatus | 'ALL')[] = ['ALL', 'OUT', 'CRITICAL', 'LIMIT', 'OK'];

const badgeTone: Record<StockStatus, string> = {
  OUT: 'bg-danger-600/10 text-danger-600',
  CRITICAL: 'bg-copper-100 text-copper-600',
  LIMIT: 'bg-copper-100 text-copper-600',
  OK: 'bg-emerald-100 text-emerald-600',
  UNTRACKED: 'bg-ink-100 text-ink-500',
};

/** A number field holds the typed text while it is not a whole number in range, so nothing wrong is saved. */
interface Edit {
  stock?: number | null | string;
  minStock?: number | null | string;
  leadTimeDays?: number | null | string;
  available?: boolean;
}

const NUMBER_FIELDS = ['stock', 'minStock', 'leadTimeDays'] as const;
const hasInvalid = (patch: Edit) => NUMBER_FIELDS.some((field) => typeof patch[field] === 'string');

const keyOf = (row: StockRow) => `${row.kind}:${row.id}`;

/** Empty clears the field; a whole number from 0 to max is kept; anything else (negative, decimal) stays as typed. */
function numberInput(value: string, max: number): number | null | string {
  if (value.trim() === '') return null;
  if (!/^\d+$/.test(value.trim())) return value;
  const n = Number(value);
  return n <= max ? n : value;
}

/**
 * V14 Stok Yönetimi [FR-VND-06]: inventory metrics, an editable stock table per variant (or per
 * product without variants), the alert summary and the entry to the CSV import.
 */
export function VendorStockPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { canWrite } = useVendorAccess();
  const [filter, setFilter] = useState<StockStatus | 'ALL'>('ALL');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [saved, setSaved] = useState(false);
  const stock = useStock({ status: filter === 'ALL' ? undefined : filter, q, page });
  const update = useUpdateStock();
  const data = stock.data;
  const dirty = Object.keys(edits).length;
  const invalid = Object.values(edits).some(hasInvalid);

  const edit = (row: StockRow, patch: Edit) => {
    setSaved(false);
    setEdits((current) => ({ ...current, [keyOf(row)]: { ...current[keyOf(row)], ...patch } }));
  };

  const save = async () => {
    if (!data || dirty === 0 || invalid) return;
    const rows = new Map(data.items.map((row) => [keyOf(row), row]));
    const items: StockUpdate[] = Object.entries(edits).flatMap(([key, patch]) => {
      const row = rows.get(key);
      if (!row) return [];
      return [
        { ...(row.kind === 'VARIANT' ? { variantId: row.id } : { productId: row.id }), ...(patch as StockUpdate) },
      ];
    });
    try {
      await update.mutateAsync(items);
      setEdits({});
      setSaved(true);
    } catch {
      // the alert below reads update.error
    }
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[28px] font-bold leading-[41px] tracking-tight text-ink-950">
            {t('vendorStock.title')}
          </h1>
          <p className="text-[13px] text-ink-500">{t('vendorStock.subtitle')}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => navigate('/vendor/stock/import')}>
          {t('vendorStock.bulkUpdate')}
        </Button>
        <Button
          size="sm"
          disabled={!canWrite || dirty === 0 || invalid}
          loading={update.isPending}
          onClick={() => void save()}
        >
          {t('vendorStock.save')}
          {dirty > 0 && ` (${dirty})`}
        </Button>
      </div>

      {invalid && (
        <Alert tone="danger" className="py-2">
          {t('vendorStock.invalid')}
        </Alert>
      )}
      {update.isError && (
        <Alert tone="danger">
          {toErrorText(t, update.error)}
        </Alert>
      )}
      {saved && (
        <Alert tone="success" className="py-2">
          {t('vendorStock.saved')}
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Metric label={t('vendorStock.metrics.total')} value={data?.metrics.totalSku} />
        <Metric
          label={t('vendorStock.metrics.critical')}
          value={data?.metrics.critical}
          hint={t('vendorStock.metrics.criticalHint')}
        />
        <Metric
          label={t('vendorStock.metrics.out')}
          value={data?.metrics.outOfStock}
          hint={t('vendorStock.metrics.outHint')}
        />
        <Metric
          label={t('vendorStock.metrics.madeToOrder')}
          value={data?.metrics.madeToOrder}
          hint={t('vendorStock.metrics.madeToOrderHint')}
        />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 rounded-xl border border-ink-200 bg-white p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="mr-auto text-[15px] font-semibold text-ink-950">
              {t('vendorStock.table.title')}
            </h2>
            <input
              type="search"
              value={q}
              onChange={(event) => {
                setQ(event.target.value);
                setPage(1);
              }}
              aria-label={t('vendorStock.search')}
              placeholder={t('vendorStock.search')}
              className="h-9 w-56 rounded-xl border border-ink-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            />
          </div>
          <div className="mb-3 flex flex-wrap gap-2">
            {FILTERS.map((value) => (
              <Chip
                key={value}
                active={filter === value}
                onClick={() => {
                  setFilter(value);
                  setPage(1);
                }}
              >
                {t(`vendorStock.filter.${value}`)}
              </Chip>
            ))}
          </div>

          {stock.isPending && (
            <p className="py-6 text-sm text-ink-500" role="status">
              {t('common.loading')}
            </p>
          )}
          {stock.isError && (
            <div className="space-y-3 py-2" role="alert">
              <Alert tone="danger">
                {toErrorText(t, stock.error)}
              </Alert>
              <Button variant="secondary" size="sm" onClick={() => void stock.refetch()}>
                {t('common.retry')}
              </Button>
            </div>
          )}
          {data && data.items.length === 0 && (
            <p className="py-8 text-center text-sm text-ink-500">
              {data.metrics.totalSku === 0 ? t('vendorStock.empty') : t('vendorStock.noMatch')}
            </p>
          )}

          {data && data.items.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead>
                  <tr className="bg-ink-50 text-[11px] font-semibold text-ink-500">
                    <th className="rounded-l-md py-2 pl-3">{t('vendorStock.table.product')}</th>
                    <th className="py-2">{t('vendorStock.table.variant')}</th>
                    <th className="w-24 py-2">{t('vendorStock.table.stock')}</th>
                    <th className="w-24 py-2">{t('vendorStock.table.leadTime')}</th>
                    <th className="w-24 py-2">{t('vendorStock.table.min')}</th>
                    <th className="w-24 py-2">{t('vendorStock.table.available')}</th>
                    <th className="rounded-r-md py-2 pr-3">{t('vendorStock.table.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row) => (
                    <StockTableRow
                      key={keyOf(row)}
                      row={row}
                      edit={edits[keyOf(row)]}
                      disabled={!canWrite}
                      onEdit={(patch) => edit(row, patch)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data && data.total > data.pageSize && (
            <div className="mt-3 flex items-center justify-center gap-3">
              <Button
                size="sm"
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setPage((value) => value - 1)}
              >
                {t('common.back')}
              </Button>
              <span className="text-sm text-ink-500">
                {t('vendorProducts.list.page', {
                  page,
                  pages: Math.ceil(data.total / data.pageSize),
                })}
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={page >= Math.ceil(data.total / data.pageSize)}
                onClick={() => setPage((value) => value + 1)}
              >
                {t('vendorProducts.list.next')}
              </Button>
            </div>
          )}
        </div>

        <aside className="space-y-4">
          <div className="space-y-3 rounded-xl border border-ink-200 bg-white p-[18px]">
            <h2 className="text-[15px] font-semibold text-ink-950">
              {t('vendorStock.alerts.title')}
            </h2>
            <p className="text-[13px] text-ink-700">
              {t('vendorStock.alerts.summary', { count: data?.metrics.critical ?? 0 })}
            </p>
            <div className="border-t border-ink-200 pt-3">
              <p className="text-xs font-semibold text-ink-500">
                {t('vendorStock.alerts.autoPause')}
              </p>
              <p className="mt-1 text-xs text-ink-700">{t('vendorStock.alerts.autoPauseBody')}</p>
            </div>
          </div>
          <div className="space-y-3 rounded-xl border border-ink-200 bg-white p-[18px]">
            <h2 className="text-[15px] font-semibold text-ink-950">
              {t('vendorStock.import.title')}
            </h2>
            <p className="text-xs text-ink-700">{t('vendorStock.import.body')}</p>
            <Button size="sm" disabled={!canWrite} onClick={() => navigate('/vendor/stock/import')}>
              {t('vendorStock.import.choose')}
            </Button>
          </div>
        </aside>
      </div>
    </section>
  );
}

function Metric({ label, value, hint }: { label: string; value?: number; hint?: string }) {
  return (
    <div className="flex min-h-[110px] flex-col gap-1 rounded-xl border border-ink-200 bg-white px-[18px] pb-3.5 pt-4">
      <p className="text-xs text-ink-500">{label}</p>
      <p className="text-2xl font-bold leading-[35px] text-ink-950">{value ?? '–'}</p>
      {hint && <p className="text-[11px] font-semibold text-ink-500">{hint}</p>}
    </div>
  );
}

function StockTableRow({
  row,
  edit,
  disabled,
  onEdit,
}: {
  row: StockRow;
  edit?: Edit;
  disabled: boolean;
  onEdit: (patch: Edit) => void;
}) {
  const { t } = useTranslation();
  const value = (field: 'stock' | 'minStock' | 'leadTimeDays') =>
    (edit?.[field] !== undefined ? edit[field] : row[field]) ?? '';
  const available = edit?.available ?? row.available;
  const number = (field: 'stock' | 'minStock' | 'leadTimeDays', max: number, label: string) => (
    <input
      aria-invalid={typeof edit?.[field] === 'string' || undefined}
      type="number"
      min={0}
      max={max}
      step={1}
      inputMode="numeric"
      disabled={disabled}
      value={value(field)}
      aria-label={`${label} — ${row.productName}${row.variantName ? ` · ${row.variantName}` : ''}`}
      onChange={(event) => onEdit({ [field]: numberInput(event.target.value, max) })}
      className={cn(
        'h-8 w-20 rounded-lg border border-ink-200 bg-white px-2 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:bg-ink-100',
        typeof edit?.[field] === 'string' && 'border-danger-600 bg-danger-600/5',
      )}
    />
  );
  return (
    <tr data-testid="vendor-stock-row" className="border-b border-ink-200 last:border-b-0">
      <td className="py-2 pl-3 font-semibold text-ink-950">
        {row.productName}
        {row.productSku && <span className="font-normal text-ink-500"> · {row.productSku}</span>}
      </td>
      <td className="py-2 text-ink-700">
        {row.variantName ?? t('vendorStock.table.single')}
        {row.kind === 'VARIANT' && row.sku && <span className="text-ink-500"> · {row.sku}</span>}
      </td>
      <td className="py-2">{number('stock', 1_000_000, t('vendorStock.table.stock'))}</td>
      <td className="py-2">{number('leadTimeDays', 365, t('vendorStock.table.leadTime'))}</td>
      <td className="py-2">{number('minStock', 1_000_000, t('vendorStock.table.min'))}</td>
      <td className="py-2">
        {row.kind === 'VARIANT' ? (
          <label className="inline-flex items-center gap-1.5 text-ink-700">
            <input
              type="checkbox"
              disabled={disabled}
              checked={available ?? false}
              onChange={(event) => onEdit({ available: event.target.checked })}
            />
            {available ? t('vendorStock.table.on') : t('vendorStock.table.off')}
          </label>
        ) : (
          <span className="text-ink-300">—</span>
        )}
      </td>
      <td className="py-2 pr-3">
        <span
          className={cn(
            'inline-flex h-[26px] items-center rounded-full px-3 text-[11px] font-semibold',
            badgeTone[row.status],
          )}
        >
          {t(`vendorStock.status.${row.status}`)}
        </span>
      </td>
    </tr>
  );
}
