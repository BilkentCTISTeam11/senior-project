import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';
import { api } from '../../api/client';
import { usePrincipal } from '../../auth/auth.store';
import { Button } from '../../components/ui/Button';
import { useVendorAccess } from '../../vendor/access';
import { useSandboxEnrollment } from '../../vendor/sandbox-enrollment';

type Order = {
  id: string;
  state: string;
  currency: 'TRY';
  createdAt: string;
  grossMinor: string;
  commissionMinor: string | null;
  vendorNetMinor: string | null;
};
type OrderPage = { items: Order[]; hasNext: boolean };
type OrderDetail = Order & {
  lines: { id: string; productName: string; variantName: string | null; quantity: number; grossMinor: string; commissionRateBps: number | null; commissionMinor: string | null }[];
};
const endpoint = '/vendor/commerce/orders';

function useOrderLabels() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'TRY' });
  const digits = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
  return {
    money: (minor: string | null) => {
      if (minor === null) return t('commerce.unavailable');
      const amount = BigInt(minor);
      return money.formatToParts(amount / 100n)
        .map((part) => part.type === 'fraction' ? digits.format(amount % 100n) : part.value).join('');
    },
    rate: (bps: number | null) => bps === null ? t('commerce.unavailable') : percent.format(bps / 10000),
    status: (state: string) => t(`commerce.states.${state}`),
    date: (date: string) => new Date(date).toLocaleString(locale),
  };
}

function VendorOrders({ principalId }: { principalId: string }) {
  const { t } = useTranslation();
  const labels = useOrderLabels();
  const [page, setPage] = useState(1);
  const orders = useQuery({
    queryKey: ['vendor', 'commerce-orders', principalId, page],
    queryFn: () => api<OrderPage>(`${endpoint}?page=${page}`),
  });
  if (orders.isPending) return <p role="status">{t('common.loading')}</p>;
  if (orders.isError) return <p role="alert">{t('commerce.loadError')}</p>;
  if (!orders.data.items.length) return <p>{t('commerce.noOrders')}</p>;
  return <>
    <div className="overflow-x-auto rounded-xl border border-ink-200 bg-white">
      <table className="w-full text-left text-sm">
        <thead>
          <tr>{['orders', 'status', 'gross', 'commission', 'net'].map((column) => (
            <th key={column} scope="col" className="whitespace-nowrap px-4 py-3">{t(`commerce.${column}`)}</th>
          ))}</tr>
        </thead>
        <tbody>
          {orders.data.items.map((order) => <tr key={order.id} className="border-t border-ink-200">
            <td className="whitespace-nowrap px-4 py-3"><Link className="font-semibold underline" to={`/vendor/orders/${order.id}`}>{labels.date(order.createdAt)}</Link></td>
            <td className="px-4 py-3">{labels.status(order.state)}</td>
            {[order.grossMinor, order.commissionMinor, order.vendorNetMinor].map((amount, column) => (
              <td key={column} className="whitespace-nowrap px-4 py-3 tabular-nums">{labels.money(amount)}</td>
            ))}
          </tr>)}
        </tbody>
      </table>
    </div>
    <div className="mt-3 flex gap-2">
      {page > 1 && <Button size="sm" variant="secondary" onClick={() => setPage(page - 1)}>{t('commerce.previous')}</Button>}
      {orders.data.hasNext && <Button size="sm" variant="secondary" onClick={() => setPage(page + 1)}>{t('commerce.next')}</Button>}
    </div>
  </>;
}

function VendorOrder({ id, principalId }: { id: string; principalId: string }) {
  const { t } = useTranslation();
  const labels = useOrderLabels();
  const order = useQuery({ queryKey: ['vendor', 'commerce-order', principalId, id], queryFn: () => api<OrderDetail>(`${endpoint}/${id}`) });
  if (order.isPending) return <p role="status">{t('common.loading')}</p>;
  if (order.isError) return <p role="alert">{t('commerce.loadError')}</p>;
  const data = order.data;
  return <div className="space-y-4">
    <Link to="/vendor/orders" className="font-semibold underline">{t('commerce.orders')}</Link>
    <p>{labels.date(data.createdAt)} · {labels.status(data.state)}</p>
    <dl className="grid gap-3 rounded-xl border border-ink-200 bg-white p-4 sm:grid-cols-3">
      {(['gross', 'commission', 'net'] as const).map((field, index) => <div key={field}>
        <dt className="text-sm">{t(`commerce.${field}`)}</dt>
        <dd className="font-semibold tabular-nums">{labels.money([data.grossMinor, data.commissionMinor, data.vendorNetMinor][index]!)}</dd>
      </div>)}
    </dl>
    {data.state === 'CREATED' && <p className="text-sm">{t('commerce.unpaidBreakdown')}</p>}
    <ul className="divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white">
      {data.lines.map((line) => <li key={line.id} className="p-4">
        <p className="font-semibold">{line.quantity} × {line.productName}{line.variantName && ` · ${line.variantName}`}</p>
        <p className="text-sm">{t('commerce.lineBreakdown', {
          gross: labels.money(line.grossMinor), commission: labels.money(line.commissionMinor), rate: labels.rate(line.commissionRateBps),
        })}</p>
      </li>)}
    </ul>
  </div>;
}

export function VendorCommerceOrdersPage() {
  const { t } = useTranslation();
  const { vendor } = useVendorAccess();
  const principal = usePrincipal();
  const { id } = useParams();
  const enrollment = useSandboxEnrollment(vendor, principal);
  if (!vendor.commerceAvailable || vendor.memberRole !== 'OWNER' || principal?.role !== 'VENDOR_USER') return <Navigate replace to="/vendor" />;
  return <section className="space-y-4">
    <h1 className="text-2xl font-semibold">{t(id ? 'commerce.orderDetails' : 'commerce.orders')}</h1>
    {!id && enrollment.isSuccess && <Link className="inline-block text-sm font-semibold underline" to="/vendor/orders/payment-enrollment">{t('commerce.enrollment.title')}</Link>}
    {id ? <VendorOrder id={id} principalId={principal.id} /> : <VendorOrders principalId={principal.id} />}
  </section>;
}
