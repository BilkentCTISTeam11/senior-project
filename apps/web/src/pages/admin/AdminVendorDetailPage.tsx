import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { planName } from '../../lib/localNames';
import { Link, useParams } from 'react-router';
import { AdminCard, Fact } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { ErrorState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { VendorDecisionModal } from '../../admin/components/VendorDecision';
import { InternalNotes, VendorChecklist } from '../../admin/components/VendorReviewParts';
import { formatDate, formatMinutes, initialsOf, timeAgo } from '../../admin/format';
import { adminButton, adminLinkButton } from '../../admin/styles';
import {
  type AccountHealth,
  type AdminLocation,
  type AdminVendorDetail,
  type AdminVendorOverview,
  useVendorDetail,
  useVendorOverview,
  VENDOR_ACTIONS,
  type VendorAction,
} from '../../admin/vendors.api';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { LocationMap } from '../../vendor/components/LocationMap';
import { AdminWrite } from '../../admin/components/AdminWrite';
import { PlanAssignment } from '../../admin/components/PlanAssignment';
import { VendorCredits } from '../../admin/components/VendorCredits';
import { VendorTwoStep } from '../../admin/components/VendorTwoStep';

const HEALTH_TONE: Record<AccountHealth, ChipTone> = { GOOD: 'success', ATTENTION: 'warning', RISK: 'danger' };

/** A02 (pending application) or A25 (vendor account) — the same record, the screen the status calls for. */
export function AdminVendorDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const detail = useVendorDetail(id);
  const pending = detail.data?.status === 'PENDING';
  const overview = useVendorOverview(id, detail.isSuccess && !pending);

  if (detail.isPending) {
    return (
      <AdminPage title={t('admin.vendorReview.loadingTitle')}>
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      </AdminPage>
    );
  }
  if (detail.isError) {
    return (
      <AdminPage title={t('admin.vendorReview.loadingTitle')}>
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </AdminPage>
    );
  }
  return pending ? <ApplicationView vendor={detail.data} /> : <AccountView vendor={detail.data} overview={overview} />;
}

function DecisionButtons({ vendor, actions }: { vendor: AdminVendorDetail; actions: VendorAction[] }) {
  const { t } = useTranslation();
  const [action, setAction] = useState<VendorAction | null>(null);
  return (
    <>
      {actions.map((a) => {
        const primary = a === 'approve' || a === 'reinstate';
        const danger = a === 'reject' || a === 'suspend';
        return (
          <AdminWrite key={a}>
            <Button
              variant={primary ? 'primary' : danger ? 'danger' : 'secondary'}
              className={primary ? adminButton.primary : danger ? adminButton.danger : adminButton.secondary}
              onClick={() => setAction(a)}
            >
              {t(`admin.vendors.actions.${a}`)}
            </Button>
          </AdminWrite>
        );
      })}
      {action && <VendorDecisionModal vendor={vendor} action={action} onClose={() => setAction(null)} />}
    </>
  );
}

/** A02 Vendor Başvurusu Detay [FR-ADM-01]. */
function ApplicationView({ vendor }: { vendor: AdminVendorDetail }) {
  const { t, i18n } = useTranslation();
  const city = vendor.locations[0]?.city;
  const docs = vendor.documents.length;
  return (
    <AdminPage
      title={t('admin.vendorReview.application.title', { name: vendor.companyName })}
      description={t('admin.vendorReview.application.subtitle')}
      actions={
        <>
          <Link to={`/admin/vendors/${vendor.id}/review`} className={adminLinkButton}>
            {t('admin.vendorReview.application.openReview')}
          </Link>
          <DecisionButtons vendor={vendor} actions={VENDOR_ACTIONS.PENDING} />
        </>
      }
    >
      <p className="rounded-[10px] bg-[#fcf0cc] px-4 py-3.5 text-[13px] font-semibold text-[#b86e14]" role="status">
        {t('admin.vendorReview.application.submitted', { ago: timeAgo(vendor.createdAt, i18n.language) })}{' '}
        {vendor.documentsRequestedAt
          ? t('admin.vendorReview.application.documentsRequested', { date: formatDate(vendor.documentsRequestedAt) })
          : docs === 0
            ? t('admin.vendorReview.application.noDocuments')
            : t('admin.vendorReview.application.documentsWaiting', { count: docs })}
      </p>

      <div className="grid gap-6 lg:grid-cols-2">
        <AdminCard title={t('admin.vendorReview.business.title')} subtitle={t('admin.vendorReview.business.subtitle')}>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
            <Fact label={t('admin.vendorReview.business.store')} value={vendor.companyName} />
            <Fact label={t('admin.vendorReview.business.taxId')} value={vendor.taxId} />
            <Fact label={t('admin.vendorReview.business.contact')} value={vendor.user.name} />
            <Fact label={t('admin.vendorReview.business.city')} value={city} />
            <Fact
              label={t('admin.vendorReview.business.email')}
              value={`${vendor.user.email}${vendor.user.emailVerified ? ` · ${t('admin.vendorReview.business.verified')}` : ''}`}
            />
            <Fact label={t('admin.vendorReview.business.website')} value={vendor.websiteUrl} />
            {/* Shown here because the team calls the applicant to verify; not exported, not listed. */}
            <Fact label={t('admin.vendorReview.business.phone')} value={vendor.contactPhone} />
            <Fact label={t('admin.vendorReview.business.plan')} value={planName(t, vendor.plan)} />
          </dl>
          <div className="mt-5 border-t border-ink-200 pt-4">
            <Fact label={t('admin.vendorReview.business.note')} value={vendor.description} />
          </div>
        </AdminCard>

        {vendor.planAssignmentAllowed && <PlanAssignment key={vendor.id} id={vendor.id} audience="VENDOR" current={vendor.plan} />}
        <AdminCard title={t('admin.vendorReview.checklist.title')} subtitle={t('admin.vendorReview.checklist.subtitle')}>
          <VendorChecklist vendorId={vendor.id} checklist={vendor.reviewChecklist} />
          <div className="mt-5">
            <InternalNotes vendorId={vendor.id} notes={vendor.notes} />
          </div>
        </AdminCard>
        <VendorTwoStep key={`two-step-${vendor.id}`} vendor={vendor} />
      </div>
    </AdminPage>
  );
}

