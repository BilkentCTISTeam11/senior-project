import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

export function CheckoutPaymentReturnPage() {
  const { t } = useTranslation();
  return (
    <section className="mx-auto max-w-lg px-4 py-16 text-center">
      <h1 className="text-2xl font-semibold">{t('commerce.paymentReturnTitle')}</h1>
      <p className="mt-3">{t('commerce.paymentReturnMessage')}</p>
      <Link to="/" className="mt-6 inline-block text-accent-600 underline">{t('nav.discover')}</Link>
    </section>
  );
}
