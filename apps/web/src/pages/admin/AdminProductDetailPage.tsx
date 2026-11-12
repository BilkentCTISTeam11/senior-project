import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCategoryName } from '../../catalog/categories.api';
import { Link, useNavigate, useParams } from 'react-router';
import { CONTENT_REASONS } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { CurtainTypePanel } from '../../admin/components/CurtainTypePanel';
import { FamilyPanel } from '../../admin/components/FamilyPanel';
import { ErrorState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDate } from '../../admin/format';
import { productsNav } from '../../admin/nav';
import {
  checkLabelKey,
  checksFor,
  fetchNextProduct,
  formatSize,
  type ProductAction,
  type ProductCheck,
  type ProductDetail,
  useProductDecision,
  useProductDetail,
} from '../../admin/products.api';
import { adminButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { AdminWrite } from '../../admin/components/AdminWrite';

const RISK_TONE: Record<string, ChipTone> = { LOW: 'success', MEDIUM: 'warning', HIGH: 'danger' };

/** A11 Ürün Moderasyonu Detay [FR-AST-08]: the listing as customers see it, its checks and the decision. */
export function AdminProductDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const detail = useProductDetail(id);
  const next = useMutation({
    mutationFn: () => fetchNextProduct(id),
    onSuccess: (res) => res.id && navigate(`/admin/products/${res.id}`),
  });
  const nav = <SubNav items={productsNav} label={t('admin.nav.products')} />;
  const nextButton = (
    <Button variant="primary" className={adminButton.primary} loading={next.isPending} onClick={() => next.mutate()}>
      {t('admin.products.detail.next')}
    </Button>
  );

  if (detail.isPending || detail.isError) {
    return (
      <AdminPage title={t('admin.products.detail.loading')} subNav={nav} actions={nextButton}>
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
  const p = detail.data;
  return (
    <AdminPage
      title={t('admin.products.detail.title', { name: p.name })}
      description={t('admin.products.detail.subtitle', { vendor: p.vendor.companyName })}
      subNav={nav}
      actions={
        <>
          {nextButton}
        </>
      }
    >
      {next.isSuccess && next.data.id === null && (
        <p className="text-sm text-ink-500" role="status">
          {t('admin.products.detail.queueEmpty')}
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
        <div className="space-y-6">
          <Preview product={p} />
          {p.family && <FamilyPanel currentId={p.id} family={p.family} />}
          {p.category.slug === 'perde' && (p.kind ?? 'OBJECT') === 'OBJECT' && <CurtainTypePanel key={`${p.id}-${p.curtain?.curtainType ?? ''}`} product={p} />}
          <Checklist product={p} />
        </div>
        <div className="space-y-6">
          <AdminCard
            title={t('admin.products.detail.vendor')}
            actions={
              <Link to={`/admin/vendors/${p.vendor.id}`} className="text-xs font-semibold text-copper-600 hover:underline">
                {t('admin.products.detail.openProfile')}
              </Link>
            }
          >
            <dl className="divide-y divide-ink-200 text-[13px]">
              {[
                [t('admin.products.detail.store'), p.vendor.companyName],
                [t('admin.products.detail.activeProducts'), p.vendorSummary.activeProducts],
                [t('admin.products.detail.previousTakedowns'), p.vendorSummary.previousTakedowns],
                [t('admin.products.detail.rejectedAssets'), p.vendorSummary.rejectedAssets],
              ].map(([label, value]) => (
                <div key={String(label)} className="flex justify-between gap-3 py-3">
                  <dt className="font-semibold text-ink-950">{label}</dt>
                  <dd className="text-ink-700">{value}</dd>
                </div>
              ))}
            </dl>
          </AdminCard>
          <Decision product={p} />
        </div>
      </div>
    </AdminPage>
  );
}

function Preview({ product: p }: { product: ProductDetail }) {
  const { t } = useTranslation();
  const categoryName = useCategoryName();
  const image = p.images[0];
  const surface = (p.kind ?? p.checks?.productKind) === 'SURFACE';
  return (
    <AdminCard
      title={t('admin.products.detail.previewTitle')}
      actions={
        <Link to={`/admin/vendors/${p.vendor.id}`} className="text-xs font-semibold text-copper-600 hover:underline">
          {t('admin.products.detail.vendorPage')}
        </Link>
      }
    >
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-[10px] bg-ink-100 text-sm text-ink-500">
          {image ? <img src={image.url} alt={p.name} className="size-full object-cover" /> : t('admin.products.detail.noImage')}
        </div>
        <div className="space-y-2">
          <h3 className="text-xl font-semibold text-ink-950">{p.name}</h3>
          <p className="text-[13px] text-ink-500">
            {p.vendor.companyName} · {categoryName(p.category)}
          </p>
          <p className="whitespace-pre-wrap text-sm text-ink-950">{p.description || t('admin.products.detail.noDescription')}</p>
          <div className="flex flex-wrap gap-2">
            {p.takenDownAt && <StatusChip tone="danger">{t('admin.products.detail.takenDown')}</StatusChip>}
            {p.checks && <StatusChip tone={RISK_TONE[p.checks.risk] ?? 'neutral'}>{t(`admin.products.risk.${p.checks.risk}`)}</StatusChip>}
            {surface ? (
              <StatusChip tone="neutral">{t('admin.products.detail.surfaceKind')}</StatusChip>
            ) : (
              <StatusChip tone={p.model?.status === 'VALIDATED' ? 'success' : 'neutral'}>
                {p.model ? t('admin.products.detail.model', { version: p.model.version }) : t('admin.products.detail.noModel')}
              </StatusChip>
            )}
          </div>
          <p className="text-xs text-ink-500">
            {p.sku && `${t('admin.products.detail.sku')} · ${p.sku} · `}
            {surface
              ? surfaceSummary(t, p)
              : t('admin.products.detail.size', { w: formatSize(p.width), d: formatSize(p.depth), h: formatSize(p.height) })}
            {!surface && p.materials.length > 0 && ` · ${p.materials.join(', ')}`}
          </p>
          {p.takenDownAt && (
            <p className="text-[13px] text-danger-600">
              {t('admin.products.detail.takedownReason', { date: formatDate(p.takenDownAt), reason: p.takedownReason })}
            </p>
          )}
        </div>
      </div>
    </AdminCard>
  );
}

/** A finish is described by what it covers, its price unit and its repeat tile, never by the placeholder size. */
function surfaceSummary(t: (key: string, options?: Record<string, unknown>) => string, p: ProductDetail): string {
  const spec = p.surface;
  if (!spec) return `${p.price} ${p.currency}`;
  const base = t('admin.products.detail.surfaceSummary', {
    targets: spec.targets.map((target) => t(`admin.placement.anchors.${target}`)).join(', '),
    unit: spec.priceUnit === 'M2' ? 'm²' : t('surfaceProducts.litre'),
    price: p.price,
    w: formatSize(spec.repeatWidth),
    h: formatSize(spec.repeatHeight),
  });
  // CV2-18: read-only waste override and pack size (only when the vendor set them).
  const extra = [
    spec.wastePct != null
      ? t('admin.products.detail.surfaceWaste', { pct: new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 }).format(spec.wastePct) })
      : null,
    spec.packM2 != null
      ? t('admin.products.detail.surfacePack', { m2: new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 }).format(spec.packM2) })
      : null,
  ].filter(Boolean);
  return extra.length ? `${base} · ${extra.join(' · ')}` : base;
}

