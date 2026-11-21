import { ChevronLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMe, useUpdateMe } from '../../auth/auth.api';
import { isEmbedded } from '../../embed/host';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import { Panel } from '../../vendor/components/ReviewParts';

const LANGUAGES = ['tr', 'en'] as const;
type Language = (typeof LANGUAGES)[number];

function Fact({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-ink-500">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-semibold text-ink-950">{value || '—'}</dd>
    </div>
  );
}

/**
 * Vendor profile settings (ClickUp z8tj1j04hq): the signed-in vendor user's own account inside the portal, the
 * vendor counterpart of the admin profile page (z8tj1j0285). Reached from the avatar in the top bar and from
 * Ekip & Ayarlar. It changes nothing but the user's own account, so it is open in every store status (a store still
 * waiting for approval included). The interface language applies at once to the whole portal and is saved on the
 * account (`PATCH /users/me`), so it follows the user to the next sign-in on any device.
 */
export function VendorProfilePage() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const { vendor } = useVendorAccess();
  const updateMe = useUpdateMe();
  const embedded = isEmbedded();
  const current: Language = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'tr';

  const choose = (next: Language) => {
    // Also saves when only the account is behind (the browser already shows `next`).
    if (next === current && me.data?.locale === next) return;
    if (next !== current) void i18n.changeLanguage(next);
    updateMe.mutate({ locale: next });
  };

  return (
    <section className="space-y-6">
      <div className="min-w-0">
        <Link
          to="/vendor/settings"
          className="mb-2 inline-flex items-center gap-1 text-sm font-medium text-ink-500 hover:text-ink-950"
        >
          <ChevronLeft className="size-4" aria-hidden />
          {t('vendorProfile.back')}
        </Link>
        <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
          {t('vendorProfile.title')}
        </h1>
        <p className="text-sm text-ink-500">{t('vendorProfile.subtitle')}</p>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Panel title={t('vendorProfile.account')}>
          <dl className="grid gap-4 sm:grid-cols-2">
            <Fact label={t('vendorProfile.name')} value={me.data?.name} />
            <Fact label={t('vendorProfile.email')} value={me.data?.email} />
            <Fact label={t('vendorProfile.store')} value={vendor.companyName} />
            <Fact
              label={t('vendorProfile.role')}
              value={t(vendor.memberRole === 'OWNER' ? 'vendorTeam.owner' : 'vendorTeam.member')}
            />
          </dl>
        </Panel>

        <Panel title={t('vendorProfile.language')}>
          <p className="mb-3 text-[13px] text-ink-500">{t('vendorProfile.languageHint')}</p>
          {embedded ? (
            // In the mobile app the host decides the language (embed/bootstrap.ts).
            <p className="text-[13px] text-ink-500">{t('vendorProfile.embeddedHint')}</p>
          ) : (
            <>
              <fieldset disabled={updateMe.isPending}>
                <legend className="sr-only">{t('vendorProfile.language')}</legend>
                <div className="grid grid-cols-2 gap-2 sm:max-w-[360px]">
                  {LANGUAGES.map((code) => (
                    <label
                      key={code}
                      className={cn(
                        'flex h-11 cursor-pointer items-center justify-center rounded-[10px] border px-3 text-sm font-semibold transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-emerald-500',
                        code === current
                          ? 'border-emerald-500 bg-emerald-500 text-white'
                          : 'border-ink-200 bg-white text-ink-950 hover:bg-ink-100',
                      )}
                    >
                      <input
                        type="radio"
                        name="vendor-profile-language"
                        value={code}
                        checked={code === current}
                        onChange={() => choose(code)}
                        className="sr-only"
                      />
                      {t(`settings.languages.${code}`)}
                    </label>
                  ))}
                </div>
              </fieldset>
              {updateMe.isError && (
                <p role="alert" className="mt-3 text-sm text-danger-600">
                  {t('vendorProfile.saveFailed')}
                </p>
              )}
              {updateMe.isSuccess && (
                <p role="status" className="mt-3 text-sm text-[#1a8552]">
                  {t('vendorProfile.saved')}
                </p>
              )}
            </>
          )}
        </Panel>

        <Panel title={t('vendorProfile.security')}>
          <p className="mb-3 text-[13px] text-ink-500">{t('vendorProfile.securityHint')}</p>
          <Link
            to="/vendor/settings/password"
            className="inline-flex h-10 items-center rounded-[9px] bg-emerald-500 px-4 text-sm font-semibold text-white hover:bg-emerald-600"
          >
            {t('settings.changePassword')}
          </Link>
        </Panel>
      </div>
    </section>
  );
}
