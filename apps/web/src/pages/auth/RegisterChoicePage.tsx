import { Store, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { isOtherHost } from '../../surface/crossSurface';
import { surfaceUrl } from '../../surface/surface';

const cardClass =
  'flex items-center gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 transition-colors hover:border-emerald-500 hover:bg-white';

/**
 * "Satıcı ol" (3.5, D10): the vendor card opens the partner host's landing in the same tab, carrying only the interface
 * language and a fixed marker for counting. No e-mail, form field, token or `returnTo`. `null` while the split is off.
 */
export function vendorHandoffUrl(language: string): string | null {
  const landing = surfaceUrl('partner', '/');
  if (!isOtherHost(landing)) return null;
  const url = new URL(landing);
  url.search = new URLSearchParams({ lng: language.slice(0, 2), src: 'register' }).toString();
  return url.toString();
}

/** Screen 26 — Create account · choose type [FR-ACC-01, FR-ACC-02]: two distinct paths. */
export function RegisterChoicePage() {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const handoff = vendorHandoffUrl(i18n.resolvedLanguage ?? i18n.language ?? 'tr');
  const options = [
    {
      to: '/register/user',
      icon: User,
      title: t('register.user.title'),
      body: t('register.user.body'),
    },
    {
      to: '/register/vendor',
      icon: Store,
      title: handoff ? t('partner.handoff.title') : t('register.vendor.title'),
      body: handoff ? t('partner.handoff.body') : t('register.vendor.body'),
      href: handoff,
    },
  ];
  return (
    <div>
      <h1 className="mb-4 text-xl font-semibold tracking-tight">{t('register.chooseTitle')}</h1>
      <div className="space-y-3">
        {options.map(({ to, icon: Icon, title, body, href }) => {
          const content = (
            <>
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
                <Icon className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold">{title}</span>
                <span className="block text-sm text-ink-500">{body}</span>
              </span>
            </>
          );
          return href ? (
            <a key={to} href={href} className={cardClass}>
              {content}
            </a>
          ) : (
            <Link key={to} to={to} state={location.state} className={cardClass}>
              {content}
            </Link>
          );
        })}
      </div>
      <p className="mt-6 text-sm text-ink-500">
        {t('register.haveAccount')}{' '}
        <Link
          to="/login"
          state={location.state}
          className="font-semibold text-emerald-600 underline-offset-2 hover:underline"
        >
          {t('auth.signIn')}
        </Link>
      </p>
    </div>
  );
}
