import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { CONTENT_REASONS, useAdminList } from '../../admin/api';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { EmptyState } from '../../admin/components/StateViews';
import { FilterChips } from '../../admin/components/StatTile';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDayTime } from '../../admin/format';
import { productsNav } from '../../admin/nav';
import { type AssetRow, formatMb, type ModelRequestRow, type ReviewQueue as ReviewQueueName, useDeliverModel, useModelRequestStatus, useReviewQueueCounts } from '../../admin/products.api';
import { adminButton, adminLinkButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { AdminWrite } from '../../admin/components/AdminWrite';
import { aiColumnText } from './model/aiColumn';

type Tab = 'review' | 'requests';

const REQUEST_TONE: Record<ModelRequestRow['status'], ChipTone> = {
  SUBMITTED: 'warning',
  IN_PROGRESS: 'info',
  DELIVERED: 'success',
  REJECTED: 'danger',
};

/** A20 list: scans and team models waiting for review, and the Tier 1 model requests (V31, decision K7). */
export function AdminModelsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('review');
  return (
    <AdminPage
      title={t('admin.models.title')}
      description={t('admin.models.subtitle')}
      subNav={<SubNav items={productsNav} label={t('admin.nav.products')} />}
    >
      <FilterChips
        label={t('admin.models.tabsLabel')}
        value={tab}
        onChange={setTab}
        options={[
          { value: 'review', label: t('admin.models.tabs.review') },
          { value: 'requests', label: t('admin.models.tabs.requests') },
        ]}
      />
      {tab === 'review' ? <ReviewQueue /> : <Requests />}
    </AdminPage>
  );
}

function ReviewQueue() {
  const { t } = useTranslation();
  // OC-11 A: the score gate's three queues. The default (open) leaves out what the AI check holds and what it is checking.
  const [queue, setQueue] = useState<ReviewQueueName>('open');
  const counts = useReviewQueueCounts();
  const list = useAdminList<AssetRow>(['catalog', 'assets'], '/admin/assets', { queue });
  const count = (name: ReviewQueueName) => (counts.data ? ` (${counts.data[name]})` : '');
  const columns: Column<AssetRow>[] = [
    {
      key: 'product',
      header: t('admin.products.columns.product'),
      className: 'w-[320px]',
      render: (a) => (
        <span className="font-semibold text-ink-950">
          {a.product.name} <span className="font-normal text-ink-500">· {a.product.vendor.companyName}</span>
        </span>
      ),
    },
    {
      key: 'version',
      header: t('admin.models.columns.version'),
      className: 'w-[200px]',
      render: (a) => `v${a.version} · ${t(`admin.models.tier.${a.tier}`)}`,
    },
    {
      key: 'file',
      header: t('admin.models.columns.file'),
      className: 'w-[200px]',
      render: (a) => `${formatMb(a.fileSize)} · ${a.triangleCount?.toLocaleString('tr-TR') ?? '—'} ${t('admin.models.triangles')}`,
    },
    { key: 'date', header: t('admin.models.columns.uploaded'), className: 'w-[150px]', render: (a) => formatDayTime(a.createdAt) },
    // OC-09 W5c: the AI note as a number or a state word. Plain text: no sorting, no filter, no colour (rules 11 and 21).
    { key: 'ai', header: t('admin.models.aiColumn.header'), className: 'w-[130px]', render: (a) => aiColumnText(a.aiReview, t) },
    {
      key: 'open',
      header: '',
      render: (a) => (
        <Link to={`/admin/products/models/${a.id}`} className={adminLinkButton}>
          {t('admin.products.review')}
        </Link>
      ),
    },
  ];
  return (
    <>
      <FilterChips
        label={t('admin.models.queues.label')}
        value={queue}
        onChange={setQueue}
        options={[
          { value: 'open', label: `${t('admin.models.queues.open')}${count('open')}` },
          { value: 'held', label: `${t('admin.models.queues.held')}${count('held')}` },
          { value: 'waiting', label: `${t('admin.models.queues.waiting')}${count('waiting')}` },
        ]}
      />
      <AdminTable
        title={t('admin.models.reviewTitle')}
        list={list}
        columns={columns}
        rowKey={(a) => a.id}
        empty={<EmptyState title={t('admin.models.reviewEmpty')} />}
      />
    </>
  );
}

