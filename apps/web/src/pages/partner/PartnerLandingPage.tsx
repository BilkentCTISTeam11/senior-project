import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { usePrincipal } from '../../auth/auth.store';
import { RenodaLogo } from '../../components/brand/RenodaLogo';
import { SurfaceLink } from '../../surface/crossSurface';

const primary =
  'flex h-12 flex-1 items-center justify-center rounded-xl bg-emerald-500 px-5 text-[15px] font-semibold text-white hover:bg-emerald-600';
const secondary =
  'flex h-12 flex-1 items-center justify-center rounded-xl border border-ink-200 bg-ink-50 px-5 text-[15px] font-semibold hover:bg-ink-100';

/**
 * `/` on the partner host (subdomains-partner-admin.md 2.2, phase P5): what a store gets from Renoda and how the
 * application works today. No plan, price, free tier or trial is named (D3: application only, plans come after the
 * company is incorporated); a vendor account needs its own business address (D4).
 */
export function PartnerLandingPage() {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const vendor = principal?.role === 'VENDOR_USER';
  const steps = [t('partner.landing.step1'), t('partner.landing.step2'), t('partner.landing.step3')];
  return (
    <div className="flex min-h-full items-center justify-center bg-ink-100 px-4 py-8 md:py-12">
      <main className="w-full max-w-[640px] rounded-[20px] bg-ink-50 px-5 py-8 md:px-8 md:py-10">
        <RenodaLogo size="lg" className="mb-6 text-ink-950" />
        <p className="text-sm font-semibold text-emerald-600">{t('partner.landing.eyebrow')}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{t('partner.landing.title')}</h1>
        <p className="mt-3 text-[15px] text-ink-700">{t('partner.landing.body')}</p>

        <h2 className="mt-8 text-sm font-semibold text-ink-900">{t('partner.landing.howTitle')}</h2>
        <ol className="mt-3 space-y-3">
          {steps.map((step, i) => (
            <li key={step} className="flex gap-3 text-sm text-ink-700">
              <span
                aria-hidden
                className="flex size-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-600"
              >
                {i + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <p className="mt-5 rounded-xl border border-ink-200 bg-ink-100 px-4 py-3 text-sm text-ink-700">
          {t('partner.landing.emailNote')}
        </p>

        <div className="mt-8 flex flex-col gap-3 sm:flex-row">
          {vendor ? (
            <Link to="/vendor" className={primary}>
              {t('partner.landing.toPanel')}
            </Link>
          ) : (
            <>
              <Link to="/register/vendor" className={primary}>
                {t('partner.landing.apply')}
              </Link>
              <Link to="/login" className={secondary}>
                {t('partner.landing.signIn')}
              </Link>
            </>
          )}
        </div>

        <p className="mt-8 flex flex-wrap gap-x-4 gap-y-2 text-sm">
          <SurfaceLink surface="consumer" to="/" className="text-ink-700 underline-offset-2 hover:underline">
            {t('partner.landing.toStorefront')}
          </SurfaceLink>
          <Link to="/privacy" className="text-ink-700 underline-offset-2 hover:underline">
            {t('register.privacyLink')}
          </Link>
        </p>
      </main>
    </div>
  );
}