function Checklist({ product: p }: { product: ProductDetail }) {
  const { t } = useTranslation();
  const categoryName = useCategoryName();
  const kind = p.kind ?? p.checks?.productKind;
  const checks = checksFor(kind);
  const failed = new Set<ProductCheck>(p.checks?.failed ?? []);
  const passed = checks.length - failed.size;
  const value: Record<ProductCheck, string> = {
    images: t('admin.products.detail.values.images', { count: p.images.length }),
    description: t('admin.products.detail.values.description', { count: p.description.length }),
    dimensions:
      kind === 'SURFACE'
        ? surfaceSummary(t, p)
        : t('admin.products.detail.size', { w: formatSize(p.width), d: formatSize(p.depth), h: formatSize(p.height) }),
    materials: p.materials.length ? p.materials.join(', ') : '—',
    category: categoryName(p.category),
    placement: p.category.placementRule
      ? t('admin.products.detail.values.placement', { anchor: t(`admin.placement.anchors.${p.anchorType}`) })
      : t('admin.products.detail.values.noRule'),
  };
  return (
    <AdminCard
      title={t('admin.products.detail.checklist')}
      actions={<span className="text-xs font-semibold text-copper-600">{t('admin.products.detail.passed', { passed, total: checks.length })}</span>}
    >
      <ul className="divide-y divide-ink-200 text-[13px]">
        {checks.map((check) => (
          <li key={check} className="grid grid-cols-[1.2fr_1.2fr_auto] items-center gap-3 py-3">
            <span className="font-semibold text-ink-950">{t(checkLabelKey(check, kind))}</span>
            <span className="truncate text-ink-700" title={value[check]}>
              {value[check]}
            </span>
            <StatusChip tone={failed.has(check) ? 'danger' : 'info'}>
              {failed.has(check) ? t('admin.products.detail.missing') : t('admin.products.detail.ok')}
            </StatusChip>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-ink-500">{t(kind === 'SURFACE' ? 'admin.products.detail.surfaceChecksNote' : 'admin.products.detail.checksNote')}</p>
    </AdminCard>
  );
}

function Decision({ product: p }: { product: ProductDetail }) {
  const { t } = useTranslation();
  const decide = useProductDecision();
  const [modal, setModal] = useState<Exclude<ProductAction, 'reviewed'> | null>(null);
  return (
    <AdminCard title={t('admin.products.detail.decision')} subtitle={t('admin.decision.logged')}>
      <div className="space-y-3">
        {p.takenDownAt ? (
          <p className="text-sm text-ink-700">{t('admin.products.detail.isTakenDown')}</p>
        ) : !p.inQueue ? (
          <p className="text-sm text-ink-700">{t('admin.products.detail.notInQueue')}</p>
        ) : null}
        {decide.isError && (
          <p role="alert" className="text-sm text-danger-600">
            {t('admin.decision.failed')}
          </p>
        )}
        <div className="flex flex-wrap gap-2.5">
          {p.takenDownAt ? (
            <AdminWrite>
              <Button variant="primary" className={adminButton.primary} onClick={() => setModal('restore')}>
                {t('admin.products.detail.actions.restore')}
              </Button>
            </AdminWrite>
          ) : (
            <>
              {p.inQueue && (
                <>
                  <AdminWrite>
                    <Button variant="secondary" className={adminButton.secondary} onClick={() => setModal('request-changes')}>
                      {t('admin.products.detail.actions.request-changes')}
                    </Button>
                  </AdminWrite>
                  <AdminWrite>
                    <Button variant="primary" className={adminButton.primary} loading={decide.isPending} onClick={() => decide.mutate({ id: p.id, action: 'reviewed' })}>
                      {t('admin.products.detail.actions.reviewed')}
                    </Button>
                  </AdminWrite>
                </>
              )}
              <AdminWrite>
                <Button variant="danger" className={adminButton.danger} onClick={() => setModal('take-down')}>
                  {t('admin.products.detail.actions.take-down')}
                </Button>
              </AdminWrite>
            </>
          )}
        </div>
      </div>
      {modal && (
        <DecisionModal
          title={t(`admin.products.detail.actions.${modal}`)}
          description={t(`admin.products.detail.confirm.${modal}`, { name: p.name })}
          warning={modal === 'take-down' ? t('admin.products.detail.confirm.takeDownWarning') : undefined}
          confirmLabel={t(`admin.products.detail.actions.${modal}`)}
          tone={modal === 'take-down' ? 'danger' : 'primary'}
          reasons={CONTENT_REASONS}
          optional={false}
          noteLabel={t('admin.vendors.modal.noteLabel')}
          pending={decide.isPending}
          error={decide.error}
          onClose={() => setModal(null)}
          onConfirm={(d) => decide.mutate({ id: p.id, action: modal, reasonCode: d.reasonCode, note: d.note }, { onSuccess: () => setModal(null) })}
        />
      )}
    </AdminCard>
  );
}
