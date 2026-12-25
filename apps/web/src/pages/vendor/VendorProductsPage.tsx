import { Box, ImageOff, Pencil, Plus, Power, PowerOff, Search, Trash2, Upload, X } from 'lucide-react';
import { type RefObject, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { planName } from '../../lib/localNames';
import { useCategoryName } from '../../catalog/categories.api';
import { Link, useNavigate } from 'react-router';
import { isApiError } from '../../api/client';
import { formatPrice } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Chip } from '../../components/ui/Chip';
import { DataRow } from '../../components/ui/DataRow';
import { NoticeBanner } from '../../components/ui/NoticeBanner';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import { familyLineText } from '../../vendor/components/FamilyContext';
import { toErrorText } from '../../lib/errorText';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import { assetReasonText } from '../../lib/assetReason';
import {
  type AssetStatus,
  type ProductStatus,
  type VendorProductListItem,
  useActivateProduct,
  useDeactivateProduct,
  useDeleteProduct,
  useVendorProducts,
} from '../../vendor/products.api';
import { VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED } from '../../lib/unreadSentences';
import { useVendorModelStatuses, type VendorModelStatus } from '../../vendor/vendorModels.api';
import { VendorModelChip } from './photoModel/VendorModelStatus';

type StatusFilter = ProductStatus | 'ALL';
const STATUSES: StatusFilter[] = ['ALL', 'DRAFT', 'ACTIVE', 'INACTIVE'];

const statusTone: Record<ProductStatus, string> = {
  DRAFT: 'text-ink-700',
  ACTIVE: 'text-emerald-600',
  INACTIVE: 'text-warning-600',
};

const pending = 'bg-warning-600/10 text-warning-600';
const assetTone: Record<AssetStatus, string> = {
  PENDING: pending,
  CONVERTING: pending,
  VALIDATING: pending,
  ADMIN_REVIEW: 'bg-copper-100 text-copper-600',
  VALIDATED: 'bg-success-600/10 text-success-600',
  REJECTED: 'bg-danger-600/10 text-danger-600',
  FAILED: 'bg-danger-600/10 text-danger-600',
};

/**
 * V03 Ürünler · Dolu Durum and V04 Ürünler · Boş Durum ve Kota [FR-VND-06]: title row with counts, status
 * chips with the active-listing quota, the product list, and the first-product empty state with the plan notice.
 */
