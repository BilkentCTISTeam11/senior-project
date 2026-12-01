import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { SurfaceLink } from '../../surface/crossSurface';
import { currentSurface } from '../../surface/surface';

/** Screen 33 — Vendor application submitted [FR-ADM-01]: pending-review confirmation, not end-user onboarding. */
export function VendorSubmittedPage() {
  const { t } = useTranslation();
  const partner = currentSurface() === 'partner';
  return (
    <div>
      <div className="flex size-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
        <Check className="size-6" aria-hidden />
      </div>
      <h1 className="mt-5 text-xl font-semibold tracking-tight">
        {t('register.vendor.submittedTitle')}
      </h1>
      <p className="mt-2 text-sm text-ink-500">{partner ? t('partner.apply.submittedBody') : t('register.vendor.submittedBody')}</p>
      <Link
        to="/vendor"
        className="mt-6 flex h-12 w-full items-center justify-center rounded-xl bg-emerald-500 text-[15px] font-semibold text-white hover:bg-emerald-600"
      >
        {t('register.vendor.goToPortal')}
      </Link>
      {/* The storefront: on the partner host it is on the consumer host (P5). */}
      <SurfaceLink
        surface="consumer"
        to="/"
        className="mt-4 inline-block text-sm text-ink-700 underline-offset-2 hover:underline"
      >
        {t('gate.keepBrowsing')}
      </SurfaceLink>
    </div>
  );
}
