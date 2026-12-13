import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { usePrincipal } from '../auth/auth.store';
import { formatTry, type History, useBuyerQuery } from '../commerce/buyer-commerce';
import { Button } from '../components/ui/Button';

function CheckoutHistory({ buyerId }: { buyerId: string }) {
  const { t, i18n } = useTranslation();
  const [page, setPage] = useState(1);
  const history = useBuyerQuery<History>(buyerId, `/commerce/checkouts?page=${page}`);
  return <section className="mx-auto max-w-2xl space-y-4 px-4 py-6">
    <Link to="/cart" className="text-sm font-semibold underline">{t('commerce.buyer.cart')}</Link>
    <h1 className="text-2xl font-semibold">{t('commerce.buyer.checkouts')}</h1>
    {history.isPending ? <p role="status">{t('common.loading')}</p> : history.isError ? <p role="alert">{t('commerce.buyer.unavailable')}</p> : <>
      <p>{t('commerce.paymentReturnMessage')}</p>
      {history.data.items.length ? <ul className="divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white">
        {history.data.items.map(({ id, createdAt, subtotalMinor }) => <li key={id}>
          <Link to={`/checkout/${id}`} className="flex flex-wrap justify-between gap-2 p-4 font-semibold hover:underline">
            <span>{new Date(createdAt).toLocaleString(i18n.language)}</span><span>{formatTry(BigInt(subtotalMinor), i18n.language)}</span>
          </Link>
        </li>)}
      </ul> : <p>{t('commerce.noOrders')}</p>}
      <div className="flex gap-2">
        {page > 1 && <Button variant="secondary" size="sm" onClick={() => setPage(page - 1)}>{t('commerce.previous')}</Button>}
        {history.data.hasNext && <Button variant="secondary" size="sm" onClick={() => setPage(page + 1)}>{t('commerce.next')}</Button>}
      </div>
    </>}
  </section>;
}

export function CheckoutPaymentReturnPage() {
  const buyer = usePrincipal();
  return buyer?.role === 'END_USER' ? <CheckoutHistory key={buyer.id} buyerId={buyer.id} /> : null;
}
