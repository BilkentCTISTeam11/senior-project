import { Store } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { planName } from '../../lib/localNames';
import { Link, useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { DataRow } from '../../components/ui/DataRow';
import { NoticeBanner, type NoticeTone } from '../../components/ui/NoticeBanner';
import { StatCard } from '../../components/ui/StatCard';
import { type AccountStatus } from '../../components/ui/StatusBadge';
import { useUnreadCount } from '../../messaging/messaging.api';
import { leave } from '../../surface/crossSurface';
import { surfaceUrl } from '../../surface/surface';
import { useVendorAccess } from '../../vendor/access';
import { isApplicationPlan } from '../../vendor/account.api';
import { VendorDocumentsCard } from '../../vendor/components/VendorDocumentsCard';

const bannerTone: Record<AccountStatus, NoticeTone> = {
  APPROVED: 'success',
  PENDING: 'warning',
  REJECTED: 'danger',
  SUSPENDED: 'danger',
};

/**
 * V01 Genel Bakış · Onaylı [FR-VND-04] and V02 Hesap Durumları [FR-VND-01]: account-status banner,
 * three stat cards, "Sonraki adımlar" for accounts that are not approved, the verification documents while
 * the application is pending, and the store locations.
 */
export function VendorHomePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { vendor: v, status } = useVendorAccess();
  const unread = useUnreadCount();
  // P7 (D3): an applicant holds no plan offer; the cards say so instead of a plan name and "0 / 0".
  const application = isApplicationPlan(v.entitlements.plan);
  // S4-01: the panel demo store shows no plan card (no plan name, no link to the plan page).
  const planHidden = v.entitlements.planHidden === true;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold leading-[34px] tracking-tight text-ink-950">
          {v.companyName}
        </h1>
        <p className="text-[13px] text-ink-500">
          /{v.slug} · {t('vendorPortal.home.subtitle')}
        </p>
      </div>

      <NoticeBanner tone={bannerTone[status]}>
        {application && status === 'APPROVED'
          ? t('vendorPlan.application.bannerApproved')
          : t(`vendorPortal.banner.${status}`)}
        {v.decisionReason && (
          <span className="mt-0.5 block font-normal">
            {t('vendor.reason')}: {v.decisionReason}
          </span>
        )}
      </NoticeBanner>

      <div className={cn('grid grid-cols-1 gap-4', planHidden ? 'md:grid-cols-2' : 'md:grid-cols-3')}>
        <StatCard
          label={t('vendorPortal.home.activeListings')}
          value={
            application
              ? t('vendorPlan.application.listingsClosed')
              : `${v.entitlements.activeListings.used} / ${v.entitlements.activeListings.limit ?? '∞'}`
          }
        />
        <StatCard
          label={t('vendorPortal.home.newInquiries')}
          value={unread.data?.unread ?? v._count.inquiries}
        />
        {!planHidden && (
          <Link to="/vendor/plan" aria-label={t('vendorPlan.title')} className="block hover:opacity-90">
            <StatCard
              label={t('vendorPortal.home.plan')}
              value={application ? t('vendorPlan.application.card') : planName(t, v.entitlements.plan)}
              className="h-full"
            />
          </Link>
        )}
      </div>

      {status !== 'APPROVED' && (
        <section className="space-y-3 rounded-[var(--radius-card)] border border-ink-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-ink-950">
            {t('vendorPortal.nextSteps.title')}
          </h2>
          <p className="text-sm text-ink-700">{t(`vendorPortal.nextSteps.${status}`)}</p>
          <div className="flex flex-wrap gap-3">
            <Button variant="secondary" size="sm" onClick={() => navigate('/vendor/store')}>
              {t('vendorPortal.nextSteps.checkProfile')}
            </Button>
            {(status === 'REJECTED' || status === 'SUSPENDED') && (
              <Button size="sm" onClick={() => navigate('/vendor/appeal')}>
                {t('vendorPortal.banner.appeal')}
              </Button>
            )}
            <Button size="sm" onClick={() => leave(surfaceUrl('consumer', '/support'), navigate)}>
              {t('vendorPortal.nextSteps.getSupport')}
            </Button>
          </div>
        </section>
      )}

      {/* Verification documents for the team (A27); owners only, the API refuses members. */}
      {status === 'PENDING' && v.memberRole === 'OWNER' && <VendorDocumentsCard />}

      <section
        className="space-y-3 rounded-[var(--radius-card)] border border-ink-200 bg-white p-5"
        aria-labelledby="vendor-locations"
      >
        <h2 id="vendor-locations" className="text-lg font-semibold text-ink-950">
          {t('vendor.locations')}
        </h2>
        {v.locations.length === 0 ? (
          <p className="text-sm text-ink-500">{t('vendorPortal.home.noLocations')}</p>
        ) : (
          <div>
            {v.locations.map((l) => (
              <DataRow
                key={l.id}
                thumbnail={<Store className="size-5" aria-hidden />}
                title={l.name}
                meta={`${l.address} · ${l.district ? `${l.district}, ` : ''}${l.city}`}
                trailing={
                  l.latitude === null
                    ? t('vendorPortal.home.locationMissing')
                    : t('vendorPortal.home.locationActive')
                }
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
