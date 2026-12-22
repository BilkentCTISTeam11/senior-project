import { Bell, Globe, KeyRound, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ListGroup, ListRow } from '../components/ui/ListRow';
import { Button } from '../components/ui/Button';
import { useMe, useUpdateMe, useWithdrawCaptureConsent } from '../auth/auth.api';
import { SessionsList } from '../auth/SessionsList';

/**
 * Screen 19 — Settings [FR-ACC-04/06/09 · NFR-LOC-01 · NFR-LEG-01]. Language switches the UI
 * locale; account deletion opens its own confirmation page (M9-3D).
 */
export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const me = useMe();
  const withdraw = useWithdrawCaptureConsent();
  const updateMe = useUpdateMe();
  const lang = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'tr';
  const changeLanguage = () => {
    const next = lang === 'tr' ? 'en' : 'tr';
    void i18n.changeLanguage(next);
    updateMe.mutate({ locale: next });
  };

  return (
    <div className="mx-auto max-w-[400px] space-y-4 md:pt-10">
      <h1 className="text-xl font-semibold tracking-tight">{t('settings.title')}</h1>
      <ListGroup>
        <ListRow
          icon={<Globe className="size-4" />}
          title={t('settings.language')}
          meta={t(`settings.languages.${lang}`)}
          onClick={changeLanguage}
        />
        <ListRow
          icon={<Bell className="size-4" />}
          title={t('settings.notifications')}
          to="/notifications"
        />
        <ListRow
          icon={<KeyRound className="size-4" />}
          title={t('settings.changePassword')}
          onClick={() => navigate('/settings/password')}
        />
        <ListRow
          icon={<Trash2 className="size-4" />}
          title={t('settings.deleteAccount')}
          onClick={() => navigate('/settings/delete-account')}
        />
      </ListGroup>
      {!!me.data?.consents.length && (
        <section className="space-y-3">
          <h2 className="font-semibold">{t('consentHistory.title')}</h2>
          {me.data.consents.map(({ type, grantedAt, withdrawnAt }, index) => (
            <div key={index} className="rounded-lg border border-ink-200 p-3 text-sm">
              <h3 className="font-medium">{t(`consentHistory.types.${type}`, { defaultValue: type })}</h3>
              <p>{t('consentHistory.granted', { date: new Date(grantedAt).toLocaleDateString(lang) })}</p>
              <p>{withdrawnAt ? t('consentHistory.withdrawn', { date: new Date(withdrawnAt).toLocaleDateString(lang) }) : t('consentHistory.active')}</p>
              {type === 'CAPTURE' && !withdrawnAt && (
                <Button className="mt-2" variant="secondary" disabled={withdraw.isPending} onClick={() => {
                  if (window.confirm(t('consentHistory.confirm'))) withdraw.mutate();
                }}>{t('consentHistory.withdraw')}</Button>
              )}
            </div>
          ))}
          {withdraw.isError && <p role="alert">{t('common.error')}</p>}
        </section>
      )}
      <SessionsList />
    </div>
  );
}
