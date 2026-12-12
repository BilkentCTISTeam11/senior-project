import { useTranslation } from 'react-i18next';
import { usePrincipal } from '../auth/auth.store';
import { type Readiness, useBuyerQuery } from '../commerce/buyer-commerce';
import { Alert } from '../components/ui/Alert';

function BuyerNotice({ buyerId }: { buyerId: string }) {
  const { t } = useTranslation();
  const readiness = useBuyerQuery<Readiness>(buyerId, '/commerce/checkout-readiness', true);
  if (!readiness.isSuccess || readiness.data.ready !== true) return null;
  return <Alert tone="warning">{t('messages.checkoutSafety')}</Alert>;
}

export function CheckoutSafetyNotice() {
  const buyer = usePrincipal();
  return buyer?.role === 'END_USER' ? <BuyerNotice key={buyer.id} buyerId={buyer.id} /> : null;
}
