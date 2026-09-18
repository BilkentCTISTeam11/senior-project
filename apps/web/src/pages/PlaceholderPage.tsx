import { useTranslation } from 'react-i18next';

/** Temporary body for routes whose feature lands in a later phase. Not linked from menus (NFR-USE-08). */
export function PlaceholderPage({ titleKey }: { titleKey: string }) {
  const { t } = useTranslation();
  return (
    <div className="py-12 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">{t(titleKey)}</h1>
      <p className="mt-2 text-ink-500">{t('common.comingSoon')}</p>
    </div>
  );
}
