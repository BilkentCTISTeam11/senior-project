import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCategoryName } from '../../catalog/categories.api';
import { Link } from 'react-router';
import { type ListParams, useAdminList } from '../../admin/api';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { EmptyState } from '../../admin/components/StateViews';
import { FilterChips } from '../../admin/components/StatTile';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDayTime } from '../../admin/format';
import { productsNav } from '../../admin/nav';
import { checkLabelKey, type ProductQueueRow, type Risk, useBulkReviewed, useProductCounts } from '../../admin/products.api';
import { adminButton, adminLinkButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { AdminWrite } from '../../admin/components/AdminWrite';

type Filter = 'all' | 'new' | 'update' | 'high' | 'taken_down';

const RISK_TONE: Record<Risk, ChipTone> = { LOW: 'success', MEDIUM: 'warning', HIGH: 'danger' };

/** A10 Ürün Moderasyon Kuyruğu [FR-AST-08]: live listings waiting for a post-publication review (K2). */
export function AdminProductsPage() {
  const { t } = useTranslation();
  const categoryName = useCategoryName();
  const counts = useProductCounts();
  const bulk = useBulkReviewed();
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const takenDown = filter === 'taken_down';

  const params: ListParams = takenDown
    ? { view: 'taken_down' }
    : filter === 'new' || filter === 'update'
      ? { kind: filter }
      : filter === 'high'
        ? { risk: 'high' }
        : {};
  const list = useAdminList<ProductQueueRow>(['catalog', 'queue', filter], '/admin/products/moderation', params);

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allShown = list.items.length > 0 && list.items.every((p) => selected.has(p.id));

  const checksLabel = (p: ProductQueueRow) =>
    p.failedChecks.length === 0 ? t('admin.products.allChecksPass') : p.failedChecks.map((c) => t(checkLabelKey(c, p.productKind))).join(' + ');

  const columns: Column<ProductQueueRow>[] = [
    ...(takenDown
      ? []
      : [
          {
            key: 'select',
            header: (
              <input
                type="checkbox"
                aria-label={t('admin.products.selectAll')}
                checked={allShown}
                onChange={() => setSelected(allShown ? new Set() : new Set(list.items.map((p) => p.id)))}
              />
            ),
            className: 'w-[44px]',
            render: (p: ProductQueueRow) => (
              <input type="checkbox" aria-label={t('admin.products.select', { name: p.name })} checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
            ),
          } satisfies Column<ProductQueueRow>,
        ]),
    {
      key: 'product',
      header: t('admin.products.columns.product'),
      className: 'w-[320px]',
      render: (p) => (
        <span className="font-semibold text-ink-950">
          {p.name} <span className="font-normal text-ink-500">· {p.vendor.companyName}</span>
        </span>
      ),
    },
    { key: 'category', header: t('admin.products.columns.category'), className: 'w-[160px]', render: (p) => categoryName(p.category) },
    takenDown
      ? { key: 'reason', header: t('admin.products.columns.takedownReason'), className: 'w-[300px]', render: (p) => p.takedownReason }
      : { key: 'checks', header: t('admin.products.columns.checks'), className: 'w-[300px]', render: checksLabel },
    {
      key: 'risk',
      header: t('admin.products.columns.risk'),
      className: 'w-[110px]',
      render: (p) => <StatusChip tone={RISK_TONE[p.risk]}>{t(`admin.products.risk.${p.risk}`)}</StatusChip>,
    },
    {
      key: 'date',
      header: t(takenDown ? 'admin.products.columns.takenDown' : 'admin.products.columns.submitted'),
      className: 'w-[150px]',
      render: (p) => formatDayTime(takenDown && p.takenDownAt ? p.takenDownAt : p.contentUpdatedAt),
    },
    {
      key: 'open',
      header: '',
      render: (p) => (
        <Link to={`/admin/products/${p.id}`} className={adminLinkButton}>
          {t('admin.products.review')}
        </Link>
      ),
    },
  ];

  const c = counts.data;
  const label = (f: Filter) => {
    const n = c ? { all: c.queue, new: c.new, update: c.update, high: c.highRisk, taken_down: c.takenDown }[f] : undefined;
    return `${t(`admin.products.filters.${f}`)}${n === undefined ? '' : ` · ${n}`}`;
  };

  return (
    <AdminPage
      title={t('admin.products.title')}
      description={t('admin.products.subtitle')}
      subNav={<SubNav items={productsNav} label={t('admin.nav.products')} />}
      actions={
        !takenDown && (
          <AdminWrite>
            <Button
              variant="primary"
              className={adminButton.primary}
              disabled={selected.size === 0}
              loading={bulk.isPending}
              onClick={() => bulk.mutate([...selected], { onSuccess: () => setSelected(new Set()) })}
            >
              {t('admin.products.bulk', { count: selected.size })}
            </Button>
          </AdminWrite>
        )
      }
    >
      <FilterChips
        label={t('admin.products.filters.label')}
        value={filter}
        onChange={(f) => {
          setFilter(f);
          setSelected(new Set());
        }}
        options={(['all', 'new', 'update', 'high', 'taken_down'] as const).map((value) => ({ value, label: label(value) }))}
      />
      {bulk.isSuccess && bulk.data.skipped.length > 0 && (
        <p className="text-sm text-ink-700" role="status">
          {t('admin.products.bulkSkipped', { count: bulk.data.skipped.length })}
        </p>
      )}
      <AdminTable
        title={t(takenDown ? 'admin.products.takenDownTitle' : 'admin.products.listTitle')}
        list={list}
        columns={columns}
        rowKey={(p) => p.id}
        actions={!takenDown && <span className="text-[13px] text-copper-600">{t('admin.products.oldestFirst')}</span>}
        empty={<EmptyState title={t(takenDown ? 'admin.products.takenDownEmpty' : 'admin.products.empty')} />}
      />
    </AdminPage>
  );
}
