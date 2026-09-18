import { MailCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

/** Screen 26c — Vendor application submitted [FR-ADM-01]: pending-review confirmation, not end-user onboarding. */
export function VendorSubmittedPage() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center py-12 text-center">
      <div className="flex size-20 items-center justify-center rounded-full bg-ink-100 text-ink-700">
        <MailCheck className="size-9" aria-hidden />
      </div>
      <h1 className="mt-6 text-2xl font-semibold tracking-tight">{t('register.vendor.submittedTitle')}</h1>
      <p className="mt-3 text-ink-700">{t('register.vendor.submittedBody')}</p>
      <Link
        to="/vendor"
        className="mt-8 flex h-12 w-full items-center justify-center rounded-xl bg-ink-950 text-[15px] font-semibold text-ink-50"
      >
        {t('nav.vendorPortal')}
      </Link>
      <Link to="/" className="mt-3 text-sm text-ink-700 underline-offset-2 hover:underline">
        {t('gate.keepBrowsing')}
      </Link>
    </div>
  );
}
