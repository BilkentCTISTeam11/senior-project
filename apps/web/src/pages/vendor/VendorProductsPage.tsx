import {
  Box,
  Eye,
  ImageOff,
  MessageCircle,
  MousePointer2,
  Pencil,
  Plus,
  Power,
  PowerOff,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { formatPrice } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Chip } from '../../components/ui/Chip';
import { PageHeader } from '../../components/ui/PageHeader';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import {
  type AssetStatus,
  type ProductStatus,
  type VendorProductListItem,
  useActivateProduct,
  useDeactivateProduct,
  useDeleteProduct,
  useVendorProducts,
} from '../../vendor/products.api';

type StatusFilter = ProductStatus | 'ALL';
const STATUSES: StatusFilter[] = ['ALL', 'DRAFT', 'ACTIVE', 'INACTIVE'];

const statusTone: Record<ProductStatus, string> = {
  DRAFT: 'bg-ink-100 text-ink-700',
  ACTIVE: 'bg-emerald-100 text-emerald-600',
  INACTIVE: 'bg-warning-600/10 text-warning-600',
};

const assetTone: Record<AssetStatus, string> = {
  PENDING: 'bg-warning-600/10 text-warning-600',
  VALIDATED: 'bg-success-600/10 text-success-600',
  REJECTED: 'bg-danger-600/10 text-danger-600',
};

