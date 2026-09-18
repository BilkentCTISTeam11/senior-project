import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <div className="py-16 text-center">
      <p className="text-5xl font-semibold text-ink-300">404</p>
      <Link to="/" className="mt-4 inline-block text-accent-600 underline">
        {t('nav.discover')}
      </Link>
    </div>
  );
}
