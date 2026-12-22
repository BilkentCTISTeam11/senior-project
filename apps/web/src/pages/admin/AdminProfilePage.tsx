import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAdminMe } from '../../admin/access.api';
import { AdminCard, Fact } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { SubNav } from '../../admin/components/SubNav';
import { settingsNav } from '../../admin/nav';
import { adminLinkButton } from '../../admin/styles';
import { useMe, useUpdateMe } from '../../auth/auth.api';
import { SessionsList } from '../../auth/SessionsList';
import { isEmbedded } from '../../embed/host';
import { cn } from '../../lib/cn';

const LANGUAGES = ['tr', 'en'] as const;
type Language = (typeof LANGUAGES)[number];

/**
 * Admin profile settings (ClickUp z8tj1j0285): the signed-in admin's own account inside the console. Reached from
 * the avatar in the top bar and from the Ayarlar section, by every admin role (it changes nothing but the admin's own
 * account, so it is not tied to a console area). The interface language applies at once to the whole console and is
 * saved on the account (`PATCH /users/me`), so it follows the admin to the next sign-in on any device.
 */
export function AdminProfilePage() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const adminMe = useAdminMe();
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
    <AdminPage
      title={t('admin.profile.title')}
      description={t('admin.profile.subtitle')}
      subNav={<SubNav items={settingsNav} label={t('admin.nav.settings')} />}
    >
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <AdminCard title={t('admin.profile.account')}>
          <dl className="grid gap-4 sm:grid-cols-2">
            <Fact label={t('admin.profile.name')} value={me.data?.name ?? adminMe.data?.name} />
            <Fact label={t('admin.profile.email')} value={me.data?.email} />
            <Fact label={t('admin.profile.role')} value={adminMe.data ? t(`admin.roles.${adminMe.data.role}`) : undefined} />
          </dl>
        </AdminCard>

        <AdminCard title={t('admin.profile.language')} subtitle={t('admin.profile.languageHint')}>
          {embedded ? (
            // In the mobile app the host decides the language (embed/bootstrap.ts).
            <p className="text-[13px] text-ink-500">{t('admin.profile.embeddedHint')}</p>
          ) : (
            <>
              <fieldset disabled={updateMe.isPending}>
                <legend className="sr-only">{t('admin.profile.language')}</legend>
                <div className="grid grid-cols-2 gap-2 sm:max-w-[360px]">
                  {LANGUAGES.map((code) => (
                    <label
                      key={code}
                      className={cn(
                        'flex h-11 cursor-pointer items-center justify-center rounded-[10px] border px-3 text-sm font-semibold transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-copper-500',
                        code === current ? 'border-copper-500 bg-copper-500 text-white' : 'border-ink-200 bg-white text-ink-950 hover:bg-ink-100',
                      )}
                    >
                      <input
                        type="radio"
                        name="admin-profile-language"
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
                  {t('admin.profile.saveFailed')} {apiErrorMessage(t, updateMe.error)}
                </p>
              )}
              {updateMe.isSuccess && (
                <p role="status" className="mt-3 text-sm text-[#1a8552]">
                  {t('admin.profile.saved')}
                </p>
              )}
            </>
          )}
        </AdminCard>

        <AdminCard title={t('admin.profile.security')} subtitle={t('admin.profile.securityHint')}>
          <Link to="/admin/account/password" className={adminLinkButton}>
            {t('settings.changePassword')}
          </Link>
        </AdminCard>

        <SessionsList
          frame={(title, hint, body) => (
            <AdminCard title={title} subtitle={hint}>
              {body}
            </AdminCard>
          )}
        />
      </div>
    </AdminPage>
  );
}