export function VendorProductsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [status, setStatus] = useState<StatusFilter>('ALL');
  const [page, setPage] = useState(1);
  const [typed, setTyped] = useState('');
  const q = useDebouncedValue(typed.trim(), 250);
  // A new search starts on the first page (adjusted during render, so the old page is never asked for the new words).
  const [pageQuery, setPageQuery] = useState(q);
  if (pageQuery !== q) {
    setPageQuery(q);
    setPage(1);
  }
  const searchInput = useRef<HTMLInputElement>(null);
  const [deleteTarget, setDeleteTarget] = useState<VendorProductListItem | null>(null);
  const [actionError, setActionError] = useState<unknown>();
  const products = useVendorProducts({
    status: status === 'ALL' ? undefined : status,
    page,
    pageSize: 30,
    q: q || undefined,
  });
  const { canWrite, canPublish } = useVendorAccess();
  const activate = useActivateProduct();
  const deactivate = useDeactivateProduct();
  const remove = useDeleteProduct();

  const runStatusAction = async (product: VendorProductListItem) => {
    setActionError(undefined);
    try {
      if (product.status === 'ACTIVE') await deactivate.mutateAsync(product.id);
      else await activate.mutateAsync(product.id);
    } catch (error) {
      setActionError(error);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setActionError(undefined);
    try {
      await remove.mutateAsync(deleteTarget.id);
      setDeleteTarget(null);
    } catch (error) {
      setActionError(error);
    }
  };

  const data = products.data;
  // The words the rows on screen belong to: while the next answer loads, the previous one stays and keeps its own label.
  const [shownQuery, setShownQuery] = useState('');
  if (data && !products.isPlaceholderData && shownQuery !== q) setShownQuery(q);
  // OC-37: the models from photos of the products on this page, in one request; nothing for a store that is not approved.
  const models = useVendorModelStatuses(data?.items.map((product) => product.id) ?? [], VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED && canPublish);
  const limit = data?.entitlements.activeListings.limit ?? null;
  const catalogueEmpty = data !== undefined && data.counts.all === 0;
  // Kept while a search is loading or failed without rows, so the field never loses focus.
  const showSearch = data ? !catalogueEmpty : typed !== '';
  const clearSearch = () => {
    setTyped('');
    searchInput.current?.focus();
  };
  const compact = new Intl.NumberFormat(i18n.language, {
    notation: 'compact',
    maximumFractionDigits: 1,
  });

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-2xl font-semibold leading-[34px] tracking-tight text-ink-950">
            {t('vendorProducts.list.title')}
          </h1>
          {data && (
            <p className="text-[13px] text-ink-500">
              {catalogueEmpty
                ? t('vendorProducts.list.subtitleEmpty')
                : t('vendorProducts.list.subtitle', {
                    total: data.counts.all,
                    active: data.counts.ACTIVE,
                  })}
            </p>
          )}
        </div>
        {canWrite && (
          <>
            {/* New listings (one by one or from CSV) wait for the approval; drafts already there stay editable. */}
            <Button
              variant="secondary"
              size="sm"
              disabled={!canPublish}
              title={canPublish ? undefined : t('vendorProducts.list.approvalRequired')}
              onClick={() => navigate('/vendor/stock/import')}
            >
              <Upload className="size-4" aria-hidden />
              <span className="hidden sm:inline">{t('vendorProducts.list.bulk')}</span>
            </Button>
            <Button
              size="sm"
              disabled={!canPublish}
              aria-label={t('vendorProducts.list.new')}
              title={canPublish ? undefined : t('vendorProducts.list.approvalRequired')}
              onClick={() => navigate('/vendor/products/new')}
            >
              <Plus className="size-4" aria-hidden />
              <span className="hidden sm:inline">{t('vendorProducts.list.new')}</span>
            </Button>
          </>
        )}
      </div>

      {canWrite && !canPublish && (
        <NoticeBanner tone="warning">{t('vendorProducts.list.approvalRequired')}</NoticeBanner>
      )}

      {showSearch && <ProductSearch inputRef={searchInput} value={typed} onChange={setTyped} onClear={clearSearch} />}

      <div className="flex flex-wrap items-center gap-2">
        {STATUSES.map((value) => (
          <Chip
            key={value}
            active={status === value}
            onClick={() => {
              setStatus(value);
              setPage(1);
            }}
          >
            {t(`vendorProducts.status.${value}`)}
          </Chip>
        ))}
        {data && (
          <p className="ml-1 text-[13px] font-medium text-ink-700">
            {t('vendorProducts.list.quotaShort', {
              used: data.entitlements.activeListings.used,
              limit: limit ?? t('vendorProducts.unlimited'),
            })}
          </p>
        )}
      </div>

      {Boolean(actionError) && (
        <Alert tone="danger">
          {toErrorText(t, actionError)}
          {isApiError(actionError) && actionError.code === 'QUOTA_EXCEEDED' && (
            <Link to="/vendor" className="ml-1 font-semibold underline">
              {t('vendorProducts.errors.upgrade')}
            </Link>
          )}
        </Alert>
      )}
      {products.isPending && (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      )}
      {products.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">
            {toErrorText(t, products.error)}
          </Alert>
          <Button variant="secondary" size="sm" onClick={() => void products.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}

      {data && shownQuery !== '' && data.items.length > 0 && (
        <p className="text-[13px] text-ink-500" role="status">
          {t('vendorProducts.list.searchCount', { count: data.total })}
        </p>
      )}

      {data && data.items.length === 0 && shownQuery !== '' && !catalogueEmpty && (
        <div
          className="flex flex-col items-center gap-4 rounded-[var(--radius-card)] border border-ink-200 bg-white px-5 py-20 text-center"
          role="status"
        >
          <div className="flex size-[72px] items-center justify-center rounded-[18px] bg-ink-100">
            <Search className="size-8 text-ink-300" aria-hidden />
          </div>
          <h2 className="max-w-full text-xl font-semibold text-ink-950 [overflow-wrap:anywhere]">
            {t('vendorProducts.list.searchEmpty', { q: shownQuery })}
          </h2>
          <p className="max-w-lg text-sm text-ink-500">
            {status === 'ALL' ? t('vendorProducts.list.searchEmptyHint') : t('vendorProducts.list.searchEmptyStatusHint')}
          </p>
          <Button variant="secondary" className="min-h-11" onClick={clearSearch}>
            {t('vendorProducts.list.searchClear')}
          </Button>
        </div>
      )}

      {data && data.items.length === 0 && (shownQuery === '' || catalogueEmpty) && (
        <div className="flex flex-col items-center gap-4 rounded-[var(--radius-card)] border border-ink-200 bg-white px-5 py-20 text-center">
          <div className="flex size-[72px] items-center justify-center rounded-[18px] bg-ink-100">
            <Box className="size-8 text-ink-300" aria-hidden />
          </div>
          <h2 className="text-xl font-semibold text-ink-950">
            {catalogueEmpty ? t('vendorProducts.list.emptyTitle') : t('vendorProducts.list.empty')}
          </h2>
          <p className="max-w-lg text-sm text-ink-500">
            {catalogueEmpty
              ? t('vendorProducts.list.emptyBody')
              : t('vendorProducts.list.emptyHint')}
          </p>
          {catalogueEmpty && canWrite && (
            <Button disabled={!canPublish} onClick={() => navigate('/vendor/products/new')}>
              {t('vendorProducts.list.createFirst')}
            </Button>
          )}
        </div>
      )}

      {data && data.items.length > 0 && (
        <Card className="overflow-hidden bg-white">
          {data.items.map((product) => (
            <ProductRow
              key={product.id}
              product={product}
              model={models.data?.get(product.id)}
              views={compact.format(product.viewCount)}
              busy={activate.isPending || deactivate.isPending || remove.isPending}
              canWrite={canWrite}
              canPublish={canPublish}
              onStatus={() => void runStatusAction(product)}
              onDelete={() => setDeleteTarget(product)}
            />
          ))}
        </Card>
      )}

      {data &&
        limit !== null &&
        !data.entitlements.planHidden &&
        (catalogueEmpty || data.entitlements.activeListings.used >= limit) && (
          <NoticeBanner tone="warning">
            {t('vendorProducts.list.quotaNotice', { plan: planName(t, data.entitlements.plan), limit })}
          </NoticeBanner>
        )}

      {data && data.total > data.pageSize && (
        <div className="flex items-center justify-center gap-3">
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

      {deleteTarget && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-product-title"
        >
          <Card className="w-full max-w-md p-5 shadow-xl">
            <h2 id="delete-product-title" className="text-lg font-semibold">
              {t('vendorProducts.delete.title')}
            </h2>
            <p className="mt-2 text-sm text-ink-700">
              {t('vendorProducts.delete.body', { name: deleteTarget.name })}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => setDeleteTarget(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                size="sm"
                variant="danger"
                loading={remove.isPending}
                onClick={() => void confirmDelete()}
              >
                {t('vendorProducts.actions.delete')}
              </Button>
            </div>
          </Card>
        </div>
      )}
    </section>
  );
}

function ProductSearch({
  inputRef,
  value,
  onChange,
  onClear,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="space-y-1.5 sm:max-w-sm">
      <label htmlFor={id} className="block text-sm font-medium text-ink-700">
        {t('vendorProducts.list.searchLabel')}
      </label>
      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          type="search"
          value={value}
          maxLength={120}
          autoComplete="off"
          enterKeyHint="search"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && value) {
              event.preventDefault();
              onClear();
            }
          }}
          placeholder={t('vendorProducts.list.searchPlaceholder')}
          // 16px on phones so iOS does not zoom; the native clear cross is replaced by the button below.
          className="h-11 w-full rounded-xl border border-ink-200 bg-white pl-3 pr-11 text-base focus:outline-none focus:ring-2 focus:ring-emerald-500/40 sm:text-sm [&::-webkit-search-cancel-button]:appearance-none"
        />
        {value && (
          <button
            type="button"
            onClick={onClear}
            aria-label={t('vendorProducts.list.searchClear')}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-xl text-ink-500 hover:text-ink-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
          >
            <X className="size-4" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

function ProductRow({
  product,
  model,
  views,
  busy,
  canWrite,
  canPublish,
  onStatus,
  onDelete,
}: {
  product: VendorProductListItem;
  model: VendorModelStatus | undefined;
  views: string;
  busy: boolean;
  canWrite: boolean;
  canPublish: boolean;
  onStatus: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const categoryName = useCategoryName();
  const meta = [
    categoryName(product.category),
    formatPrice(product.price, product.currency),
    product.imageCount > 0
      ? t('vendorProducts.list.images', { count: product.imageCount })
      : t('vendorProducts.list.noImages'),
  ].join(' · ');
  return (
    <DataRow
      data-testid="vendor-product-row"
      stackTrailing
      thumbnail={
        product.thumbnailUrl ? (
          <img src={product.thumbnailUrl} alt="" className="size-full object-cover" />
        ) : (
          <ImageOff className="size-5 text-ink-300" aria-label={t('vendorProducts.list.noPhoto')} />
        )
      }
      title={
        <Link to={`/vendor/products/${product.id}`} className="hover:underline">
          {product.name}
        </Link>
      }
      meta={
        product.family ? (
          <>
            {meta}
            <span className="block truncate" data-testid="vendor-family-line">
              {familyLineText(t, product.family)}
            </span>
          </>
        ) : (
          meta
        )
      }
      trailing={
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 max-md:justify-start">
          <span className={cn('font-medium', statusTone[product.status])}>
            {t(`vendorProducts.status.${product.status}`)}
            {product.status !== 'DRAFT' && ` · ${t('vendorProducts.list.views', { views })}`}
          </span>
          {product.takenDownAt && (
            <span className="rounded-full bg-danger-600/10 px-2 py-0.5 text-xs font-semibold text-danger-600" title={product.takedownReason ?? undefined}>
              {t('vendorProducts.takenDown.badge')}
            </span>
          )}
          <AssetChip product={product} />
          <VendorModelChip item={model} hasAsset={product.asset !== null} />
          <div className="flex gap-1">
            <Link
              to={`/vendor/products/${product.id}`}
              aria-label={t('vendorProducts.actions.edit')}
              className="flex size-9 items-center justify-center rounded-lg text-ink-700 hover:bg-ink-100"
            >
              <Pencil className="size-4" aria-hidden />
            </Link>
            <button
              type="button"
              disabled={busy || (product.status === 'ACTIVE' ? !canWrite : !canPublish)}
              onClick={onStatus}
              aria-label={
                product.status === 'ACTIVE'
                  ? t('vendorProducts.actions.deactivate')
                  : t('vendorProducts.actions.activate')
              }
              className="flex size-9 items-center justify-center rounded-lg text-ink-700 hover:bg-ink-100 disabled:opacity-40"
            >
              {product.status === 'ACTIVE' ? (
                <PowerOff className="size-4" aria-hidden />
              ) : (
                <Power className="size-4" aria-hidden />
              )}
            </button>
            <button
              type="button"
              disabled={busy || !canWrite}
              onClick={onDelete}
              aria-label={t('vendorProducts.actions.delete')}
              className="flex size-9 items-center justify-center rounded-lg text-danger-600 hover:bg-danger-600/10 disabled:opacity-40"
            >
              <Trash2 className="size-4" aria-hidden />
            </button>
          </div>
        </div>
      }
    />
  );
}

function AssetChip({ product }: { product: VendorProductListItem }) {
  const { t } = useTranslation();
  if (!product.asset)
    return (
      <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs font-normal text-ink-500">
        {t('vendorProducts.asset.NONE')}
      </span>
    );
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 text-xs font-medium',
        assetTone[product.asset.status],
      )}
      title={product.asset.rejectionReason ? assetReasonText(t, product.asset.rejectionReason) : undefined}
    >
      {t(`vendorProducts.asset.${product.asset.status}`)}
    </span>
  );
}
