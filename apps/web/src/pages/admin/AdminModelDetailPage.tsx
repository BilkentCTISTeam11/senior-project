import type { CaptureReviewView } from '@keyif/scene-schema';
import { useMutation } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { api } from '../../api/client';
import { CONTENT_REASONS, type Paged } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { useAssetReviewPolling } from '../../admin/assetPolling';
import { AdminPage } from '../../admin/components/AdminPage';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { ErrorState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDate } from '../../admin/format';
import { productsNav } from '../../admin/nav';
import { type AssetDetail, type AssetRow, formatMb, formatSize, useAssetDecision, useAssetDetail, useSetAssetRecess } from '../../admin/products.api';
import { adminButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { useHeldLink } from '../../lib/heldLink';
import { AdminWrite } from '../../admin/components/AdminWrite';
import { assetReasonText } from '../../lib/assetReason';
import { toErrorText } from '../../lib/errorText';
import { AssetRecessControls } from '../../components/catalog/AssetRecessControls';
import { AI_NOTE_DISCLAIMER_ID, AiNoteCard } from './model/AiNoteCard';
import { EvidencePhotosCard } from './model/EvidencePhotosCard';
import { PhotoModelCard } from './model/PhotoModelCard';
import { PrecheckHistoryCard } from './model/PrecheckHistoryCard';
import { RejudgeButton } from './model/RejudgeButton';
import { ReviewHoldCard } from './model/ReviewHoldCard';
import { REVIEW_RENDERS_ID, ReviewRendersCard } from './model/ReviewRendersCard';

const ModelCanvas = lazy(() => import('../../components/catalog/ModelCanvas'));

/** What a signed link of this version is held by: a new `updatedAt` is a new file or new renders. */
const assetIdentity = (a: Pick<AssetDetail, 'id' | 'updatedAt'>) => `${a.id}:${a.updatedAt}`;

const STATUS_TONE: Record<string, ChipTone> = { ADMIN_REVIEW: 'warning', VALIDATED: 'success', REJECTED: 'danger', FAILED: 'danger' };

/** A20 3D Model İncelemesi [FR-AST-08, FR-AST-04]: viewer, validation figures, size check and the decision. */
export function AdminModelDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  // OC-09 W5b: the detail refetches by itself only while a judgement is expected soon, with a back-off and a stop.
  const polling = useAssetReviewPolling(id);
  const detail = useAssetDetail(id, polling.interval);
  // "Sonraki model": the oldest version waiting for review other than this one.
  const next = useMutation({
    mutationFn: () => api<Paged<AssetRow>>('/admin/assets?limit=200'),
    onSuccess: (page) => {
      const index = page.items.findIndex((a) => a.id === id);
      const target = page.items[index + 1] ?? page.items.find((a) => a.id !== id);
      if (target) navigate(`/admin/products/models/${target.id}`);
    },
  });
  // The render both panes of the before/after viewer show; a flaw of the AI note selects it and brings the viewer into sight.
  const [view, setView] = useState<CaptureReviewView>('front');
  const showView = (next: CaptureReviewView) => {
    setView(next);
    document.getElementById(REVIEW_RENDERS_ID)?.scrollIntoView?.({ block: 'nearest' });
  };
  // "Judge again" was accepted: show the waiting row now and poll for its note.
  const rejudged = () => {
    polling.restart();
    void detail.refetch();
  };
  const nav = <SubNav items={productsNav} label={t('admin.nav.products')} />;
  const actions = (
    <Button variant="primary" className={adminButton.primary} loading={next.isPending} onClick={() => next.mutate()}>
      {t('admin.models.next')}
    </Button>
  );

  // Only a detail that never loaded replaces the page. A failed refetch ("Refresh", a render's retry) keeps what is
  // shown, with the admin's typed note, and says so above it.
  if (detail.isPending || (detail.isError && !detail.data)) {
    return (
      <AdminPage title={t('admin.models.detailTitle')} subNav={nav} actions={actions}>
        {detail.isPending ? (
          <p className="text-ink-500" role="status">
            {t('common.loading')}
          </p>
        ) : (
          <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
        )}
      </AdminPage>
    );
  }
  const a = detail.data;
  // Review of f25b24c6 (m7): what a model from photos changes on this page follows the asset's tier, not whether the block
  // came: a TIER3_PHOTO_MODEL asset never has an AI note or "judge again" in this version (the judge never enrols it), and
  // a missing block is said, not left out.
  const fromPhotos = a.tier === 'TIER3_PHOTO_MODEL';
  return (
    <AdminPage title={t('admin.models.detailTitle')} description={t('admin.models.detailSubtitle')} subNav={nav} actions={actions}>
      {detail.isError && (
        <p role="alert" className="rounded-[10px] bg-[#fde6e3] p-3.5 text-[13px] font-semibold text-danger-600">
          {t('admin.models.refreshFailed')}
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Viewer asset={a} refetch={() => detail.refetch()} />
        <div className="space-y-6">
          <Report asset={a} />
          <ReviewHoldCard key={`hold:${a.id}`} assetId={a.id} status={a.status} hold={a.reviewHold} />
          <AiNoteCard
            review={a.aiReview}
            info={a.aiReviewInfo}
            onRefresh={() => void detail.refetch()}
            refreshing={detail.isRefetching}
            onSelectView={showView}
            // OC-10a part 10: a model from photos has no AI note in this version (`photoModel.aiNote`) and the judge
            // never enrols it, so its own sentence stands in for NOT_A_SCAN and "judge again" is not offered.
            instead={fromPhotos ? t('admin.models.photoModel.aiNote') : null}
            extra={fromPhotos ? null : <RejudgeButton key={a.id} assetId={a.id} status={a.status} onRequested={rejudged} />}
          />
          <RecessCard key={a.id} asset={a} />
        </div>
      </div>
      <ReviewRendersCard identity={assetIdentity(a)} repairReview={a.repairReview} selectedView={view} onSelectView={setView} onRetry={() => void detail.refetch()}
        captureFacts={a.captureFacts} rootScan={a.tier === 'TIER3_VENDOR_SCAN' && !a.repairSourceAssetId} />
      {a.tier === 'TIER3_VENDOR_SCAN' && <EvidencePhotosCard key={`photos:${a.id}`} assetId={a.id} />}
      {fromPhotos &&
        (a.photoModel ? (
          <PhotoModelCard key={`photo-model:${a.id}`} assetId={a.id} value={a.photoModel} />
        ) : (
          // The API sends no block when no record of the run behind this asset is found (`PhotoModelAdminReview.detail`).
          <AdminCard title={t('admin.models.photoModel.title')}>
            <p role="status" data-testid="photo-model-missing" className="text-[13px] text-ink-700">
              {t('admin.models.photoModel.missing')}
            </p>
          </AdminCard>
        ))}
      {a.tier !== 'TIER1_TEAM' && a.tier !== 'TIER2_PARAMETRIC' && <PrecheckHistoryCard productId={a.product.id} />}
      {/* Keyed by version: a note typed for one version never carries over to another (the "repaired version" link). */}
      <DecisionBar key={`decision:${a.id}`} asset={a} />
    </AdminPage>
  );
}

type Refetch = () => Promise<{ data?: AssetDetail; isError?: boolean }>;

/**
 * The signed preview link, held per version (`lib/heldLink.ts`): the first link of an `id + updatedAt` is kept, so a
 * refetch never reloads the model; after a load error the detail is refetched once (the link had expired) and the
 * model retried with the fresh link.
 */
function usePreviewLink(a: AssetDetail, refetch: Refetch) {
  return useHeldLink(assetIdentity(a), a.previewUrl ?? null, {
    refresh: async () => {
      const r = await refetch();
      return r.isError || !r.data ? null : { identity: assetIdentity(r.data), url: r.data.previewUrl ?? null };
    },
  });
}

function Viewer({ asset: a, refetch }: { asset: AssetDetail; refetch: Refetch }) {
  const { t } = useTranslation();
  const [wireframe, setWireframe] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const { link, onLoadError } = usePreviewLink(a, refetch);
  const message = (key: string, alert = false) => (
    <p role={alert ? 'alert' : undefined} className="flex h-full items-center justify-center p-6 text-sm text-ink-500">
      {t(key)}
    </p>
  );
  return (
    <AdminCard
      title={`${a.product.name} · v${a.version}`}
      actions={<StatusChip tone={STATUS_TONE[a.status] ?? 'neutral'}>{t(`admin.models.assetStatus.${a.status}`, { defaultValue: a.status })}</StatusChip>}
    >
      <div className="h-[420px] overflow-hidden rounded-[10px] bg-ink-100">
        {link.state === 'waiting' ? (
          message('common.loading')
        ) : link.state === 'failed' ? (
          message('admin.models.loadFailed', true)
        ) : link.url ? (
          <Suspense fallback={<p className="p-6 text-sm text-ink-500">{t('common.loading')}</p>}>
            <ModelCanvas key={`${link.identity}:${link.attempt}:${resetKey}`} url={link.url} wireframe={wireframe} onError={onLoadError} />
          </Suspense>
        ) : (
          message('admin.models.noGlb')
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2 rounded-full bg-ink-100 px-4 py-2 text-xs font-semibold text-ink-900">
        <span>{t('admin.models.toolbar.orbit')}</span>
        <button type="button" aria-pressed={wireframe} onClick={() => setWireframe((w) => !w)} className={cn('rounded-full px-3 py-1', wireframe ? 'bg-ink-950 text-white' : 'hover:bg-white')}>
          {t('admin.models.toolbar.wireframe')}
        </button>
        <button type="button" onClick={() => setResetKey((k) => k + 1)} className="rounded-full px-3 py-1 hover:bg-white">
          {t('admin.models.toolbar.reset')}
        </button>
      </div>
      <p className="mt-3 text-xs text-ink-500">{t('admin.models.toolbarNote')}</p>
    </AdminCard>
  );
}

function Report({ asset: a }: { asset: AssetDetail }) {
  const { t } = useTranslation();
  const c = a.comparison;
  return (
    <AdminCard title={t('admin.models.report')}>
      <ul className="divide-y divide-ink-200 text-[13px] text-ink-700">
        <li className="pb-3 font-semibold text-ink-950">GLB · {formatMb(a.fileSize)}</li>
        <li className="py-3">
          {t('admin.models.triangleRow', { count: a.triangleCount ?? 0 })}
        </li>
        <li className="py-3">{t('admin.models.tierRow', { tier: t(`admin.models.tier.${a.tier}`) })}</li>
        <li className="py-3">
          {t('admin.models.anchorRow', { anchor: t(`admin.placement.anchors.${a.product.anchorType}`) })}
        </li>
        <li className="py-3">
          {t('admin.models.fixtureRow', { fixture: t(`admin.placement.fixtures.${a.product.fixtureType}`) })}
        </li>
        {a.modelRequest && <li className="py-3">{t('admin.models.requestRow', { status: t(`admin.models.requestStatus.${a.modelRequest.status}`) })}</li>}
      </ul>
      <h3 className="mb-3 mt-6 text-sm font-semibold text-ink-950">{t('admin.models.sizeCheck')}</h3>
      {c ? (
        <div className="rounded-[14px] bg-copper-100 p-4 text-[13px]">
          <p className="text-ink-700">
            {t('admin.models.declared', { w: formatSize(c.declared.width), d: formatSize(c.declared.depth), h: formatSize(c.declared.height) })}
          </p>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-copper-600">
              {t('admin.models.measured', { w: formatSize(c.model.width), d: formatSize(c.model.depth), h: formatSize(c.model.height), pct: c.deviationPercent.toLocaleString('tr-TR') })}
            </p>
            <span className={cn('text-xs font-semibold', c.withinTolerance ? 'text-[#1a8552]' : 'text-danger-600')}>
              {t(c.withinTolerance ? 'admin.models.withinTolerance' : 'admin.models.outOfTolerance')}
            </span>
          </div>
          {c.rotated && <p className="mt-1 text-xs text-ink-500">{t('admin.models.rotated')}</p>}
        </div>
      ) : (
        <p className="text-sm text-ink-500">{t('admin.models.noBounds')}</p>
      )}
      <h3 className="mb-2 mt-6 text-sm font-semibold text-ink-950">{t('admin.models.versions')}</h3>
      <ul className="space-y-1 text-xs text-ink-700">
        {a.versions.map((v) => (
          <li key={v.id} className={cn(v.id === a.id && 'font-semibold text-ink-950')}>
            v{v.version} · {t(`admin.models.assetStatus.${v.status}`, { defaultValue: v.status })} · {formatDate(v.createdAt)}
            {v.isCurrent && ` · ${t('admin.models.current')}`}
            {v.rejectionReason && ` · ${assetReasonText(t, v.rejectionReason)}`}
          </li>
        ))}
      </ul>
    </AdminCard>
  );
}

/** CV2-09a1: audited recess depth/shape edit for a version under review or already validated. */
function RecessCard({ asset: a }: { asset: AssetDetail }) {
  const { t } = useTranslation();
  const save = useSetAssetRecess();
  if (a.status !== 'ADMIN_REVIEW' && a.status !== 'VALIDATED') return null;
  return (
    <AdminCard>
      <AdminWrite>
        <AssetRecessControls
          asset={{ id: a.id, updatedAt: a.updatedAt, recessDepth: a.recessDepth, recessShape: a.recessShape, boundsHeight: a.boundsHeight }}
          editable
          pending={save.isPending}
          error={save.isError ? toErrorText(t, save.error) : null}
          saved={save.isSuccess}
          onSave={(body) => save.mutate({ id: a.id, ...body })}
        />
      </AdminWrite>
    </AdminCard>
  );
}

function DecisionBar({ asset: a }: { asset: AssetDetail }) {
  const { t } = useTranslation();
  const decide = useAssetDecision();
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  if (a.status !== 'ADMIN_REVIEW') {
    return (
      <AdminCard>
        <p className="text-sm text-ink-700">{t('admin.models.decided', { status: t(`admin.models.assetStatus.${a.status}`, { defaultValue: a.status }) })}</p>
      </AdminCard>
    );
  }
  return (
    <AdminCard>
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-[280px] flex-1 space-y-[7px]">
          <label htmlFor="a20-note" className="block text-xs font-semibold text-ink-700">
            {t('admin.decision.reasonLabel')}
          </label>
          <input id="a20-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={t('admin.models.notePlaceholder')} className="h-[42px] w-full rounded-[9px] border border-ink-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-copper-500/40" />
        </div>
        <div className="flex flex-wrap gap-2.5">
          <AdminWrite>
            <Button variant="primary" className={adminButton.primary} aria-describedby={AI_NOTE_DISCLAIMER_ID} loading={decide.isPending && decide.variables?.action === 'approve'} onClick={() => decide.mutate({ id: a.id, action: 'approve', expectedUpdatedAt: a.updatedAt })}>
              {t('admin.models.approve')}
            </Button>
          </AdminWrite>
          <AdminWrite>
            <Button variant="secondary" className={adminButton.secondary} aria-describedby={AI_NOTE_DISCLAIMER_ID} onClick={() => setRejecting(true)}>
              {t('admin.models.rejectVersion')}
            </Button>
          </AdminWrite>
        </div>
      </div>
      <p className="mt-3 text-xs text-ink-500">{t(a.modelRequest ? 'admin.models.approveDelivers' : 'admin.models.rejectHint')}</p>
      {decide.isError && !rejecting && (
        <p role="alert" className="mt-2 text-sm text-danger-600">
          {toErrorText(t, decide.error)}
        </p>
      )}
      {rejecting && (
        <DecisionModal
          title={t('admin.models.rejectVersionTitle', { name: a.product.name, version: a.version })}
          description={t('admin.models.rejectHint')}
          confirmLabel={t('admin.models.rejectVersion')}
          reasons={CONTENT_REASONS}
          noteLabel={t('admin.vendors.modal.noteLabel')}
          initial={{ note }}
          pending={decide.isPending}
          error={decide.error}
          onClose={() => setRejecting(false)}
          onConfirm={(d) => decide.mutate({ id: a.id, action: 'reject', reason: d.note, reasonCode: d.reasonCode }, { onSuccess: () => setRejecting(false) })}
        />
      )}
    </AdminCard>
  );
}