export function VendorProductsPage() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<StatusFilter>('ALL');
  const [page, setPage] = useState(1);
  const [deleteTarget, setDeleteTarget] = useState<VendorProductListItem | null>(null);
  const [actionError, setActionError] = useState<unknown>();
  const products = useVendorProducts({
    status: status === 'ALL' ? undefined : status,
    page,
    pageSize: 30,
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

  const limit = products.data?.entitlements.activeListings.limit;

  return (
    <section className="space-y-5">
      <PageHeader
        title={t('vendorProducts.list.title')}
        actions={
          canWrite && (
            <Link
              to="/vendor/products/new"
              aria-label={t('vendorProducts.list.new')}
              className="inline-flex h-9 items-center gap-1 rounded-lg bg-emerald-500 px-3 text-[13px] font-semibold text-white hover:bg-emerald-600"
            >
              <Plus className="size-4" aria-hidden />
              <span className="hidden sm:inline">{t('vendorProducts.list.new')}</span>
            </Link>
          )
        }
      />

      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="flex flex-wrap gap-2">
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
        </div>
        {products.data && (
          <p className="text-sm font-medium text-ink-700">
            {t('vendorProducts.list.quota', {
              used: products.data.entitlements.activeListings.used,
              limit: limit ?? t('vendorProducts.unlimited'),
            })}
          </p>
        )}
      </div>

      {Boolean(actionError) && (
        <Alert tone="danger">
          {isApiError(actionError) ? actionError.message : t('common.error')}
          {isApiError(actionError) && actionError.code === 'QUOTA_EXCEEDED' && (
            <Link to="/vendor" className="ml-1 font-semibold underline">
              {t('vendorProducts.errors.upgrade')}
            </Link>
          )}
        </Alert>
      )}
      {products.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {products.isError && (
        <Alert tone="danger">
          {isApiError(products.error) ? products.error.message : t('common.error')}
        </Alert>
      )}
      {products.data?.items.length === 0 && (
        <Card className="flex flex-col items-center px-4 py-12 text-center">
          <Box className="mb-3 size-8 text-ink-300" aria-hidden />
          <h2 className="font-semibold">{t('vendorProducts.list.empty')}</h2>
          <p className="mt-1 text-sm text-ink-500">{t('vendorProducts.list.emptyHint')}</p>
        </Card>
      )}

      {products.data && products.data.items.length > 0 && (
        <Card className="overflow-hidden">
          <div className="hidden grid-cols-[minmax(240px,2fr)_minmax(140px,1fr)_120px_110px_120px_150px] gap-3 border-b border-ink-200 px-4 py-3 text-xs text-ink-500 lg:grid">
            <span>{t('vendorProducts.list.columns.product')}</span>
            <span>{t('vendorProducts.list.columns.category')}</span>
            <span>{t('vendorProducts.list.columns.price')}</span>
            <span>{t('vendorProducts.list.columns.status')}</span>
            <span>{t('vendorProducts.list.columns.performance')}</span>
            <span className="text-right">{t('vendorProducts.list.columns.actions')}</span>
          </div>
          <div className="divide-y divide-ink-200">
            {products.data.items.map((product) => (
              <ProductRow
                key={product.id}
                product={product}
                busy={activate.isPending || deactivate.isPending || remove.isPending}
                canWrite={canWrite}
                canPublish={canPublish}
                onStatus={() => void runStatusAction(product)}
                onDelete={() => setDeleteTarget(product)}
              />
            ))}
          </div>
        </Card>
      )}

      {products.data && products.data.total > products.data.pageSize && (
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
              pages: Math.ceil(products.data.total / products.data.pageSize),
            })}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={page >= Math.ceil(products.data.total / products.data.pageSize)}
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

function ProductRow({
  product,
  busy,
  canWrite,
  canPublish,
  onStatus,
  onDelete,
}: {
  product: VendorProductListItem;
  busy: boolean;
  canWrite: boolean;
  canPublish: boolean;
  onStatus: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="vendor-product-row"
      className="grid gap-3 p-4 lg:grid-cols-[minmax(240px,2fr)_minmax(140px,1fr)_120px_110px_120px_150px] lg:items-center"
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-ink-100">
          {product.thumbnailUrl ? (
            <img src={product.thumbnailUrl} alt="" className="size-full object-cover" />
          ) : (
            <ImageOff
              className="size-5 text-ink-300"
              aria-label={t('vendorProducts.list.noPhoto')}
            />
          )}
        </div>
        <div className="min-w-0">
          <Link
            to={`/vendor/products/${product.id}`}
            className="block truncate font-semibold hover:underline"
          >
            {product.name}
          </Link>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-xs font-medium',
                statusTone[product.status],
              )}
            >
              {t(`vendorProducts.status.${product.status}`)}
            </span>
            <AssetChip product={product} />
          </div>
        </div>
      </div>
      <p className="text-sm text-ink-700">
        <span className="text-ink-500 lg:hidden">
          {t('vendorProducts.list.columns.category')}:{' '}
        </span>
        {product.category.name}
      </p>
      <p className="text-sm font-medium">
        <span className="text-ink-500 lg:hidden">{t('vendorProducts.list.columns.price')}: </span>
        {formatPrice(product.price, product.currency)}
      </p>
      <span
        className={cn(
          'hidden w-fit rounded-full px-2 py-0.5 text-xs font-medium lg:inline-flex',
          statusTone[product.status],
        )}
      >
        {t(`vendorProducts.status.${product.status}`)}
      </span>
      <div
        className="flex flex-wrap gap-3 text-xs text-ink-500"
        aria-label={t('vendorProducts.list.columns.performance')}
      >
        <span className="inline-flex items-center gap-1" title={t('vendorProducts.metrics.views')}>
          <Eye className="size-3.5" aria-hidden />
          {product.viewCount}
        </span>
        <span
          className="inline-flex items-center gap-1"
          title={t('vendorProducts.metrics.placements')}
        >
          <MousePointer2 className="size-3.5" aria-hidden />
          {product.placeCount}
        </span>
        <span
          className="inline-flex items-center gap-1"
          title={t('vendorProducts.metrics.inquiries')}
        >
          <MessageCircle className="size-3.5" aria-hidden />
          {product.inquiryCount}
        </span>
      </div>
      <div className="flex justify-end gap-1">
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
  );
}

function AssetChip({ product }: { product: VendorProductListItem }) {
  const { t } = useTranslation();
  if (!product.asset)
    return (
      <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-500">
        {t('vendorProducts.asset.NONE')}
      </span>
    );
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 text-xs font-medium',
        assetTone[product.asset.status],
      )}
      title={product.asset.rejectionReason ?? undefined}
    >
      {t(`vendorProducts.asset.${product.asset.status}`)}
    </span>
  );
}