function Requests() {
  const { t } = useTranslation();
  const list = useAdminList<ModelRequestRow>(['catalog', 'model-requests'], '/admin/model-requests');
  const setStatus = useModelRequestStatus();
  const deliver = useDeliverModel();
  const [rejecting, setRejecting] = useState<ModelRequestRow | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [uploadFor, setUploadFor] = useState<string | null>(null);

  const deliverError =
    deliver.error && isApiError(deliver.error)
      ? ['ASSET_FORMAT', 'DELIVERY_IN_PROGRESS', 'REQUEST_TRANSITION'].includes(deliver.error.code)
        ? t(`admin.models.errors.${deliver.error.code}`)
        : t('admin.decision.failed')
      : null;

  const columns: Column<ModelRequestRow>[] = [
    {
      key: 'product',
      header: t('admin.products.columns.product'),
      className: 'w-[280px]',
      render: (r) => (
        <span className="font-semibold text-ink-950">
          {r.product.name} <span className="font-normal text-ink-500">· {r.vendor.companyName}</span>
        </span>
      ),
    },
    { key: 'note', header: t('admin.models.columns.note'), className: 'w-[240px]', render: (r) => r.note || '—' },
    {
      key: 'photos',
      header: t('admin.models.columns.photos'),
      className: 'w-[120px]',
      render: (r) => t('admin.models.photoCount', { count: r.photos.length }),
    },
    {
      key: 'status',
      header: t('admin.vendors.columns.status'),
      className: 'w-[220px]',
      render: (r) => (
        <div className="space-y-1">
          <StatusChip tone={REQUEST_TONE[r.status]}>{t(`admin.models.requestStatus.${r.status}`)}</StatusChip>
          {r.deliveredAsset && (
            <p className="text-xs text-ink-500">
              v{r.deliveredAsset.version} · {t(`admin.models.assetStatus.${r.deliveredAsset.status}`, { defaultValue: r.deliveredAsset.status })}
            </p>
          )}
        </div>
      ),
    },
    { key: 'date', header: t('admin.models.columns.requested'), className: 'w-[150px]', render: (r) => formatDayTime(r.createdAt) },
    {
      key: 'actions',
      header: t('admin.vendors.columns.actions'),
      render: (r) => (
        <div className="flex flex-wrap gap-2">
          {r.status === 'SUBMITTED' && (
            <AdminWrite>
              <Button variant="secondary" className={adminButton.secondary} loading={setStatus.isPending && setStatus.variables?.id === r.id} onClick={() => setStatus.mutate({ id: r.id, status: 'IN_PROGRESS' })}>
                {t('admin.models.start')}
              </Button>
            </AdminWrite>
          )}
          {r.deliveredAsset?.status === 'ADMIN_REVIEW' ? (
            <Link to={`/admin/products/models/${r.deliveredAsset.id}`} className={adminLinkButton}>
              {t('admin.models.reviewDelivery')}
            </Link>
          ) : (
            <AdminWrite>
              <Button
                variant="primary"
                className={adminButton.primary}
                loading={deliver.isPending && uploadFor === r.id}
                onClick={() => {
                  setUploadFor(r.id);
                  picker.current?.click();
                }}
              >
                {t('admin.models.upload')}
              </Button>
            </AdminWrite>
          )}
          <AdminWrite>
            <Button variant="secondary" className={adminButton.secondary} onClick={() => setRejecting(r)}>
              {t('admin.models.reject')}
            </Button>
          </AdminWrite>
        </div>
      ),
    },
  ];

  return (
    <>
      <input
        ref={picker}
        type="file"
        hidden
        accept=".glb,model/gltf-binary"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file && uploadFor) deliver.mutate({ id: uploadFor, file });
          e.target.value = '';
        }}
      />
      {deliverError && (
        <p role="alert" className="text-sm text-danger-600">
          {deliverError}
        </p>
      )}
      {deliver.isSuccess && (
        <p role="status" className="text-sm text-[#1a8552]">
          {t('admin.models.uploaded')}
        </p>
      )}
      <AdminTable
        title={t('admin.models.requestsTitle')}
        list={list}
        columns={columns}
        rowKey={(r) => r.id}
        actions={<span className="text-[13px] text-ink-500">{t('admin.models.requestsHint')}</span>}
        empty={<EmptyState title={t('admin.models.requestsEmpty')} />}
      />
      {rejecting && (
        <DecisionModal
          title={t('admin.models.rejectTitle', { name: rejecting.product.name })}
          description={t('admin.models.rejectBody')}
          confirmLabel={t('admin.models.reject')}
          reasons={CONTENT_REASONS}
          noteLabel={t('admin.vendors.modal.noteLabel')}
          pending={setStatus.isPending}
          error={setStatus.error}
          onClose={() => setRejecting(null)}
          onConfirm={(d) =>
            setStatus.mutate(
              { id: rejecting.id, status: 'REJECTED', adminNote: d.note, reasonCode: d.reasonCode },
              { onSuccess: () => setRejecting(null) },
            )
          }
        />
      )}
    </>
  );
}