function QuotaBar({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const { t } = useTranslation();
  const ratio = limit ? Math.min(1, used / limit) : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex justify-between text-[13px]">
        <span className="text-ink-700">{label}</span>
        <span className="font-semibold text-ink-950">
          {limit === null ? `${used} / ∞` : limit === 0 ? t('admin.vendorReview.account.quotaOff') : `${used} / ${limit}`}
        </span>
      </div>
      <div
        className="h-1.5 rounded-full bg-ink-100"
        role="progressbar"
        aria-label={label}
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={limit ?? undefined}
      >
        <div className={cn('h-full rounded-full', ratio >= 0.8 ? 'bg-danger-600' : 'bg-copper-500')} style={{ width: `${ratio * 100}%` }} />
      </div>
    </div>
  );
}

const asMapLocations = (locations: AdminLocation[]) =>
  locations.map((l) => ({ ...l, openingHours: null, appointmentOnly: false }));

/** A25 Vendor Detayı ve Hesap Sağlığı [FR-ADM-01, FR-ADM-04]. */
function AccountView({
  vendor,
  overview,
}: {
  vendor: AdminVendorDetail;
  overview: ReturnType<typeof useVendorOverview>;
}) {
  const { t, i18n } = useTranslation();
  const o: AdminVendorOverview | undefined = overview.data;
  return (
    <AdminPage
      title={t('admin.vendorReview.account.title')}
      description={t('admin.vendorReview.account.subtitle')}
      actions={
        <>
          <Link to={`/admin/vendors/${vendor.id}/review`} className={adminLinkButton}>
            {t('admin.vendorReview.account.application')}
          </Link>
          <DecisionButtons vendor={vendor} actions={vendor.isPlatform ? [] : VENDOR_ACTIONS[vendor.status]} />
        </>
      }
    >
      <AdminCard>
        <div className="flex flex-wrap items-center gap-5">
          <span className="flex size-20 shrink-0 items-center justify-center rounded-full bg-copper-100 text-2xl font-semibold text-copper-600">
            {initialsOf(vendor.companyName)}
          </span>
          {/* A basis keeps the name readable on phones; the health chip wraps below instead of squeezing it. */}
          <div className="min-w-0 flex-1 basis-[12rem] space-y-1">
            <h2 className="text-2xl font-semibold text-ink-950">{vendor.companyName}</h2>
            <p className="text-[13px] text-ink-500">
              {t(`admin.vendorReview.account.status.${vendor.status}`)} · {t('admin.vendorReview.account.plan', { name: planName(t, vendor.plan) })}
              {o && ` · ${t('admin.vendorReview.account.lastActivity', { ago: timeAgo(o.lastActivityAt, i18n.language) })}`}
            </p>
            {vendor.decisionReason && vendor.status !== 'APPROVED' && (
              <p className="text-[13px] text-danger-600">
                {t('admin.vendorReview.account.reason')}: {vendor.decisionReason}
              </p>
            )}
          </div>
          {o && (
            <StatusChip tone={HEALTH_TONE[o.health]} className="px-4">
              <span title={o.healthReasons.map((r) => t(`admin.vendorReview.health.reasons.${r}`)).join(' · ')}>
                {t('admin.vendorReview.health.label', { value: t(`admin.vendorReview.health.${o.health}`) })}
              </span>
            </StatusChip>
          )}
        </div>
      </AdminCard>

      {vendor.planAssignmentAllowed && <PlanAssignment key={vendor.id} id={vendor.id} audience="VENDOR" current={vendor.plan} />}
      <VendorCredits key={`credits-${vendor.id}`} vendor={vendor} />
      <VendorTwoStep key={`two-step-${vendor.id}`} vendor={vendor} />

      {overview.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : overview.isError || !o ? (
        <AdminCard>
          <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
        </AdminCard>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_1fr_1fr]">
          <AdminCard title={t('admin.vendorReview.account.general')} className="lg:row-span-2">
            <ul className="divide-y divide-ink-200 text-[13px] text-ink-700">
              <li className="pb-3 font-semibold text-ink-950">
                {t('admin.vendorReview.account.activeProducts', { count: o.stats.activeProducts })}
              </li>
              <li className="py-3">
                {t('admin.vendorReview.account.averageReply')} ·{' '}
                {o.stats.averageReplyMinutes === null ? '—' : formatMinutes(o.stats.averageReplyMinutes, i18n.language)}
              </li>
              <li className="py-3">
                {t('admin.vendorReview.account.rating')} ·{' '}
                {o.stats.ratingCount > 0 ? `${o.stats.averageRating.toLocaleString('tr-TR')} (${o.stats.ratingCount})` : '—'}
              </li>
              <li className="py-3">{t('admin.vendorReview.account.openInquiries', { count: o.stats.openInquiries })}</li>
            </ul>
            <h3 className="mb-3 mt-6 text-sm font-semibold text-ink-950">{t('admin.vendorReview.account.locations')}</h3>
            {o.locations.length === 0 ? (
              <p className="text-[13px] text-ink-500">{t('admin.vendorReview.account.noLocations')}</p>
            ) : (
              <>
                <div className="h-[220px] overflow-hidden rounded-[10px] bg-ink-100">
                  <LocationMap locations={asMapLocations(o.locations)} selectedId={null} />
                </div>
                <ul className="mt-3 space-y-1 text-[13px] text-ink-700">
                  {o.locations.map((l) => (
                    <li key={l.id}>
                      {l.name} · {l.district ? `${l.district}, ` : ''}
                      {l.city}
                      {l.verifiedAt && <span className="text-[#1a8552]"> · {t('admin.vendorReview.location.verified')}</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </AdminCard>

          <AdminCard title={t('admin.vendorReview.account.quotas')}>
            <div className="space-y-4">
              {o.quotas.map((q) => (
                <QuotaBar key={q.key} label={t(`admin.vendorReview.quota.${q.key}`)} used={q.used} limit={q.limit} />
              ))}
            </div>
            <p className="mt-4 text-xs text-ink-500">{t('admin.vendorReview.account.aiNote')}</p>
          </AdminCard>

          <AdminCard
            title={t('admin.vendorReview.account.violations')}
            subtitle={t('admin.vendorReview.account.violationWindow', { days: o.violations.windowDays })}
          >
            <ul className="divide-y divide-ink-200 text-[13px] text-ink-700">
              <li className="pb-3">{t('admin.vendorReview.violation.rejectedAssets', { count: o.violations.rejectedAssets })}</li>
              <li className="py-3">{t('admin.vendorReview.violation.rejectedReplies', { count: o.violations.rejectedReplies })}</li>
              <li className="py-3">{t('admin.vendorReview.violation.takenDownProducts', { count: o.violations.takenDownProducts })}</li>
              <li className="py-3">{t('admin.vendorReview.violation.messageViolations', { count: o.violations.messageViolations })}</li>
              <li className="pt-3">{t('admin.vendorReview.violation.decidedAppeals', { count: o.violations.decidedAppeals })}</li>
            </ul>
          </AdminCard>

          <AdminCard title={t('admin.vendorReview.account.activity')} className="lg:col-span-2">
            {o.activity.length === 0 ? (
              <p className="text-[13px] text-ink-500">{t('admin.vendorReview.account.noActivity')}</p>
            ) : (
              <ul className="divide-y divide-ink-200 text-[13px] text-ink-700">
                {o.activity.map((a, i) => (
                  <li key={`${a.kind}-${a.at}-${i}`} className={cn('py-3', i === 0 && 'pt-0 font-semibold text-ink-950')}>
                    {formatDate(a.at)} ·{' '}
                    {t(`admin.vendorReview.activity.${a.kind.replace('.', '_')}`, {
                      label: a.label ?? '',
                      defaultValue: a.kind,
                    })}
                  </li>
                ))}
              </ul>
            )}
          </AdminCard>
        </div>
      )}
    </AdminPage>
  );
}
